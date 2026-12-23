package co.freellmapi.app.tile

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import co.freellmapi.app.security.AndroidKeystoreManager
import co.freellmapi.app.service.ServerForegroundService
import co.freellmapi.app.state.GatewayStateHolder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class FreeLlmTileService : TileService() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private var stateJob: Job? = null

  override fun onStartListening() {
    super.onStartListening()
    val persistedEnabled = AndroidKeystoreManager(applicationContext).isGatewayEnabled()
    val cur = GatewayStateHolder.current()
    if (!cur.serverRunning && cur.serverEnabled != persistedEnabled) {
      GatewayStateHolder.update { it.copy(serverEnabled = persistedEnabled) }
    }
    stateJob?.cancel()
    stateJob = scope.launch {
      GatewayStateHolder.state.collect { state ->
        val tile = qsTile ?: return@collect
        tile.state = if (state.serverEnabled) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
          tile.subtitle = when {
            !state.serverEnabled -> "Off"
            state.tunnelUrl != null -> "Tunnel live"
            state.serverRunning -> ":${state.port}"
            else -> "Starting..."
          }
        }
        tile.updateTile()
      }
    }
  }

  override fun onStopListening() {
    stateJob?.cancel()
    stateJob = null
    super.onStopListening()
  }

  override fun onClick() {
    super.onClick()
    val cur = GatewayStateHolder.current()
    val currentEnabled = if (cur.serverRunning) {
      cur.serverEnabled
    } else {
      AndroidKeystoreManager(applicationContext).isGatewayEnabled()
    }
    if (currentEnabled) {
      ServerForegroundService.sendAction(this, ServerForegroundService.ACTION_STOP)
    } else {
      ServerForegroundService.sendAction(this, ServerForegroundService.ACTION_START)
    }
  }

  override fun onDestroy() {
    scope.cancel()
    super.onDestroy()
  }
}
