// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveBlobFile } from './download'

describe('saveBlobFile', () => {
  afterEach(() => {
    delete window.__FREEAPI_ANDROID__
    vi.restoreAllMocks()
  })

  it('delegates directly to Android saveBase64Download when bridge is available', async () => {
    const saveBase64Download = vi.fn()
    window.__FREEAPI_ANDROID__ = {
      isAndroidApp: () => true,
      getSessionToken: () => 'tok',
      getStatusJson: () => '{}',
      setServerEnabled: vi.fn(),
      setTunnelEnabled: vi.fn(),
      setLanEnabled: vi.fn(),
      setNamedTunnelConfig: vi.fn(),
      copyText: vi.fn(),
      shareText: vi.fn(),
      openExternalUrl: vi.fn(),
      generateQrDataUrl: () => '',
      requestBatteryOptimizationExemption: vi.fn(),
      saveBase64Download,
    }

    const blob = new Blob(['{"ok":true}'], { type: 'application/json' })
    await saveBlobFile(blob, 'freellmapi-keys.json')

    expect(saveBase64Download).toHaveBeenCalledTimes(1)
    const [name, b64, mime] = saveBase64Download.mock.calls[0]!
    expect(name).toBe('freellmapi-keys.json')
    expect(atob(b64)).toBe('{"ok":true}')
    expect(mime).toBe('application/json')
  })

  it('clicks an anchor download and defers object URL revocation in browsers', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const createSpy = vi.fn(() => 'blob:http://127.0.0.1/fake-id')
    const revokeSpy = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: createSpy, revokeObjectURL: revokeSpy })
    vi.useFakeTimers()

    try {
      await saveBlobFile(new Blob(['GROQ_API_KEY=gsk_1'], { type: 'text/plain' }), 'freellmapi-keys.env')
      expect(clickSpy).toHaveBeenCalledTimes(1)
      expect(revokeSpy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(revokeSpy).toHaveBeenCalledWith('blob:http://127.0.0.1/fake-id')
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})
