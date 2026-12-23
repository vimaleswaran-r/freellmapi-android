import type { ApiKey } from '../../../shared/types'

export const PROVIDER_PRESET_FORMAT = 'freellmapi-provider-preset-v1' as const

export interface ProviderPresetModel {
  model: string
  displayName?: string
  supportsTools?: boolean
  supportsVision?: boolean
  monthlyTokenBudget?: string
}

export interface ProviderPresetV1 {
  format: typeof PROVIDER_PRESET_FORMAT
  name: string
  baseUrl: string
  groupLabel?: string
  modality: 'chat' | 'embedding' | 'media'
  mediaModality?: 'image' | 'audio' | 'transcription'
  keyless?: boolean
  models: ProviderPresetModel[]
  supportsTools?: boolean
  supportsVision?: boolean
  monthlyTokenBudget?: string
  dimensions?: number
  maxInputTokens?: number
}

function stripMarkdownFence(raw: string): string {
  const trimmed = raw.trim()
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return match ? match[1].trim() : trimmed
}

export function buildProviderPresetFromKey(apiKey: ApiKey): ProviderPresetV1 | null {
  const baseUrl = apiKey.baseUrl?.trim()
  if (!baseUrl) return null
  const models: ProviderPresetModel[] = (apiKey.models ?? []).map((m) => ({
    model: m.modelId,
    ...(m.displayName && m.displayName !== m.modelId ? { displayName: m.displayName } : {}),
  }))

  return {
    format: PROVIDER_PRESET_FORMAT,
    name: apiKey.label?.trim() || 'Custom Provider',
    baseUrl,
    ...(apiKey.groupLabel ? { groupLabel: apiKey.groupLabel } : {}),
    modality: 'chat',
    keyless: apiKey.keyless || apiKey.maskedKey === 'no-key',
    models,
  }
}

export function parseProviderPresetJson(rawInput: string):
  | { ok: true; preset: ProviderPresetV1 }
  | { ok: false; errorKey: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripMarkdownFence(rawInput))
  } catch {
    return { ok: false, errorKey: 'keys.presetInvalidJson' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errorKey: 'keys.presetInvalidJson' }
  }
  const obj = parsed as Record<string, unknown>
  if (obj.format !== undefined && obj.format !== PROVIDER_PRESET_FORMAT) {
    return { ok: false, errorKey: 'keys.presetUnsupportedFormat' }
  }

  const rawUrl = typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : ''
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return { ok: false, errorKey: 'keys.presetInvalidUrl' }
    }
  } catch {
    return { ok: false, errorKey: 'keys.presetInvalidUrl' }
  }

  const modalityRaw = obj.modality
  const modality: ProviderPresetV1['modality'] =
    modalityRaw === 'embedding' || modalityRaw === 'media' ? modalityRaw : 'chat'
  const mediaModalityRaw = obj.mediaModality
  const mediaModality =
    mediaModalityRaw === 'image' || mediaModalityRaw === 'audio' || mediaModalityRaw === 'transcription'
      ? mediaModalityRaw
      : undefined

  const models: ProviderPresetModel[] = []
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (typeof item === 'string' && item.trim()) {
        models.push({ model: item.trim() })
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const entry = item as Record<string, unknown>
        const id = typeof entry.model === 'string'
          ? entry.model.trim()
          : (typeof entry.id === 'string' ? entry.id.trim() : '')
        if (!id) continue
        models.push({
          model: id,
          ...(typeof entry.displayName === 'string' && entry.displayName.trim() ? { displayName: entry.displayName.trim() } : {}),
          ...(typeof entry.supportsTools === 'boolean' ? { supportsTools: entry.supportsTools } : {}),
          ...(typeof entry.supportsVision === 'boolean' ? { supportsVision: entry.supportsVision } : {}),
          ...(typeof entry.monthlyTokenBudget === 'string' && entry.monthlyTokenBudget.trim() ? { monthlyTokenBudget: entry.monthlyTokenBudget.trim() } : {}),
        })
      }
    }
  } else if (typeof obj.model === 'string' && obj.model.trim()) {
    models.push({ model: obj.model.trim() })
  }

  return {
    ok: true,
    preset: {
      format: PROVIDER_PRESET_FORMAT,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Custom Provider',
      baseUrl: rawUrl.replace(/\/+$/, ''),
      ...(typeof obj.groupLabel === 'string' && obj.groupLabel.trim() ? { groupLabel: obj.groupLabel.trim() } : {}),
      modality,
      ...(mediaModality ? { mediaModality } : {}),
      keyless: Boolean(obj.keyless),
      models,
      ...(typeof obj.supportsTools === 'boolean' ? { supportsTools: obj.supportsTools } : {}),
      ...(typeof obj.supportsVision === 'boolean' ? { supportsVision: obj.supportsVision } : {}),
      ...(typeof obj.monthlyTokenBudget === 'string' && obj.monthlyTokenBudget.trim() ? { monthlyTokenBudget: obj.monthlyTokenBudget.trim() } : {}),
      ...(typeof obj.dimensions === 'number' && obj.dimensions > 0 ? { dimensions: Math.trunc(obj.dimensions) } : {}),
      ...(typeof obj.maxInputTokens === 'number' && obj.maxInputTokens > 0 ? { maxInputTokens: Math.trunc(obj.maxInputTokens) } : {}),
    },
  }
}
