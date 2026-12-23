package co.freellmapi.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import android.app.Activity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import co.freellmapi.app.security.AndroidKeystoreManager
import co.freellmapi.app.service.ServerForegroundService
import co.freellmapi.app.state.GatewayState
import co.freellmapi.app.state.GatewayStateHolder
import co.freellmapi.app.ui.theme.FreeLLMAPITheme
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import java.io.ByteArrayOutputStream

class MainActivity : ComponentActivity() {
  private lateinit var keystore: AndroidKeystoreManager
  private var webViewRef: WebView? = null
  private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
  private var pendingExportBytes: ByteArray? = null
  private var pendingPermissionRequest: PermissionRequest? = null
  private var webDarkTheme by mutableStateOf<Boolean?>(null)

  private val notificationPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { /* Service functions cleanly either way */ }

  private val audioPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { granted ->
    val req = pendingPermissionRequest
    pendingPermissionRequest = null
    if (req != null) {
      if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else req.deny()
    }
  }

  private val openSingleDocumentLauncher = registerForActivityResult(
    ActivityResultContracts.OpenDocument(),
  ) { uri ->
    val cb = fileChooserCallback
    fileChooserCallback = null
    cb?.onReceiveValue(if (uri == null) null else arrayOf(uri))
  }

  private val openMultipleDocumentsLauncher = registerForActivityResult(
    ActivityResultContracts.OpenMultipleDocuments(),
  ) { uris ->
    val cb = fileChooserCallback
    fileChooserCallback = null
    cb?.onReceiveValue(if (uris.isNullOrEmpty()) null else uris.toTypedArray())
  }

