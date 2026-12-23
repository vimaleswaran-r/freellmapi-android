import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';

export interface TunnelConfigState {
  active: boolean;
  host: string | null;
}

const tunnelState: TunnelConfigState = {
  active: process.env.FREEAPI_TUNNEL_ACTIVE === '1',
  host: normalizeHost(process.env.FREEAPI_TUNNEL_HOST) ?? null,
};

function normalizeHost(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    if (trimmed.includes('://')) trimmed = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end === -1 ? null : trimmed.slice(0, end + 1);
  }
  const colon = trimmed.indexOf(':');
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
}

export function setTunnelConfig(next: { active: boolean; host?: string | null }): void {
  tunnelState.active = next.active;
  tunnelState.host = next.active ? (normalizeHost(next.host ?? null)) : null;
}

export function getTunnelConfig(): TunnelConfigState {
  return { active: tunnelState.active, host: tunnelState.host };
}

export function extractRequestHostname(hostHeader: string | string[] | undefined): string | null {
  const value = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  return normalizeHost(value);
}

export function isTunnelHostname(host: string | null): boolean {
  if (!host) return false;
  if (host === 'trycloudflare.com' || host.endsWith('.trycloudflare.com')) return true;
  if (tunnelState.active && tunnelState.host && host === tunnelState.host) return true;
  return false;
}

export function hasCloudflareProxyHeaders(headers: Record<string, string | string[] | undefined>): boolean {
  return (
    headers['cf-ray'] !== undefined ||
    headers['cf-connecting-ip'] !== undefined ||
    headers['cf-visitor'] !== undefined ||
    headers['cdn-loop'] !== undefined
  );
}

export function isTunnelRequest(req: Pick<Request, 'headers'>): boolean {
  if (hasCloudflareProxyHeaders(req.headers)) return true;
  const host = extractRequestHostname(req.headers.host);
  return isTunnelHostname(host);
}

const OLLAMA_PUBLIC_PATHS = new Set([
  '/api/tags',
  '/api/chat',
  '/api/generate',
  '/api/show',
  '/api/version',
  '/api/embed',
  '/api/embeddings',
  '/api/ps',
]);

export function isAllowedTunnelPath(rawPath: string): boolean {
  const cleaned = path.posix.normalize(rawPath || '/').replace(/\/+$/, '') || '/';
  const lower = cleaned.toLowerCase();
  if (lower === '/livez' || lower === '/readyz' || lower === '/healthz') return true;
  if (lower === '/v1' || lower.startsWith('/v1/')) return true;
  if (lower === '/v1beta' || lower.startsWith('/v1beta/')) return true;
  if (lower === '/mcp' || lower.startsWith('/mcp/')) return true;
  if (OLLAMA_PUBLIC_PATHS.has(lower)) return true;
  return false;
}

/**
 * Blocks the operator dashboard SPA and all admin/management `/api/*` routes
 * whenever traffic arrives through a public Cloudflare Tunnel, while allowing
 * inference APIs, MCP, Ollama emulation routes, and health probes.
 */
export function tunnelAccessGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isTunnelRequest(req)) {
    next();
    return;
  }
  if (isAllowedTunnelPath(req.path)) {
    next();
    return;
  }
  res.status(403).json({
    error: {
      message:
        'Dashboard and management endpoints are blocked over public tunnels. ' +
        'Use API endpoints (/v1, /v1beta, /mcp) with an API key.',
      type: 'tunnel_access_denied',
    },
  });
}
