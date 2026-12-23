// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import { AndroidNavbarControls } from './android-controls'
import { DEFAULT_ANDROID_STATUS, type FreeApiAndroidBridge } from '@/lib/android-bridge'

vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(async (url: string) => {
    if (url === '/api/client-profiles') return { id: 1, name: 'Mobile', key: 'sk-cp-testmobile123' }
    if (url === '/api/settings/url-tokens') return { id: 2, label: 'Mobile', token: 'flmurl_testtoken' }
    return {}
  }),
}))

let root: Root, container: HTMLDivElement, client: QueryClient

function mockBridge(overrides?: Partial<FreeApiAndroidBridge>) {
  const bridge: FreeApiAndroidBridge = {
    isAndroidApp: () => true,
    getSessionToken: () => 'tok-123',
    getStatusJson: () => JSON.stringify({
      ...DEFAULT_ANDROID_STATUS,
      tunnelState: 'running',
      tunnelUrl: 'https://demo-tunnel.trycloudflare.com',
      namedTunnelConfigured: true,
      namedTunnelHostname: 'llm.example.com',
      useNamedTunnel: true,
    }),
    setServerEnabled: vi.fn(),
    setTunnelEnabled: vi.fn(),
    setLanEnabled: vi.fn(),
    setNamedTunnelConfig: vi.fn(),
    copyText: vi.fn(),
    shareText: vi.fn(),
    openExternalUrl: vi.fn(),
    generateQrDataUrl: () => 'data:image/png;base64,iVBORw0KGgo=',
    requestBatteryOptimizationExemption: vi.fn(),
    ...overrides,
  }
  window.__FREEAPI_ANDROID__ = bridge
  return bridge
}

async function mount(node: ReactNode) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en">{node}</I18nProvider>
      </QueryClientProvider>,
    )
  })
}

describe('AndroidNavbarControls', () => {
  beforeEach(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    client.clear()
    container.remove()
    delete window.__FREEAPI_ANDROID__
  })

  it('renders nothing outside Android WebView', async () => {
    await mount(<AndroidNavbarControls />)
    expect(container.textContent).toBe('')
  })

  it('wires power switch and Quick Tunnel trigger to Android bridge', async () => {
    const bridge = mockBridge()
    await mount(<AndroidNavbarControls />)

    const powerSwitch = container.querySelector('[data-testid="android-power-switch"]') as HTMLElement
    expect(powerSwitch).not.toBeNull()
    await act(async () => {
      powerSwitch.click()
    })
    expect(bridge.setServerEnabled).toHaveBeenCalledWith(false)

    const tunnelBtn = container.querySelector('[data-testid="android-tunnel-trigger"]') as HTMLElement
    expect(tunnelBtn.textContent).toContain('Live')
    await act(async () => {
      tunnelBtn.click()
    })

    const hostInput = document.body.querySelector('input[placeholder="llm.yourdomain.com"]') as HTMLInputElement
    expect(hostInput?.value).toBe('llm.example.com')

    const tunnelSwitch = document.body.querySelector('[data-testid="android-quick-tunnel-switch"]') as HTMLElement
    expect(tunnelSwitch).not.toBeNull()
    await act(async () => {
      tunnelSwitch.click()
    })
    expect(bridge.setTunnelEnabled).toHaveBeenCalledWith(false)
  })
})
