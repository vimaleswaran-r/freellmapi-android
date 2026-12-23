package co.freellmapi.app.state

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayStateHolderTest {
  @Test
  fun defaultState_hasExpectedSafeDefaults() {
    val state = GatewayState()
    assertTrue(state.serverEnabled)
    assertFalse(state.serverRunning)
    assertEquals(3456, state.port)
    assertEquals("127.0.0.1", state.bindHost)
    assertEquals(TunnelStatus.OFF, state.tunnelState)
    assertEquals(null, state.namedTunnelHostname)
  }

  @Test
  fun update_preservesAndUpdatesNamedTunnelAndTunnelFields() {
    val original = GatewayStateHolder.current()
    try {
      GatewayStateHolder.update {
        it.copy(
          serverRunning = true,
          tunnelState = TunnelStatus.RUNNING,
          tunnelUrl = "https://demo.trycloudflare.com",
          namedTunnelConfigured = true,
          namedTunnelHostname = "llm.example.com",
          useNamedTunnel = true,
        )
      }
      val updated = GatewayStateHolder.current()
      assertTrue(updated.serverRunning)
      assertEquals("running", updated.tunnelState.wire)
      assertEquals("https://demo.trycloudflare.com", updated.tunnelUrl)
      assertTrue(updated.namedTunnelConfigured)
      assertEquals("llm.example.com", updated.namedTunnelHostname)
      assertTrue(updated.useNamedTunnel)
    } finally {
      GatewayStateHolder.update { original }
    }
  }
}