  private val createDocumentLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult(),
  ) { result ->
    val bytes = pendingExportBytes
    pendingExportBytes = null
    val uri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
    if (uri != null && bytes != null) {
      runCatching {
        contentResolver.openOutputStream(uri)?.use { out -> out.write(bytes) }
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    keystore = AndroidKeystoreManager(applicationContext)

    requestNotificationPermissionIfNeeded()

    val startEnabled = keystore.isGatewayEnabled()
    GatewayStateHolder.update { it.copy(serverEnabled = startEnabled) }
    if (startEnabled) {
      ServerForegroundService.sendAction(this, ServerForegroundService.ACTION_START)
    }

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = webViewRef
          if (wv != null && wv.canGoBack()) {
            wv.goBack()
          } else {
            this.isEnabled = false
            onBackPressedDispatcher.onBackPressed()
          }
        }
      },
    )

    enableEdgeToEdge()
    setContent {
      FreeLLMAPITheme {
        val state by GatewayStateHolder.state.collectAsStateWithLifecycle()
        val systemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val effectiveDark = if (state.serverEnabled && state.serverRunning) {
          webDarkTheme ?: false
        } else {
          systemDark
        }
        val view = LocalView.current
        SideEffect {
          val controller = WindowCompat.getInsetsController(window, view)
          controller.isAppearanceLightStatusBars = !effectiveDark
          controller.isAppearanceLightNavigationBars = !effectiveDark
        }
        Surface(
          modifier = Modifier.fillMaxSize(),
          color = if (effectiveDark) ComposeColor(0xFF0B0D12) else ComposeColor(0xFFFAFAFA),
        ) {
          Box(modifier = Modifier.fillMaxSize().safeDrawingPadding()) {
            GatewayRootScreen(state = state)
          }
        }
      }
    }
  }

  override fun onResume() {
    super.onResume()
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val ignoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      pm.isIgnoringBatteryOptimizations(packageName)
    } else {
      true
    }
    GatewayStateHolder.update { it.copy(batteryOptimizationIgnored = ignoringBattery) }
  }

  override fun onDestroy() {
    pendingPermissionRequest?.deny()
    pendingPermissionRequest = null
    fileChooserCallback?.onReceiveValue(null)
    fileChooserCallback = null
    webViewRef?.apply {
      stopLoading()
      destroy()
    }
    webViewRef = null
    super.onDestroy()
  }

  private fun requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val perm = Manifest.permission.POST_NOTIFICATIONS
      if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
        notificationPermissionLauncher.launch(perm)
      }
    }
  }

  @Composable
  private fun GatewayRootScreen(state: GatewayState) {
    val standbyHtml = remember {
      assets.open("standby.html").bufferedReader().use { it.readText() }
    }
    val darkTheme = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    LaunchedEffect(state) {
      val json = state.toStatusJson()
      webViewRef?.post {
        webViewRef?.evaluateJavascript("window.__onFreeApiAndroidState && window.__onFreeApiAndroidState($json);", null)
      }
    }

    if (state.serverEnabled && !state.serverRunning) {
      Box(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.Center,
        ) {
          if (state.lastError != null) {
            Text(
              text = "Failed to start FreeLLMAPI",
              style = MaterialTheme.typography.titleMedium,
              color = MaterialTheme.colorScheme.error,
            )
            Spacer(Modifier.height(8.dp))
            Text(
              text = state.lastError,
              style = MaterialTheme.typography.bodySmall,
              textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(16.dp))
            Button(onClick = {
              ServerForegroundService.sendAction(this@MainActivity, ServerForegroundService.ACTION_START)
            }) {
              Text("Retry")
            }
          } else {
            CircularProgressIndicator()
            Spacer(Modifier.height(16.dp))
            Text("Starting FreeLLMAPI gateway...", style = MaterialTheme.typography.bodyMedium)
          }
        }
      }
      return
    }

    var loadedTarget by remember { mutableStateOf<String?>(null) }
    val targetKey = if (!state.serverEnabled) "standby" else "http://127.0.0.1:${state.port}/"

    AndroidView(
      modifier = Modifier.fillMaxSize(),
      factory = { ctx ->
        createHardenedWebView(ctx).also { wv -> webViewRef = wv }
      },
      update = { wv ->
        if (loadedTarget != targetKey) {
          loadedTarget = targetKey
          if (targetKey == "standby") {
            val themedHtml = standbyHtml.replace(
              "<html lang=\"en\">",
              "<html lang=\"en\" data-theme=\"${if (darkTheme) "dark" else "light"}\">",
            )
            wv.loadDataWithBaseURL("http://127.0.0.1/", themedHtml, "text/html", "UTF-8", null)
          } else {
            wv.loadUrl(targetKey)
          }
        }
      },
    )
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun createHardenedWebView(context: Context): WebView {
    return WebView(context).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.allowFileAccess = false
      // Required so WebView's <input type="file"> can read SAF content:// URIs
      // returned by OpenDocument / OpenMultipleDocuments.
      settings.allowContentAccess = true
      @Suppress("DEPRECATION")
      settings.allowFileAccessFromFileURLs = false
      @Suppress("DEPRECATION")
      settings.allowUniversalAccessFromFileURLs = false
      settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      settings.mediaPlaybackRequiresUserGesture = false
      settings.setSupportMultipleWindows(true)
      settings.javaScriptCanOpenWindowsAutomatically = true

      addJavascriptInterface(FreeApiAndroidInterface(), "__FREEAPI_ANDROID__")

      webViewClient = object : WebViewClient() {
        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
          super.onPageStarted(view, url, favicon)
          val verLiteral = org.json.JSONObject.quote(BuildConfig.VERSION_NAME)
          val inject = """
            (function() {
              window.__FREEAPI_DESKTOP__ = true;
              window.__FREEAPI_PLATFORM__ = 'android';
              window.__FREEAPI_VERSION__ = $verLiteral;
              window.__FREEAPI_SESSION__ = function() {
                if (!window.__FREEAPI_ANDROID__) return Promise.resolve('');
                return Promise.resolve(window.__FREEAPI_ANDROID__.getSessionToken());
              };
              if (!window.__flmBlobHooked) {
                window.__flmBlobHooked = true;
                var origCreateObjectURL = URL.createObjectURL.bind(URL);
                window.__flmBlobCache = new Map();
                window.__flmDownloadNames = new Map();
                URL.createObjectURL = function(blob) {
                  var url = origCreateObjectURL(blob);
                  try { window.__flmBlobCache.set(url, blob); } catch (e) {}
                  return url;
                };
                document.addEventListener('click', function(ev) {
                  var a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;
                  if (a && a.href && a.download) {
                    try { window.__flmDownloadNames.set(a.href, a.download); } catch (e) {}
                  }
                }, true);
              }
              if (!window.__flmThemeSynced && window.__FREEAPI_ANDROID__ && window.__FREEAPI_ANDROID__.setWebTheme) {
                window.__flmThemeSynced = true;
                var syncTheme = function() {
                  try {
                    window.__FREEAPI_ANDROID__.setWebTheme(document.documentElement.classList.contains('dark'));
                  } catch (e) {}
                };
                syncTheme();
                new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
              }
            })();
          """.trimIndent()
          view?.evaluateJavascript(inject, null)
        }

        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
          val u = request?.url ?: return false
          val host = u.host?.lowercase()
          val isLocalOrigin = (host == "127.0.0.1" || host == "localhost") && u.scheme == "http"
          if (isLocalOrigin) return false
          openExternal(u)
          return true
        }
      }

      webChromeClient = object : WebChromeClient() {
        override fun onShowFileChooser(
          webView: WebView?,
          filePathCallback: ValueCallback<Array<Uri>>?,
          fileChooserParams: FileChooserParams?,
        ): Boolean {
          fileChooserCallback?.onReceiveValue(null)
          fileChooserCallback = filePathCallback
          val mimeTypes = resolveDocumentMimeTypes(fileChooserParams?.acceptTypes)
          val multi = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
          val launched = runCatching {
            if (multi) {
              openMultipleDocumentsLauncher.launch(mimeTypes)
            } else {
              openSingleDocumentLauncher.launch(mimeTypes)
            }
          }
          if (launched.isFailure) {
            fileChooserCallback?.onReceiveValue(null)
            fileChooserCallback = null
            return false
          }
          return true
        }

        override fun onPermissionRequest(request: PermissionRequest?) {
          val req = request ?: return
          val originHost = req.origin?.host?.lowercase()
          val isLocal = req.origin?.scheme == "http" && (originHost == "127.0.0.1" || originHost == "localhost")
          if (!isLocal || !req.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
            req.deny()
            return
          }
          runOnUiThread {
            if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
              req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            } else {
              pendingPermissionRequest?.deny()
              pendingPermissionRequest = req
              audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
          }
        }

        override fun onCreateWindow(
          view: WebView?,
          isDialog: Boolean,
          isUserGesture: Boolean,
          resultMsg: Message?,
        ): Boolean {
          val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
          val tempWebView = WebView(this@MainActivity)
          tempWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView?, req: WebResourceRequest?): Boolean {
              val u = req?.url
              if (u != null) {
                val host = u.host?.lowercase()
                val isLocalOrigin = (host == "127.0.0.1" || host == "localhost") && u.scheme == "http"
                if (isLocalOrigin) {
                  view?.loadUrl(u.toString())
                } else {
                  openExternal(u)
                }
              }
              tempWebView.destroy()
              return true
            }
          }
          transport.webView = tempWebView
          resultMsg.sendToTarget()
          return true
        }
      }

      setDownloadListener { url, _, contentDisposition, mimeType, _ ->
        val fallbackName = when {
          contentDisposition?.contains("filename=") == true ->
            contentDisposition.substringAfter("filename=").trim('"', ' ', ';')
          else -> "freellmapi-export.json"
        }
        val safeMime = mimeType?.trim()?.takeIf { it.contains('/') } ?: ""
        if (url.startsWith("blob:") || url.startsWith("data:") || url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) {
          val js = """
            (function() {
              var u = ${org.json.JSONObject.quote(url)};
              var mappedName = (window.__flmDownloadNames && window.__flmDownloadNames.get(u)) || ${org.json.JSONObject.quote(fallbackName)};
              var finish = function(blob) {
                var reader = new FileReader();
                reader.onloadend = function() {
                  var res = String(reader.result || '');
                  var idx = res.indexOf('base64,');
                  if (idx !== -1 && window.__FREEAPI_ANDROID__) {
                    window.__FREEAPI_ANDROID__.saveBase64Download(mappedName, res.slice(idx + 7), blob.type || ${org.json.JSONObject.quote(safeMime)});
                  }
                };
                reader.readAsDataURL(blob);
              };
              var cached = window.__flmBlobCache && window.__flmBlobCache.get(u);
              if (cached) {
                finish(cached);
                return;
              }
              fetch(u, { credentials: 'include' }).then(function(r) { return r.blob(); }).then(finish).catch(function() {});
            })();
          """.trimIndent()
          evaluateJavascript(js, null)
        } else {
          openExternal(Uri.parse(url))
        }
      }
    }
  }

  private fun resolveDocumentMimeTypes(rawTypes: Array<String>?): Array<String> {
    val entries = rawTypes
      ?.flatMap { it.split(',') }
      ?.map { it.trim().lowercase() }
      ?.filter { it.isNotEmpty() }
      .orEmpty()
    if (entries.isEmpty()) return arrayOf("*/*")
    // Android DocumentsUI only matches MIME types, never dot-extensions (.env, .json, .md),
    // and often classifies dotfiles or downloads as application/octet-stream. Only restrict
    // strictly when every token is a non-text category MIME like image/* or audio/*.
    val hasDotOrTextToken = entries.any {
      it.startsWith(".") || !it.contains("/") || it == "*/*" || it.startsWith("text/") || it == "application/json"
    }
    return if (hasDotOrTextToken) arrayOf("*/*") else entries.toTypedArray()
  }

  private fun resolveDownloadMime(filename: String, suppliedMime: String?): String {
    val lower = filename.lowercase()
    // Android MediaStore appends `.txt` to `.env`, `.md`, `.sql`, and `.log` when
    // saved via ACTION_CREATE_DOCUMENT with MIME `text/plain`. Use octet-stream so
    // the exact filename extension is preserved on disk.
    if (lower.endsWith(".env") || lower.endsWith(".jsonc") || lower.endsWith(".md") || lower.endsWith(".log") || lower.endsWith(".sql")) {
      return "application/octet-stream"
    }
    val cleanSupplied = suppliedMime?.substringBefore(';')?.trim()?.lowercase()
    if (!cleanSupplied.isNullOrBlank() && cleanSupplied.contains('/') && cleanSupplied != "application/octet-stream") {
      return cleanSupplied
    }
    return when {
      lower.endsWith(".json") -> "application/json"
      lower.endsWith(".txt") -> "text/plain"
      lower.endsWith(".csv") -> "text/csv"
      lower.endsWith(".svg") -> "image/svg+xml"
      lower.endsWith(".html") || lower.endsWith(".htm") -> "text/html"
      else -> "application/octet-stream"
    }
  }

  private fun openExternal(uri: Uri) {
    val scheme = uri.scheme?.lowercase()
    if (scheme != "http" && scheme != "https") return
    runCatching {
      val customTabs = CustomTabsIntent.Builder().build()
      customTabs.launchUrl(this, uri)
    }.onFailure {
      runCatching {
        startActivity(Intent(Intent.ACTION_VIEW, uri))
      }
    }
  }

  inner class FreeApiAndroidInterface {
    @JavascriptInterface
    fun isAndroidApp(): Boolean = true

    @JavascriptInterface
    fun getSessionToken(): String = GatewayStateHolder.current().sessionToken

    @JavascriptInterface
    fun getStatusJson(): String = GatewayStateHolder.current().toStatusJson()

    @JavascriptInterface
    fun setServerEnabled(enabled: Boolean) {
      if (enabled) {
        ServerForegroundService.sendAction(this@MainActivity, ServerForegroundService.ACTION_START)
      } else {
        ServerForegroundService.sendAction(this@MainActivity, ServerForegroundService.ACTION_STOP)
      }
    }

    @JavascriptInterface
    fun setTunnelEnabled(enabled: Boolean) {
      ServerForegroundService.sendAction(
        this@MainActivity,
        if (enabled) ServerForegroundService.ACTION_ENABLE_TUNNEL else ServerForegroundService.ACTION_DISABLE_TUNNEL,
      )
    }

    @JavascriptInterface
    fun setLanEnabled(enabled: Boolean) {
      ServerForegroundService.sendAction(
        this@MainActivity,
        ServerForegroundService.ACTION_SET_LAN,
        lanEnabled = enabled,
      )
    }

    @JavascriptInterface
    fun setNamedTunnelConfig(token: String, customHostname: String, useNamed: Boolean) {
      keystore.saveNamedTunnelConfig(token, customHostname, useNamed)
      ServerForegroundService.sendAction(
        this@MainActivity,
        ServerForegroundService.ACTION_REFRESH_TUNNEL_CONFIG,
      )
    }

    @JavascriptInterface
    fun copyText(text: String) {
      runOnUiThread {
        runCatching {
          val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
          cm.setPrimaryClip(ClipData.newPlainText("FreeLLMAPI", text))
        }
      }
    }

    @JavascriptInterface
    fun setWebTheme(dark: Boolean) {
      runOnUiThread {
        webDarkTheme = dark
      }
    }

    @JavascriptInterface
    fun shareText(title: String, text: String) {
      runOnUiThread {
        val intent = Intent(Intent.ACTION_SEND).apply {
          type = "text/plain"
          putExtra(Intent.EXTRA_SUBJECT, title)
          putExtra(Intent.EXTRA_TEXT, text)
        }
        startActivity(Intent.createChooser(intent, title))
      }
    }

    @JavascriptInterface
    fun openExternalUrl(url: String) {
      runOnUiThread {
        runCatching { openExternal(Uri.parse(url)) }
      }
    }

    @JavascriptInterface
    fun generateQrDataUrl(text: String): String {
      return try {
        val size = 256
        val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
        val pixels = IntArray(size * size)
        for (y in 0 until size) {
          val offset = y * size
          for (x in 0 until size) {
            pixels[offset + x] = if (matrix.get(x, y)) Color.BLACK else Color.WHITE
          }
        }
        val bmp = Bitmap.createBitmap(pixels, size, size, Bitmap.Config.RGB_565)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
      } catch (_: Exception) {
        ""
      }
    }

    @JavascriptInterface
    fun requestBatteryOptimizationExemption() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        runOnUiThread {
          runCatching {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
              data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
          }.onFailure {
            runCatching {
              startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
          }
        }
      }
    }

    @JvmOverloads
    @JavascriptInterface
    fun saveBase64Download(filename: String, base64Data: String, mimeType: String? = null) {
      val bytes = runCatching { Base64.decode(base64Data, Base64.DEFAULT) }.getOrNull() ?: return
      val safeName = filename.ifBlank { "freellmapi-export.json" }
      val resolvedMime = resolveDownloadMime(safeName, mimeType)
      runOnUiThread {
        pendingExportBytes = bytes
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = resolvedMime
          putExtra(Intent.EXTRA_TITLE, safeName)
        }
        runCatching { createDocumentLauncher.launch(intent) }.onFailure {
          pendingExportBytes = null
        }
      }
    }
  }
}
