import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  isAllowedTunnelPath,
  isTunnelRequest,
  setTunnelConfig,
  tunnelAccessGuard,
} from '../../middleware/tunnel-guard.js';
import { isLoopbackRequest } from '../../lib/loopback.js';

function mockReq(opts: {
  path?: string;
  headers?: Record<string, string | string[] | undefined>;
  remoteAddress?: string;
}): Request {
  return {
    path: opts.path ?? '/',
    headers: opts.headers ?? {},
    socket: { remoteAddress: opts.remoteAddress ?? '127.0.0.1' },
  } as unknown as Request;
}

describe('tunnelAccessGuard', () => {
  afterEach(() => {
    setTunnelConfig({ active: false, host: null });
  });

  it('allows direct local dashboard and admin requests unaffected', () => {
    const req = mockReq({ path: '/api/keys', headers: { host: '127.0.0.1:3456' } });
    const next = vi.fn();
    const status = vi.fn();
    tunnelAccessGuard(req, { status } as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it('allows inference, MCP, health probes, and Ollama inference endpoints over Quick Tunnel', () => {
    const allowed = [
      '/livez',
      '/readyz',
      '/v1/models',
      '/v1/chat/completions',
      '/v1/t/flmurl_abc123/v1/chat/completions',
      '/v1beta/models',
      '/mcp',
      '/mcp/sse',
      '/api/tags',
      '/api/chat',
      '/api/generate',
      '/api/embeddings',
    ];
    for (const p of allowed) {
      expect(isAllowedTunnelPath(p)).toBe(true);
      const req = mockReq({ path: p, headers: { host: 'quick-test.trycloudflare.com', 'cf-ray': '1234-BOM' } });
      const next = vi.fn();
      tunnelAccessGuard(req, { status: vi.fn() } as unknown as Response, next);
      expect(next).toHaveBeenCalledTimes(1);
    }
  });

  it('blocks dashboard root and admin API routes arriving via tunnel with 403', () => {
    const blocked = [
      '/',
      '/index.html',
      '/assets/index.js',
      '/api/keys',
      '/api/settings',
      '/api/auth/session',
      '/api/backup/export',
      '/api/usage',
      '/api/health',
      '/v1/../api/keys',
    ];
    for (const p of blocked) {
      const req = mockReq({ path: p, headers: { host: 'quick-test.trycloudflare.com' } });
      const next = vi.fn();
      const json = vi.fn();
      const status = vi.fn().mockReturnValue({ json });
      tunnelAccessGuard(req, { status } as unknown as Response, next);
      expect(next).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({ type: 'tunnel_access_denied' }),
      }));
    }
  });

  it('detects custom named tunnel host only when tunnel is active', () => {
    setTunnelConfig({ active: true, host: 'llm.example.com' });
    const req = mockReq({ path: '/api/keys', headers: { host: 'llm.example.com:443' } });
    expect(isTunnelRequest(req)).toBe(true);

    setTunnelConfig({ active: false, host: null });
    expect(isTunnelRequest(req)).toBe(false);
  });

  it('strips loopback privilege when Cloudflare headers or trycloudflare Host are present', () => {
    expect(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3456' } })).toBe(true);
    expect(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3456', 'cf-ray': 'abc' } })).toBe(false);
    expect(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3456', 'cf-connecting-ip': '203.0.113.5' } })).toBe(false);
    expect(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'abc.trycloudflare.com' } })).toBe(false);
  });
});
