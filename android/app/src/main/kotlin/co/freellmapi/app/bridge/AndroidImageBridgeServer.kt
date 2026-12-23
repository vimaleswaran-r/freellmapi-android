package co.freellmapi.app.bridge

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Loopback-only HTTP bridge backing `server/src/lib/image-codec.ts` via
 * Android `BitmapFactory` and `Bitmap.compress`, avoiding `sharp` / `libvips`
 * native builds on Android while keeping full image validation and transcoding.
 */
class AndroidImageBridgeServer {
  private var socket: ServerSocket? = null
  private var executor: ExecutorService? = null
  @Volatile private var running = false

  val token: String = ByteArray(24).also { SecureRandom().nextBytes(it) }
    .joinToString("") { "%02x".format(it) }

  val port: Int
    get() = socket?.localPort ?: 0

  fun start(): Int {
    if (running) return port
    val srv = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
    srv.soTimeout = 0
    socket = srv
    running = true
    val pool = Executors.newCachedThreadPool()
    executor = pool
    pool.execute {
      while (running && !srv.isClosed) {
        try {
          val client = srv.accept()
          pool.execute { handleClient(client) }
        } catch (_: Exception) {
          if (!running) break
        }
      }
    }
    return srv.localPort
  }

  fun stop() {
    running = false
    try { socket?.close() } catch (_: Exception) {}
    socket = null
    executor?.shutdownNow()
    executor = null
  }

  private fun handleClient(client: Socket) {
    client.use { sock ->
      sock.soTimeout = 15_000
      val input = BufferedInputStream(sock.getInputStream())
      val output = sock.getOutputStream()
      try {
        val requestLine = readLine(input) ?: return
        val parts = requestLine.split(" ")
        if (parts.size < 2) {
          writeResponse(output, 400, "text/plain", "Bad request".toByteArray())
          return
        }
        val method = parts[0].uppercase()
        val rawTarget = parts[1]

        val headers = mutableMapOf<String, String>()
        while (true) {
          val line = readLine(input) ?: break
          if (line.isEmpty()) break
          val idx = line.indexOf(':')
          if (idx > 0) {
            headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
          }
        }

        val suppliedToken = headers["x-freeapi-bridge-token"].orEmpty()
        if (!MessageDigest.isEqual(suppliedToken.toByteArray(), token.toByteArray())) {
          writeResponse(output, 401, "text/plain", "Unauthorized".toByteArray())
          return
        }

        if (method != "POST") {
          writeResponse(output, 405, "text/plain", "Method not allowed".toByteArray())
          return
        }

        val contentLength = headers["content-length"]?.toIntOrNull() ?: -1
        if (contentLength <= 0 || contentLength > MAX_PAYLOAD_BYTES) {
          writeResponse(output, 400, "text/plain", "Invalid image payload size".toByteArray())
          return
        }

        val body = readExact(input, contentLength)
        val qIdx = rawTarget.indexOf('?')
        val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
        val params = if (qIdx >= 0) parseQuery(rawTarget.substring(qIdx + 1)) else emptyMap()
        val maxPixels = params["limitInputPixels"]?.toLongOrNull() ?: (16L * 1024L * 1024L)

        when (path) {
          "/stats" -> handleStats(output, body, maxPixels)
          "/convert" -> handleConvert(output, body, params, maxPixels)
          else -> writeResponse(output, 404, "text/plain", "Not found".toByteArray())
        }
      } catch (_: Exception) {
        try {
          writeResponse(output, 500, "text/plain", "Image processing error".toByteArray())
        } catch (_: Exception) {}
      }
    }
  }

