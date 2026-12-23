import { useEffect, useState } from 'react'

export type AndroidTunnelState = 'off' | 'starting' | 'running' | 'error'

export interface AndroidHostStatus {
  serverEnabled: boolean
  serverRunning: boolean
  port: number
  bindHost: string
  lanMode: boolean
  lanIp: string | null
  tunnelState: AndroidTunnelState
  tunnelUrl: string | null
  tunnelError: string | null
  tunnelProtocol: string
  tunnelSupported: boolean
  namedTunnelConfigured: boolean
  namedTunnelHostname: string | null
  useNamedTunnel: boolean
  batteryOptimizationIgnored: boolean
}

export interface FreeApiAndroidBridge {
  isAndroidApp: () => boolean
  getSessionToken: () => string
  getStatusJson: () => string
  setServerEnabled: (enabled: boolean) => void
  setTunnelEnabled: (enabled: boolean) => void
  setLanEnabled: (enabled: boolean) => void
  setNamedTunnelConfig: (token: string, customHostname: string, useNamed: boolean) => void
  copyText: (text: string) => void
  shareText: (title: string, text: string) => void
  openExternalUrl: (url: string) => void
  generateQrDataUrl: (text: string) => string
  requestBatteryOptimizationExemption: () => void
  saveBase64Download?: (filename: string, base64Data: string, mimeType?: string) => void
  setWebTheme?: (dark: boolean) => void
}

declare global {
  interface Window {
    __FREEAPI_ANDROID__?: FreeApiAndroidBridge
    __FREEAPI_DESKTOP__?: boolean
    __FREEAPI_PLATFORM__?: string
    __FREEAPI_SESSION__?: () => Promise<string>
    __onFreeApiAndroidState?: (status: AndroidHostStatus) => void
  }
}

export const ANDROID_STATE_EVENT = 'freellmapi:android-state'

export const DEFAULT_ANDROID_STATUS: AndroidHostStatus = {
  serverEnabled: true,
  serverRunning: true,
  port: 3456,
  bindHost: '127.0.0.1',
  lanMode: false,
  lanIp: null,
  tunnelState: 'off',
  tunnelUrl: null,
  tunnelError: null,
  tunnelProtocol: 'quic',
  tunnelSupported: true,
  namedTunnelConfigured: false,
  namedTunnelHostname: null,
  useNamedTunnel: false,
  batteryOptimizationIgnored: false,
}

export function getAndroidBridge(): FreeApiAndroidBridge | null {
  if (typeof window === 'undefined') return null
  const b = window.__FREEAPI_ANDROID__
  return b && typeof b.isAndroidApp === 'function' && b.isAndroidApp() ? b : null
}

export function isAndroidApp(): boolean {
  return getAndroidBridge() !== null
}

export function readAndroidStatus(): AndroidHostStatus {
  const bridge = getAndroidBridge()
  if (!bridge) return DEFAULT_ANDROID_STATUS
  try {
    const parsed = JSON.parse(bridge.getStatusJson()) as Partial<AndroidHostStatus>
    return { ...DEFAULT_ANDROID_STATUS, ...parsed }
  } catch {
    return DEFAULT_ANDROID_STATUS
  }
}

export function useAndroidBridge(): {
  isAndroid: boolean
  status: AndroidHostStatus
  bridge: FreeApiAndroidBridge | null
} {
  const bridge = getAndroidBridge()
  const [status, setStatus] = useState<AndroidHostStatus>(() => readAndroidStatus())

  useEffect(() => {
    if (!bridge) return
    setStatus(readAndroidStatus())

    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<AndroidHostStatus>).detail
      if (detail) setStatus({ ...DEFAULT_ANDROID_STATUS, ...detail })
      else setStatus(readAndroidStatus())
    }
    window.addEventListener(ANDROID_STATE_EVENT, handler)
    window.__onFreeApiAndroidState = (next) => {
      window.dispatchEvent(new CustomEvent(ANDROID_STATE_EVENT, { detail: next }))
    }

    // Also poll lightly while tunnel or server is transitioning so WebView never
    // misses a state update across background service reconnects.
    const interval = window.setInterval(
      () => setStatus(readAndroidStatus()),
      status.tunnelState === 'starting' || !status.serverRunning ? 1000 : 5000,
    )

    return () => {
      window.removeEventListener(ANDROID_STATE_EVENT, handler)
      window.clearInterval(interval)
    }
  }, [bridge, status.tunnelState, status.serverRunning])

  return { isAndroid: bridge !== null, status, bridge }
}
