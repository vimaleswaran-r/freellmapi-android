import { describe, expect, it } from 'vitest'
import type { ApiKey } from '../../../shared/types'
import {
  PROVIDER_PRESET_FORMAT,
  buildProviderPresetFromKey,
  parseProviderPresetJson,
} from './provider-preset'

describe('provider-preset', () => {
  it('parses fenced or plain preset JSON with model strings and objects', () => {
    const raw = [
      '```json',
      JSON.stringify({
        format: PROVIDER_PRESET_FORMAT,
        name: 'My Gateway',
        baseUrl: 'https://relay.example.com/v1/',
        groupLabel: 'Relays',
        modality: 'chat',
        supportsTools: true,
        supportsVision: true,
        monthlyTokenBudget: '5M',
        models: [
          'llama-3.3-70b',
          { model: 'qwen-2.5-72b', displayName: 'Qwen 72B' },
        ],
      }),
      '```',
    ].join('\n')

    const parsed = parseProviderPresetJson(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.preset).toMatchObject({
      format: PROVIDER_PRESET_FORMAT,
      name: 'My Gateway',
      baseUrl: 'https://relay.example.com/v1',
      groupLabel: 'Relays',
      modality: 'chat',
      supportsTools: true,
      supportsVision: true,
      monthlyTokenBudget: '5M',
    })
    expect(parsed.preset.models).toEqual([
      { model: 'llama-3.3-70b' },
      { model: 'qwen-2.5-72b', displayName: 'Qwen 72B' },
    ])
  })

  it('rejects unsupported formats, invalid JSON, and non-HTTP URLs', () => {
    expect(parseProviderPresetJson('not-json')).toEqual({ ok: false, errorKey: 'keys.presetInvalidJson' })
    expect(parseProviderPresetJson(JSON.stringify({ format: 'wrong-v9', baseUrl: 'https://x.com/v1' }))).toEqual({
      ok: false,
      errorKey: 'keys.presetUnsupportedFormat',
    })
    expect(parseProviderPresetJson(JSON.stringify({ baseUrl: 'ftp://x.com/v1' }))).toEqual({
      ok: false,
      errorKey: 'keys.presetInvalidUrl',
    })
  })

  it('exports a secret-free preset JSON from a configured custom ApiKey row', () => {
    const row = {
      id: 7,
      platform: 'custom',
      label: 'Local Ollama',
      maskedKey: 'no-key',
      baseUrl: 'http://127.0.0.1:11434/v1',
      groupLabel: 'Local',
      status: 'healthy',
      enabled: true,
      keyless: true,
      exportable: true,
      createdAt: '2026-01-01 00:00:00',
      lastCheckedAt: null,
      models: [
        { id: 1, kind: 'chat', modelId: 'qwen2.5:7b', displayName: 'Qwen 2.5 7B' },
      ],
    } as ApiKey

    const preset = buildProviderPresetFromKey(row)
    expect(preset).toEqual({
      format: PROVIDER_PRESET_FORMAT,
      name: 'Local Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      groupLabel: 'Local',
      modality: 'chat',
      keyless: true,
      models: [{ model: 'qwen2.5:7b', displayName: 'Qwen 2.5 7B' }],
    })
  })
})
