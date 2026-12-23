// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { ImportKeysSection } from './import-keys-section'

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

let root: Root, container: HTMLDivElement, client: QueryClient

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.mocked(apiFetch).mockReset().mockResolvedValue({
    keys: [{ keyName: 'GROQ_API_KEY', keyValue: 'gsk_abc', detectedPlatform: 'groq', prefix: 'GROQ_', isDuplicate: false }],
    total: 1,
    skipped: [],
    duplicates: 0,
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  client.clear()
  container.remove()
})

describe('ImportKeysSection', () => {
  it('automatically previews selected .env and .json files', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <I18nProvider initialLocale="en">
            <ImportKeysSection />
          </I18nProvider>
        </QueryClientProvider>,
      )
    })

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).not.toBeNull()
    const envFile = new File(['GROQ_API_KEY=gsk_abc'], '.env', { type: 'text/plain' })
    Object.defineProperty(fileInput, 'files', { value: [envFile], configurable: true })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    expect(apiFetch).toHaveBeenCalledWith('/api/keys/preview', expect.objectContaining({ method: 'POST' }))
    expect(container.textContent).toContain('Import 1')
  })
})
