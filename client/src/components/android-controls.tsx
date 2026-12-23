import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Check,
  Copy,
  Globe,
  KeyRound,
  Link2,
  Power,
  QrCode,
  Share2,
  ShieldCheck,
  Wifi,
} from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { copyText } from '@/lib/clipboard'
import { toast } from '@/lib/toast'
import { useI18n } from '@/i18n'
import { useAndroidBridge } from '@/lib/android-bridge'

interface ProfileCreateResult {
  id: number
  name: string
  key: string
}

interface UrlTokenCreateResult {
  id: number
  label: string
  token: string
}

export function AndroidNavbarControls({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n()
  const { isAndroid, status, bridge } = useAndroidBridge()
  const [tunnelDialogOpen, setTunnelDialogOpen] = useState(false)

  if (!isAndroid || !bridge) return null

  const tunnelLive = status.tunnelState === 'running' && Boolean(status.tunnelUrl)
  const tunnelBusy = status.tunnelState === 'starting'

  return (
    <>
      <div className="flex items-center gap-1.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <Button
          type="button"
          variant={tunnelLive ? 'default' : 'outline'}
          size="xs"
          onClick={() => setTunnelDialogOpen(true)}
          aria-label={t('android.tunnelTitle')}
          title={status.tunnelUrl ?? t('android.tunnelTitle')}
          className="gap-1.5 h-7 px-2 text-xs"
          data-testid="android-tunnel-trigger"
        >
          <span
            className={`size-1.5 rounded-full ${
              tunnelLive
                ? 'bg-emerald-400 animate-pulse'
                : tunnelBusy
                  ? 'bg-amber-400 animate-pulse'
                  : 'bg-muted-foreground/50'
            }`}
          />
          <Globe className="size-3.5" />
          {!compact && (
            <span>
              {tunnelLive
                ? t('android.tunnelLive')
                : tunnelBusy
                  ? t('android.tunnelStarting')
                  : t('android.tunnelShort')}
            </span>
          )}
        </Button>

        <div
          className="inline-flex items-center gap-1.5 rounded-md border bg-card/80 px-2 h-7"
          title={t('android.powerToggleHint')}
        >
          <Power className={`size-3 ${status.serverEnabled ? 'text-emerald-500' : 'text-muted-foreground'}`} />
          {!compact && <span className="text-[11px] font-medium">{t('android.gatewayLabel')}</span>}
          <Switch
            size="sm"
            checked={status.serverEnabled}
            onCheckedChange={(next) => bridge.setServerEnabled(next)}
            aria-label={t('android.powerToggle')}
            data-testid="android-power-switch"
          />
        </div>
      </div>

      <AndroidTunnelDialog open={tunnelDialogOpen} onOpenChange={setTunnelDialogOpen} />
    </>
  )
}

export function AndroidTunnelDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useI18n()
  const { status, bridge } = useAndroidBridge()
  const queryClient = useQueryClient()

  const [mintedMobileKey, setMintedMobileKey] = useState<string | null>(null)
  const [mintedUrlToken, setMintedUrlToken] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [qrVisible, setQrVisible] = useState(false)
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)
  const [namedToken, setNamedToken] = useState('')
  const [namedHost, setNamedHost] = useState(status.namedTunnelHostname ?? '')
  const [useNamed, setUseNamed] = useState(status.useNamedTunnel)

  useEffect(() => {
    setUseNamed(status.useNamedTunnel)
  }, [status.useNamedTunnel])

  useEffect(() => {
    if (open) {
      setNamedHost(status.namedTunnelHostname ?? '')
    }
  }, [open, status.namedTunnelHostname])

  const createMobileKey = useMutation({
    mutationFn: () =>
      apiFetch<ProfileCreateResult>('/api/client-profiles', {
        method: 'POST',
        body: JSON.stringify({ name: `Mobile ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }),
      }),
    onSuccess: (data) => {
      setMintedMobileKey(data.key)
      queryClient.invalidateQueries({ queryKey: ['client-profiles'] })
      toast.success(t('android.mobileKeyCreated'))
    },
  })

  const createUrlToken = useMutation({
    mutationFn: () =>
      apiFetch<UrlTokenCreateResult>('/api/settings/url-tokens', {
        method: 'POST',
        body: JSON.stringify({ label: `Mobile ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }),
      }),
    onSuccess: (data) => {
      setMintedUrlToken(data.token)
      queryClient.invalidateQueries({ queryKey: ['url-tokens'] })
      toast.success(t('android.urlTokenCreated'))
    },
  })

  if (!bridge) return null

  const baseEndpoint = status.tunnelUrl
    ? `${status.tunnelUrl.replace(/\/+$/, '')}/v1`
    : (status.lanMode && status.lanIp ? `http://${status.lanIp}:${status.port}/v1` : `http://127.0.0.1:${status.port}/v1`)

  const tokenEndpoint = status.tunnelUrl && mintedUrlToken
    ? `${status.tunnelUrl.replace(/\/+$/, '')}/v1/t/${mintedUrlToken}/v1`
    : null

  const qrTarget = tokenEndpoint ?? status.tunnelUrl ?? baseEndpoint

  const copyWithFeedback = async (id: string, text: string) => {
    await copyText(text)
    setCopiedId(id)
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800)
  }

  const toggleQr = () => {
    if (!qrVisible && qrTarget) {
      const dataUrl = bridge.generateQrDataUrl(qrTarget)
      setQrDataUrl(dataUrl || null)
    }
    setQrVisible((v) => !v)
  }

  const handleShare = () => {
    const lines = [
      `FreeLLMAPI Endpoint: ${tokenEndpoint ?? baseEndpoint}`,
      ...(mintedMobileKey && !tokenEndpoint ? [`API Key: ${mintedMobileKey}`] : []),
    ]
    bridge.shareText(t('android.shareTitle'), lines.join('\n'))
  }

  const tunnelEnabled = status.tunnelState === 'starting' || status.tunnelState === 'running'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogTitle className="flex items-center gap-2">
          <Globe className="size-4" />
          {t('android.tunnelTitle')}
        </DialogTitle>
        <DialogDescription>{t('android.tunnelDescription')}</DialogDescription>

        <div className="mt-4 space-y-4 text-sm">
          {status.tunnelSupported ? (
            <>
              {/* Quick Tunnel On/Off Card */}
              <div className="rounded-xl border bg-muted/30 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-medium flex items-center gap-2">
                      <span>{t('android.quickTunnelSwitchLabel')}</span>
                      <Badge variant={status.tunnelState === 'running' ? 'default' : 'secondary'} className="text-[10px]">
                        {status.tunnelState === 'running'
                          ? t('android.tunnelLive')
                          : status.tunnelState === 'starting'
                            ? t('android.tunnelStarting')
                            : status.tunnelState === 'error'
                              ? t('android.tunnelErrorBadge')
                              : t('android.tunnelOff')}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">{t('android.quickTunnelTemporaryHint')}</p>
                  </div>
                  <Switch
                    checked={tunnelEnabled}
                    onCheckedChange={(checked) => bridge.setTunnelEnabled(checked)}
                    aria-label={t('android.quickTunnelSwitchLabel')}
                    data-testid="android-quick-tunnel-switch"
                  />
                </div>

                {status.tunnelError && (
                  <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                    {status.tunnelError}
                  </p>
                )}

                {status.tunnelUrl && (
                  <div className="space-y-2 rounded-lg border bg-background p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <code className="text-xs font-mono break-all select-all">{status.tunnelUrl}</code>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => copyWithFeedback('url', baseEndpoint)}
                      >
                        {copiedId === 'url' ? <Check className="size-3 me-1 text-emerald-500" /> : <Copy className="size-3 me-1" />}
                        {t('android.copyApiBase')}
                      </Button>
                      <Button type="button" size="xs" variant="outline" onClick={handleShare}>
                        <Share2 className="size-3 me-1" />
                        {t('android.shareAction')}
                      </Button>
                      <Button type="button" size="xs" variant="outline" onClick={toggleQr}>
                        <QrCode className="size-3 me-1" />
                        {t('android.qrAction')}
                      </Button>
                    </div>
                    {qrVisible && qrDataUrl && (
                      <div className="flex flex-col items-center gap-1.5 pt-2">
                        <img
                          src={qrDataUrl}
                          alt={qrTarget}
                          className="size-44 rounded-lg border bg-white p-1.5"
                        />
                        <span className="text-[11px] text-muted-foreground">{t('android.qrCaption')}</span>
                      </div>
                    )}
                  </div>
                )}

                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {t('android.quickTunnelSseNote')}
                </p>
              </div>
            </>
          ) : (
            <p className="rounded-xl border bg-muted/30 p-3.5 text-xs text-muted-foreground">
              {t('android.fossTunnelHint')}
            </p>
          )}

          {/* Per-mobile revocable credentials */}
          <div className="rounded-xl border p-3.5 space-y-2.5">
            <div className="font-medium text-xs uppercase tracking-wide text-muted-foreground">
              {t('android.mobileAccessSection')}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={createMobileKey.isPending}
                onClick={() => createMobileKey.mutate()}
              >
                <KeyRound className="size-3 me-1" />
                {t('android.createMobileKey')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={createUrlToken.isPending}
                onClick={() => createUrlToken.mutate()}
              >
                <Link2 className="size-3 me-1" />
                {t('android.createShortUrlToken')}
              </Button>
            </div>

            {mintedMobileKey && (
              <div className="rounded-lg border bg-muted/40 p-2 flex items-center justify-between gap-2">
                <code className="text-xs font-mono truncate">{mintedMobileKey}</code>
                <Button type="button" size="xs" variant="ghost" onClick={() => copyWithFeedback('key', mintedMobileKey)}>
                  {copiedId === 'key' ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
                </Button>
              </div>
            )}

            {tokenEndpoint && (
              <div className="rounded-lg border bg-muted/40 p-2 flex items-center justify-between gap-2">
                <code className="text-xs font-mono break-all">{tokenEndpoint}</code>
                <Button type="button" size="xs" variant="ghost" onClick={() => copyWithFeedback('tok', tokenEndpoint)}>
                  {copiedId === 'tok' ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
                </Button>
              </div>
            )}
          </div>

          {/* Local Wi-Fi LAN toggle */}
          <div className="flex items-center justify-between rounded-xl border p-3.5 gap-3">
            <div className="space-y-0.5">
              <div className="font-medium flex items-center gap-1.5">
                <Wifi className="size-3.5" />
                <span>{t('android.lanShareLabel')}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {status.lanMode && status.lanIp
                  ? `http://${status.lanIp}:${status.port}/v1`
                  : t('android.lanShareHint')}
              </p>
            </div>
            <Switch
              checked={status.lanMode}
              onCheckedChange={(checked) => bridge.setLanEnabled(checked)}
              aria-label={t('android.lanShareLabel')}
            />
          </div>

          {/* Optional Named Tunnel + Battery exemption */}
          <details className="rounded-xl border p-3 text-xs space-y-2">
            <summary className="cursor-pointer font-medium select-none">
              {t('android.advancedSection')}
            </summary>
            <div className="pt-2 space-y-2.5">
              {status.tunnelSupported && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs">{t('android.namedTokenLabel')}</Label>
                    <Input
                      type="password"
                      value={namedToken}
                      onChange={(e) => setNamedToken(e.target.value)}
                      placeholder="eyJhIjoi..."
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">{t('android.namedHostLabel')}</Label>
                    <Input
                      value={namedHost}
                      onChange={(e) => setNamedHost(e.target.value)}
                      placeholder="llm.yourdomain.com"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <label className="flex items-center gap-2 text-xs">
                      <Switch checked={useNamed} onCheckedChange={setUseNamed} size="sm" />
                      <span>{t('android.useNamedTunnelLabel')}</span>
                    </label>
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => {
                        bridge.setNamedTunnelConfig(namedToken.trim(), namedHost.trim(), useNamed)
                        toast.success(t('android.namedTunnelSaved'))
                      }}
                    >
                      {t('common.save')}
                    </Button>
                  </div>
                </>
              )}
              {!status.batteryOptimizationIgnored && (
                <div className="pt-2 border-t flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t('android.batteryHint')}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => bridge.requestBatteryOptimizationExemption()}
                  >
                    {t('android.batteryAction')}
                  </Button>
                </div>
              )}
            </div>
          </details>

          <div className="flex items-start gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
            <ShieldCheck className="size-4 shrink-0 mt-0.5" />
            <span>{t('android.tunnelSecurityNote')}</span>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  )
}
