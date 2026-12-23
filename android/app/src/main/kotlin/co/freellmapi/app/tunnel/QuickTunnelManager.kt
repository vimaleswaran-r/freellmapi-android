package co.freellmapi.app.tunnel

import co.freellmapi.app.state.TunnelStatus
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

// Manages the bundled Android-DNS-patched libcloudflared.so process for
// Cloudflare Quick Tunnels (temporary trycloudflare links) or an optional
// user-provided Cloudflare Named Tunnel token.
class QuickTunnelManager(
  private val cloudflaredBin: File,
  private val certPemPath: String,
) {
  interface Listener {
    fun onTunnelState(status: TunnelStatus, url: String?, error: String?)
  }

  private val lock = Any()
  private var process: Process? = null
  private var generation = 0L

  fun start(
    localPort: Int,
    dnsServers: List<String>,
    namedToken: String?,
    namedHostname: String?,
    useNamed: Boolean,
    listener: Listener,
  ) {
    stop(silent = true, listener = listener)
    val myGen: Long
    synchronized(lock) {
      myGen = ++generation
    }

    if (!cloudflaredBin.exists()) {
      listener.onTunnelState(TunnelStatus.ERROR, null, "libcloudflared.so is missing in nativeLibraryDir")
      return
    }

    listener.onTunnelState(TunnelStatus.STARTING, null, null)

    val isNamed = useNamed && !namedToken.isNullOrBlank()
    val args = if (isNamed) {
      listOf(
        cloudflaredBin.absolutePath,
        "tunnel",
        "--no-autoupdate",
        "run",
      )
    } else {
      listOf(
        cloudflaredBin.absolutePath,
        "tunnel",
        "--url",
        "http://127.0.0.1:$localPort",
        "--no-autoupdate",
      )
    }

    val pb = ProcessBuilder(args)
    pb.redirectErrorStream(true)
    val env = pb.environment()
    env["SSL_CERT_FILE"] = certPemPath
    env["FREEAPI_ANDROID_DNS"] = dnsServers.ifEmpty { listOf("1.1.1.1", "8.8.8.8") }.joinToString(",")
    env["HOME"] = cloudflaredBin.parent ?: "/data/local/tmp"
    if (isNamed) {
      env["TUNNEL_TOKEN"] = namedToken.trim()
    }

    val proc = try {
      pb.start()
    } catch (err: Exception) {
      listener.onTunnelState(TunnelStatus.ERROR, null, "Failed to launch tunnel: ${err.message}")
      return
    }

    synchronized(lock) {
      if (myGen != generation) {
        proc.destroyForcibly()
        return
      }
      process = proc
    }

    thread(isDaemon = true, name = "cloudflared-reader") {
      var announcedUrl: String? = null
      var lastErrorLine: String? = null
      try {
        proc.inputStream.bufferedReader().useLines { lines ->
          for (line in lines) {
            if (isNamed && announcedUrl == null && line.contains("Registered tunnel connection")) {
              announcedUrl = if (!namedHostname.isNullOrBlank()) {
                val cleanHost = namedHostname.removePrefix("https://").removePrefix("http://").trimEnd('/')
                "https://$cleanHost"
              } else {
                "https://named-tunnel.cloudflare"
              }
              listener.onTunnelState(TunnelStatus.RUNNING, announcedUrl, null)
            } else {
              val m = QUICK_URL_REGEX.find(line)
              if (m != null && announcedUrl != m.value) {
                announcedUrl = m.value
                listener.onTunnelState(TunnelStatus.RUNNING, announcedUrl, null)
              }
            }
            if (line.contains("failed to ", ignoreCase = true) || line.contains(" ERR ")) {
              lastErrorLine = line.substringAfter(" ERR ").take(180)
            }
          }
        }
      } catch (_: Exception) {
        // Stream closed cleanly on shutdown
      }

      val exit = try {
        proc.waitFor()
      } catch (_: InterruptedException) {
        -1
      }
      val stillActive = synchronized(lock) {
        val same = myGen == generation && process === proc
        if (same) process = null
        same
      }
      if (stillActive) {
        val msg = lastErrorLine ?: "Tunnel exited unexpectedly (code $exit)"
        listener.onTunnelState(TunnelStatus.ERROR, null, msg)
      }
    }
  }

  fun stop(silent: Boolean = false, listener: Listener? = null) {
    val procToStop: Process?
    synchronized(lock) {
      generation++
      procToStop = process
      process = null
    }
    if (procToStop != null) {
      try {
        procToStop.destroy()
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
          if (!procToStop.waitFor(1500, TimeUnit.MILLISECONDS)) {
            procToStop.destroyForcibly()
          }
        }
      } catch (_: Exception) {
        procToStop.destroyForcibly()
      }
    }
    if (!silent) {
      listener?.onTunnelState(TunnelStatus.OFF, null, null)
    }
  }

  companion object {
    private val QUICK_URL_REGEX = Regex("https://[a-z0-9-]+\\.trycloudflare\\.com")
  }
}
