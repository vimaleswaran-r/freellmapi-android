package co.freellmapi.app.state

import co.freellmapi.app.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONObject

enum class TunnelStatus(val wire: String) {
  OFF("off"),
  STARTING("starting"),
  RUNNING("running"),
  ERROR("error"),
}

data class GatewayState(
  val serverEnabled: Boolean = true,
  val serverRunning: Boolean = false,
  val port: Int = 3456,
  val bindHost: String = "127.0.0.1",
  val lanMode: Boolean = false,
  val lanIp: String? = null,
  val tunnelState: TunnelStatus = TunnelStatus.OFF,
  val tunnelUrl: String? = null,
  val tunnelError: String? = null,
  val tunnelProtocol: String = "quic",
  val tunnelSupported: Boolean = BuildConfig.HAS_CLOUDFLARED,
  val namedTunnelConfigured: Boolean = false,
  val namedTunnelHostname: String? = null,
  val useNamedTunnel: Boolean = false,
  val sessionToken: String = "",
  val batteryOptimizationIgnored: Boolean = false,
  val lastError: String? = null,
) {
  fun toStatusJson(): String {
    return JSONObject()
      .put("serverEnabled", serverEnabled)
      .put("serverRunning", serverRunning)
      .put("port", port)
      .put("bindHost", bindHost)
      .put("lanMode", lanMode)
      .put("lanIp", lanIp ?: JSONObject.NULL)
      .put("tunnelState", tunnelState.wire)
      .put("tunnelUrl", tunnelUrl ?: JSONObject.NULL)
      .put("tunnelError", tunnelError ?: JSONObject.NULL)
      .put("tunnelProtocol", tunnelProtocol)
      .put("tunnelSupported", tunnelSupported)
      .put("namedTunnelConfigured", namedTunnelConfigured)
      .put("namedTunnelHostname", namedTunnelHostname ?: JSONObject.NULL)
      .put("useNamedTunnel", useNamedTunnel)
      .put("batteryOptimizationIgnored", batteryOptimizationIgnored)
      .toString()
  }
}

object GatewayStateHolder {
  private val _state = MutableStateFlow(GatewayState())
  val state: StateFlow<GatewayState> = _state.asStateFlow()

  fun current(): GatewayState = _state.value

  fun update(transform: (GatewayState) -> GatewayState) {
    _state.update(transform)
  }
}