  private fun handleStats(output: OutputStream, bytes: ByteArray, maxPixels: Long) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val w = bounds.outWidth
    val h = bounds.outHeight
    if (w <= 0 || h <= 0 || w.toLong() * h.toLong() > maxPixels) {
      writeResponse(output, 400, "text/plain", "Corrupt or oversized image dimensions".toByteArray())
      return
    }
    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    if (bmp == null) {
      writeResponse(output, 400, "text/plain", "Could not decode image".toByteArray())
      return
    }
    try {
      val opaque = isBitmapOpaque(bmp)
      val json = JSONObject()
        .put("isOpaque", opaque)
        .put("width", bmp.width)
        .put("height", bmp.height)
        .put("hasAlpha", bmp.hasAlpha())
        .toString()
      writeResponse(output, 200, "application/json", json.toByteArray(Charsets.UTF_8))
    } finally {
      bmp.recycle()
    }
  }

  private fun handleConvert(
    output: OutputStream,
    bytes: ByteArray,
    params: Map<String, String>,
    maxPixels: Long,
  ) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val srcW = bounds.outWidth
    val srcH = bounds.outHeight
    if (srcW <= 0 || srcH <= 0 || srcW.toLong() * srcH.toLong() > maxPixels) {
      writeResponse(output, 400, "text/plain", "Corrupt or oversized image dimensions".toByteArray())
      return
    }

    val maxDim = params["maxDim"]?.toIntOrNull()?.takeIf { it > 0 }
    val decodeOpts = BitmapFactory.Options().apply {
      if (maxDim != null) {
        var sample = 1
        while ((srcW / (sample * 2)) >= maxDim || (srcH / (sample * 2)) >= maxDim) {
          sample *= 2
        }
        inSampleSize = sample
      }
    }

    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
    if (decoded == null) {
      writeResponse(output, 400, "text/plain", "Could not decode image".toByteArray())
      return
    }

    var finalBmp = decoded
    try {
      if (maxDim != null && (decoded.width > maxDim || decoded.height > maxDim)) {
        val scale = maxDim.toFloat() / max(decoded.width, decoded.height).toFloat()
        val dstW = max(1, (decoded.width * scale).roundToInt())
        val dstH = max(1, (decoded.height * scale).roundToInt())
        finalBmp = Bitmap.createScaledBitmap(decoded, dstW, dstH, true)
      }

      val format = params["format"]?.lowercase() ?: "png"
      val quality = (params["quality"]?.toIntOrNull() ?: 90).coerceIn(1, 100)
      val lossless = params["lossless"] == "true"

      val (compressFmt, effectiveQuality, contentType) = when (format) {
        "jpeg", "jpg" -> Triple(Bitmap.CompressFormat.JPEG, quality, "image/jpeg")
        "webp" -> {
          val fmt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (lossless) Bitmap.CompressFormat.WEBP_LOSSLESS else Bitmap.CompressFormat.WEBP_LOSSY
          } else {
            @Suppress("DEPRECATION")
            Bitmap.CompressFormat.WEBP
          }
          Triple(fmt, if (lossless) 100 else quality, "image/webp")
        }
        else -> Triple(Bitmap.CompressFormat.PNG, 100, "image/png")
      }

      val outBytes = ByteArrayOutputStream()
      finalBmp.compress(compressFmt, effectiveQuality, outBytes)
      val payload = outBytes.toByteArray()
      writeResponse(
        output,
        200,
        contentType,
        payload,
        extraHeaders = mapOf(
          "X-Image-Width" to finalBmp.width.toString(),
          "X-Image-Height" to finalBmp.height.toString(),
        ),
      )
    } finally {
      if (finalBmp !== decoded) finalBmp.recycle()
      decoded.recycle()
    }
  }

  private fun isBitmapOpaque(bmp: Bitmap): Boolean {
    if (!bmp.hasAlpha()) return true
    val w = bmp.width
    val h = bmp.height
    val row = IntArray(w)
    for (y in 0 until h) {
      bmp.getPixels(row, 0, w, 0, y, w, 1)
      for (x in 0 until w) {
        if ((row[x] ushr 24) < 0xff) return false
      }
    }
    return true
  }

  private fun parseQuery(qs: String): Map<String, String> {
    if (qs.isBlank()) return emptyMap()
    val out = mutableMapOf<String, String>()
    for (pair in qs.split('&')) {
      val idx = pair.indexOf('=')
      if (idx > 0) {
        val k = URLDecoder.decode(pair.substring(0, idx), "UTF-8")
        val v = URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
        out[k] = v
      }
    }
    return out
  }

  private fun readLine(input: InputStream): String? {
    val sb = StringBuilder()
    var b = input.read()
    if (b == -1) return null
    while (b != -1) {
      if (b == '\n'.code) break
      if (b != '\r'.code) sb.append(b.toChar())
      b = input.read()
    }
    return sb.toString()
  }

  private fun readExact(input: InputStream, count: Int): ByteArray {
    val buf = ByteArray(count)
    var off = 0
    while (off < count) {
      val r = input.read(buf, off, count - off)
      if (r <= 0) throw EOFException("Unexpected end of stream")
      off += r
    }
    return buf
  }

  private fun writeResponse(
    output: OutputStream,
    status: Int,
    contentType: String,
    body: ByteArray,
    extraHeaders: Map<String, String> = emptyMap(),
  ) {
    val reason = when (status) {
      200 -> "OK"
      400 -> "Bad Request"
      401 -> "Unauthorized"
      404 -> "Not Found"
      405 -> "Method Not Allowed"
      else -> "Internal Server Error"
    }
    val sb = StringBuilder()
    sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
    sb.append("Content-Type: ").append(contentType).append("\r\n")
    sb.append("Content-Length: ").append(body.size).append("\r\n")
    sb.append("Connection: close\r\n")
    for ((k, v) in extraHeaders) {
      sb.append(k).append(": ").append(v).append("\r\n")
    }
    sb.append("\r\n")
    output.write(sb.toString().toByteArray(Charsets.US_ASCII))
    output.write(body)
    output.flush()
  }

  companion object {
    private const val MAX_PAYLOAD_BYTES = 24 * 1024 * 1024
  }
}
