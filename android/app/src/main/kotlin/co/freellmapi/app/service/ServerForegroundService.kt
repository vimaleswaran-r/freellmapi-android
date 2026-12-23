package co.freellmapi.app.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.service.quicksettings.TileService
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import co.freellmapi.app.BuildConfig
import co.freellmapi.app.MainActivity
import co.freellmapi.app.R
import co.freellmapi.app.bridge.AndroidImageBridgeServer
import co.freellmapi.app.security.AndroidKeystoreManager
import co.freellmapi.app.state.GatewayStateHolder
import co.freellmapi.app.state.TunnelStatus
import co.freellmapi.app.tile.FreeLlmTileService
import co.freellmapi.app.tunnel.QuickTunnelManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.File
import java.io.OutputStreamWriter
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.URI
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class ServerForegroundService : Service() {
  private lateinit var keystore: AndroidKeystoreManager
  private val imageBridge = AndroidImageBridgeServer()
  private var tunnelManager: QuickTunnelManager? = null

  private val nodeLock = Any()
  private var nodeProcess: Process? = null
  private var nodeStdin: BufferedWriter? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var foregroundStarted = false
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  override fun onCreate() {
    super.onCreate()
    keystore = AndroidKeystoreManager(applicationContext)
    createNotificationChannel()
    registerNetworkMonitor()
    refreshNamedAndBatteryState()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        keystore.setGatewayEnabled(false)
        stopGateway(stopService = true)
        return START_NOT_STICKY
      }
      ACTION_ENABLE_TUNNEL -> {
        startTunnelIfReady()
      }
      ACTION_DISABLE_TUNNEL -> {
        stopTunnel()
      }
      ACTION_TOGGLE_TUNNEL -> {
        val cur = GatewayStateHolder.current().tunnelState
        if (cur == TunnelStatus.RUNNING || cur == TunnelStatus.STARTING) stopTunnel()
        else startTunnelIfReady()
      }
      ACTION_SET_LAN -> {
        val enabled = intent.getBooleanExtra(EXTRA_LAN_ENABLED, false)
        keystore.setLanMode(enabled)
        if (GatewayStateHolder.current().serverEnabled) {
          restartServerForLanChange()
        } else {
          GatewayStateHolder.update { it.copy(lanMode = enabled, lanIp = currentLanIp()) }
        }
      }
      ACTION_REFRESH_TUNNEL_CONFIG -> {
        refreshNamedAndBatteryState()
        val cur = GatewayStateHolder.current().tunnelState
        if (cur == TunnelStatus.RUNNING || cur == TunnelStatus.STARTING) {
          startTunnelIfReady()
        }
      }
      else -> {
        keystore.setGatewayEnabled(true)
        promoteForegroundNotification()
        ensureGatewayRunning()
      }
    }
    return START_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stopGateway(stopService = true)
  }

  override fun onDestroy() {
    unregisterNetworkMonitor()
    stopGateway(stopService = false)
    super.onDestroy()
  }

  private fun promoteForegroundNotification() {
    val notification = buildNotification()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    foregroundStarted = true
  }

  private fun ensureGatewayRunning() {
    synchronized(nodeLock) {
      if (nodeProcess != null) {
        GatewayStateHolder.update { it.copy(serverEnabled = true) }
        requestTileRefresh()
        return
      }
    }
    acquireWakeLock()
    GatewayStateHolder.update {
      it.copy(
        serverEnabled = true,
        serverRunning = false,
        lastError = null,
        lanMode = keystore.isLanMode(),
        lanIp = currentLanIp(),
      )
    }
    requestTileRefresh()

    thread(isDaemon = true, name = "freellmapi-node-boot") {
      try {
        val runtimeDir = ensureRuntimeAssetsExtracted()
        val nativeDir = File(applicationInfo.nativeLibraryDir)
        val nodeBin = File(nativeDir, "libnode.so")
        val cfBin = File(nativeDir, "libcloudflared.so")
        val certPem = File(runtimeDir, "cert.pem")
        val serverMjs = File(runtimeDir, "server.mjs")
        val clientDist = File(runtimeDir, "client-dist")

        if (!nodeBin.exists()) {
          throw IllegalStateException("Missing libnode.so in ${nativeDir.absolutePath}")
        }
        tunnelManager = if (BuildConfig.HAS_CLOUDFLARED) {
          QuickTunnelManager(cfBin, certPem.absolutePath)
        } else {
          null
        }

        val bridgePort = imageBridge.start()
        val tmpDir = File(cacheDir, "tmp").apply { mkdirs() }
        val homeDir = File(filesDir, "home").apply { mkdirs() }
        val dbFile = File(filesDir, "freellmapi.db")
        val lanMode = keystore.isLanMode()
        val bindHost = if (lanMode) "0.0.0.0" else "127.0.0.1"
        val encKey = keystore.getOrCreateEncryptionKeyHex()
        val sessionSecret = keystore.getOrCreateSessionSecretHex()
        val dnsList = currentDnsServers()

        val pb = ProcessBuilder(nodeBin.absolutePath, serverMjs.absolutePath)
        pb.redirectErrorStream(true)
        pb.directory(filesDir)
        val env = pb.environment()
        env["NODE_ENV"] = "production"
        env["HOST"] = bindHost
        env["PORT"] = "3456"
        env["FREEAPI_DB_PATH"] = dbFile.absolutePath
        env["CLIENT_DIST"] = clientDist.absolutePath
        env["ENCRYPTION_KEY"] = encKey
        env["SESSION_SECRET"] = sessionSecret
        env["FREEAPI_DESKTOP"] = "1"
        env["FREEAPI_ANDROID"] = "1"
        env["FREELLMAPI_INSTALL_METHOD"] = "android"
        env["FREEAPI_VERSION"] = BuildConfig.VERSION_NAME
        env["FREEAPI_ANDROID_IMAGE_URL"] = "http://127.0.0.1:$bridgePort"
        env["FREEAPI_ANDROID_IMAGE_TOKEN"] = imageBridge.token
        env["FREEAPI_ANDROID_DNS"] = dnsList.joinToString(",")
        env["SSL_CERT_FILE"] = certPem.absolutePath
        env["NODE_EXTRA_CA_CERTS"] = certPem.absolutePath
        env["SQLITE_TMPDIR"] = tmpDir.absolutePath
        env["TMPDIR"] = tmpDir.absolutePath
        env["HOME"] = homeDir.absolutePath
        env["LD_LIBRARY_PATH"] = nativeDir.absolutePath

        val proc = pb.start()
        val writer = BufferedWriter(OutputStreamWriter(proc.outputStream, Charsets.UTF_8))
        synchronized(nodeLock) {
          if (!GatewayStateHolder.current().serverEnabled) {
            proc.destroyForcibly()
            return@thread
          }
          nodeProcess = proc
          nodeStdin = writer
        }

        proc.inputStream.bufferedReader().useLines { lines ->
          for (line in lines) {
            if (line.startsWith(EVENT_PREFIX)) {
              handleNodeEvent(line.removePrefix(EVENT_PREFIX).trim())
            }
          }
        }

        val exitCode = try { proc.waitFor() } catch (_: InterruptedException) { -1 }
        val shouldReportError = synchronized(nodeLock) {
          val wasCurrent = nodeProcess === proc
          if (wasCurrent) {
            nodeProcess = null
            nodeStdin = null
          }
          wasCurrent && GatewayStateHolder.current().serverEnabled
        }
        if (shouldReportError) {
          GatewayStateHolder.update {
            it.copy(
              serverRunning = false,
              lastError = "Gateway process exited (code $exitCode)",
            )
          }
          updateNotification()
        }
      } catch (err: Exception) {
        GatewayStateHolder.update {
          it.copy(
            serverRunning = false,
            lastError = err.message ?: "Failed to start gateway",
          )
        }
        updateNotification()
      }
    }
  }

  private fun handleNodeEvent(rawJson: String) {
    try {
      val obj = JSONObject(rawJson)
      when (obj.optString("type")) {
        "ready" -> {
          val port = obj.optInt("port", 3456)
          val token = obj.optString("sessionToken", "")
          val host = obj.optString("host", "127.0.0.1")
          GatewayStateHolder.update {
            it.copy(
              serverRunning = true,
              port = port,
              bindHost = host,
              sessionToken = token,
              lanMode = keystore.isLanMode(),
              lanIp = currentLanIp(),
              lastError = null,
            )
          }
          updateNotification()
          requestTileRefresh()
        }
        "fatal" -> {
          GatewayStateHolder.update {
            it.copy(
              serverRunning = false,
              lastError = obj.optString("message", "Gateway fatal error"),
            )
          }
          updateNotification()
        }
      }
    } catch (_: Exception) {
      // Ignore unparseable log line
    }
  }

  private fun restartServerForLanChange() {
    stopTunnel()
    stopNodeProcessOnly()
    ensureGatewayRunning()
  }

  private fun stopGateway(stopService: Boolean) {
    GatewayStateHolder.update {
      it.copy(
        serverEnabled = false,
        serverRunning = false,
        sessionToken = "",
        tunnelState = TunnelStatus.OFF,
        tunnelUrl = null,
        tunnelError = null,
      )
    }
    requestTileRefresh()
    releaseWakeLock()
    if (stopService) {
      if (foregroundStarted) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
          stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
          @Suppress("DEPRECATION")
          stopForeground(true)
        }
        foregroundStarted = false
      }
      thread(isDaemon = true, name = "freellmapi-stop") {
        stopTunnel()
        stopNodeProcessOnly()
        imageBridge.stop()
        stopSelf()
      }
    } else {
      stopTunnel()
      stopNodeProcessOnly()
      imageBridge.stop()
    }
  }

  private fun stopNodeProcessOnly() {
    val proc: Process?
    val writer: BufferedWriter?
    synchronized(nodeLock) {
      proc = nodeProcess
      writer = nodeStdin
      nodeProcess = null
      nodeStdin = null
    }
    if (writer != null) {
      try {
        writer.write("""{"type":"shutdown"}""" + "\n")
        writer.flush()
      } catch (_: Exception) {}
    }
    if (proc != null) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          if (!proc.waitFor(2500, TimeUnit.MILLISECONDS)) {
            proc.destroy()
            if (!proc.waitFor(1000, TimeUnit.MILLISECONDS)) {
              proc.destroyForcibly()
            }
          }
        } else {
          proc.destroy()
        }
      } catch (_: Exception) {
        proc.destroyForcibly()
      }
    }
  }

  private fun startTunnelIfReady() {
    if (!BuildConfig.HAS_CLOUDFLARED) {
      GatewayStateHolder.update {
        it.copy(tunnelState = TunnelStatus.OFF, tunnelUrl = null, tunnelError = null)
      }
      return
    }
    val cur = GatewayStateHolder.current()
    if (!cur.serverEnabled || !cur.serverRunning) {
      GatewayStateHolder.update {
        it.copy(tunnelState = TunnelStatus.ERROR, tunnelError = "Start gateway before starting tunnel")
      }
      return
    }
    val tm = tunnelManager ?: run {
      val nativeDir = File(applicationInfo.nativeLibraryDir)
      val runtimeDir = File(filesDir, "runtime")
      QuickTunnelManager(File(nativeDir, "libcloudflared.so"), File(runtimeDir, "cert.pem").absolutePath)
        .also { tunnelManager = it }
    }
    val named = keystore.getNamedTunnelConfig()
    tm.start(
      localPort = cur.port,
      dnsServers = currentDnsServers(),
      namedToken = named.token,
      namedHostname = named.customHostname,
      useNamed = named.useNamed,
      listener = object : QuickTunnelManager.Listener {
        override fun onTunnelState(status: TunnelStatus, url: String?, error: String?) {
          val host = url?.let { runCatching { URI(it).host }.getOrNull() }
          sendNodeIpc(
            JSONObject()
              .put("type", "tunnel")
              .put("active", status == TunnelStatus.RUNNING && url != null)
              .put("host", host ?: JSONObject.NULL)
              .toString(),
          )
          GatewayStateHolder.update {
            it.copy(
              tunnelState = status,
              tunnelUrl = url,
              tunnelError = error,
            )
          }
          updateNotification()
          requestTileRefresh()
        }
      },
    )
  }

  private fun stopTunnel() {
    tunnelManager?.stop(
      silent = false,
      listener = object : QuickTunnelManager.Listener {
        override fun onTunnelState(status: TunnelStatus, url: String?, error: String?) {
          GatewayStateHolder.update {
            it.copy(tunnelState = status, tunnelUrl = url, tunnelError = error)
          }
        }
      },
    )
    sendNodeIpc("""{"type":"tunnel","active":false,"host":null}""")
    updateNotification()
    requestTileRefresh()
  }

  private fun sendNodeIpc(jsonLine: String) {
    synchronized(nodeLock) {
      try {
        nodeStdin?.apply {
          write(jsonLine)
          write("\n")
          flush()
        }
      } catch (_: Exception) {
        // Node may be exiting
      }
    }
  }

  private fun ensureRuntimeAssetsExtracted(): File {
    val runtimeDir = File(filesDir, "runtime").apply { mkdirs() }
    val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
    } else {
      @Suppress("DEPRECATION")
      packageManager.getPackageInfo(packageName, 0)
    }
    val marker = "${BuildConfig.VERSION_NAME}:${pkgInfo.lastUpdateTime}"
    val markerFile = File(runtimeDir, "version.marker")
    val serverOut = File(runtimeDir, "server.mjs")
    val certOut = File(runtimeDir, "cert.pem")
    val distOut = File(runtimeDir, "client-dist")

    if (markerFile.exists() && markerFile.readText() == marker && serverOut.exists() && certOut.exists() && distOut.exists()) {
      return runtimeDir
    }

    copyAssetFile("server.mjs", serverOut)
    copyAssetFile("cert.pem", certOut)
    distOut.deleteRecursively()
    copyAssetDirectory("client-dist", distOut)
    markerFile.writeText(marker)
    return runtimeDir
  }

  private fun copyAssetFile(assetPath: String, dest: File) {
    dest.parentFile?.mkdirs()
    assets.open(assetPath).use { input ->
      dest.outputStream().use { output -> input.copyTo(output) }
    }
  }

  private fun copyAssetDirectory(assetDir: String, destDir: File) {
    val children = assets.list(assetDir) ?: return
    destDir.mkdirs()
    for (name in children) {
      val childAsset = if (assetDir.isEmpty()) name else "$assetDir/$name"
      val sub = assets.list(childAsset)
      if (!sub.isNullOrEmpty()) {
        copyAssetDirectory(childAsset, File(destDir, name))
      } else {
        copyAssetFile(childAsset, File(destDir, name))
      }
    }
  }

  private fun refreshNamedAndBatteryState() {
    val named = keystore.getNamedTunnelConfig()
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val ignoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      pm.isIgnoringBatteryOptimizations(packageName)
    } else {
      true
    }
    GatewayStateHolder.update {
      it.copy(
        namedTunnelConfigured = named.token.isNotBlank(),
        namedTunnelHostname = named.customHostname.ifBlank { null },
        useNamedTunnel = named.useNamed,
        lanMode = keystore.isLanMode(),
        lanIp = currentLanIp(),
        batteryOptimizationIgnored = ignoringBattery,
      )
    }
  }

  private fun registerNetworkMonitor() {
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      val cb = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          pushDnsAndResume()
        }

        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
          pushDnsAndResume()
        }
      }
      try {
        cm.registerDefaultNetworkCallback(cb)
        networkCallback = cb
      } catch (_: Exception) {
        // Fallback silently on restricted builds
      }
    }
  }

  private fun unregisterNetworkMonitor() {
    val cb = networkCallback ?: return
    networkCallback = null
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    runCatching { cm.unregisterNetworkCallback(cb) }
  }

  private fun pushDnsAndResume() {
    val servers = currentDnsServers()
    val payload = JSONObject()
      .put("type", "dns")
      .put("servers", JSONArray(servers))
      .toString()
    sendNodeIpc(payload)
    sendNodeIpc("""{"type":"network-resume"}""")
    GatewayStateHolder.update { it.copy(lanIp = currentLanIp()) }
  }

  private fun currentDnsServers(): List<String> {
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    val lp = if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      cm.getLinkProperties(cm.activeNetwork)
    } else {
      null
    }
    val discovered = lp?.dnsServers
      ?.mapNotNull { it.hostAddress }
      ?.filter { !it.startsWith("127.") && !it.startsWith("::1") }
      ?.distinct()
      .orEmpty()
    return (discovered + listOf("1.1.1.1", "8.8.8.8")).distinct()
  }

  private fun currentLanIp(): String? {
    return try {
      val interfaces = NetworkInterface.getNetworkInterfaces() ?: return null
      while (interfaces.hasMoreElements()) {
        val ni = interfaces.nextElement()
        if (!ni.isUp || ni.isLoopback) continue
        val addrs = ni.inetAddresses
        while (addrs.hasMoreElements()) {
          val addr = addrs.nextElement()
          if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
            return addr.hostAddress
          }
        }
      }
      null
    } catch (_: Exception) {
      null
    }
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FreeLLMAPI::GatewayWakeLock").apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let { wl ->
      if (wl.isHeld) runCatching { wl.release() }
    }
    wakeLock = null
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "FreeLLMAPI Gateway",
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = "Keeps your FreeLLMAPI local server and optional tunnel running"
        setShowBadge(false)
      }
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.createNotificationChannel(channel)
    }
  }

  private fun buildNotification(): Notification {
    val st = GatewayStateHolder.current()
    val statusLine = when {
      st.lastError != null -> "Error: ${st.lastError}"
      !st.serverRunning -> "Starting local gateway..."
      st.tunnelUrl != null -> "Port ${st.port} • Tunnel live"
      st.lanMode && st.lanIp != null -> "LAN ${st.lanIp}:${st.port}"
      else -> "Listening on 127.0.0.1:${st.port}"
    }

    val openIntent = PendingIntent.getActivity(
      this,
      1,
      Intent(this, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val stopIntent = PendingIntent.getService(
      this,
      2,
      Intent(this, ServerForegroundService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val tunnelIntent = PendingIntent.getService(
      this,
      3,
      Intent(this, ServerForegroundService::class.java).setAction(ACTION_TOGGLE_TUNNEL),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val tunnelBtnText = if (st.tunnelState == TunnelStatus.RUNNING || st.tunnelState == TunnelStatus.STARTING) {
      "Stop Tunnel"
    } else {
      "Quick Tunnel"
    }

    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("FreeLLMAPI Active")
      .setContentText(statusLine)
      .setSmallIcon(R.drawable.ic_tile_gateway)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(openIntent)
    if (BuildConfig.HAS_CLOUDFLARED) {
      builder.addAction(0, tunnelBtnText, tunnelIntent)
    }
    return builder
      .addAction(0, "Stop", stopIntent)
      .build()
  }

  private fun updateNotification() {
    if (!foregroundStarted) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(NOTIFICATION_ID, buildNotification())
  }

  private fun requestTileRefresh() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      runCatching {
        TileService.requestListeningState(
          applicationContext,
          ComponentName(applicationContext, FreeLlmTileService::class.java),
        )
      }
    }
  }

  companion object {
    private const val CHANNEL_ID = "freellmapi_gateway_channel"
    private const val NOTIFICATION_ID = 4401
    private const val EVENT_PREFIX = "[FREEAPI_EVENT] "

    const val ACTION_START = "co.freellmapi.app.action.START"
    const val ACTION_STOP = "co.freellmapi.app.action.STOP"
    const val ACTION_ENABLE_TUNNEL = "co.freellmapi.app.action.ENABLE_TUNNEL"
    const val ACTION_DISABLE_TUNNEL = "co.freellmapi.app.action.DISABLE_TUNNEL"
    const val ACTION_TOGGLE_TUNNEL = "co.freellmapi.app.action.TOGGLE_TUNNEL"
    const val ACTION_SET_LAN = "co.freellmapi.app.action.SET_LAN"
    const val ACTION_REFRESH_TUNNEL_CONFIG = "co.freellmapi.app.action.REFRESH_TUNNEL_CONFIG"
    const val EXTRA_LAN_ENABLED = "lan_enabled"

    fun sendAction(
      context: Context,
      action: String,
      lanEnabled: Boolean? = null,
    ) {
      val intent = Intent(context, ServerForegroundService::class.java).setAction(action)
      if (lanEnabled != null) intent.putExtra(EXTRA_LAN_ENABLED, lanEnabled)
      if (action == ACTION_START && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ContextCompat.startForegroundService(context, intent)
      } else {
        context.startService(intent)
      }
    }
  }
}
