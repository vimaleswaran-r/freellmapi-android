import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  _setForceImageBridgeForTest,
  hasImageCodec,
  probeImageStats,
  transcodeImage,
} from '../../lib/image-codec.js';

describe('image-codec Android Bitmap bridge fallback', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    _setForceImageBridgeForTest(false);
    delete process.env.FREEAPI_ANDROID_IMAGE_URL;
    delete process.env.FREEAPI_ANDROID_IMAGE_TOKEN;
    await Promise.all(servers.map(s => new Promise<void>(r => s.close(() => r()))));
    servers.length = 0;
  });

  it('falls back to FREEAPI_ANDROID_IMAGE_URL when sharp is unavailable', async () => {
    let seenToken = '';
    const srv = http.createServer((req, res) => {
      seenToken = String(req.headers['x-freeapi-bridge-token'] ?? '');
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        if (req.url?.startsWith('/stats')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ isOpaque: false, width: 64, height: 64, hasAlpha: true }));
          return;
        }
        if (req.url?.startsWith('/convert')) {
          res.writeHead(200, {
            'Content-Type': 'image/webp',
            'X-Image-Width': '32',
            'X-Image-Height': '32',
          });
          res.end(Buffer.from('WEBP_MOCK_BYTES'));
          return;
        }
        res.writeHead(404).end();
      });
    });
    servers.push(srv);
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
    const addr = srv.address() as { port: number };

    _setForceImageBridgeForTest(true);
    expect(await hasImageCodec(true)).toBe(false);

    process.env.FREEAPI_ANDROID_IMAGE_URL = `http://127.0.0.1:${addr.port}`;
    process.env.FREEAPI_ANDROID_IMAGE_TOKEN = 'secret-bridge-token';
    expect(await hasImageCodec(true)).toBe(true);

    const stats = await probeImageStats(Buffer.from('RAW_IMG'), { limitInputPixels: 1024 });
    expect(stats).toEqual({ isOpaque: false, width: 64, height: 64, hasAlpha: true });
    expect(seenToken).toBe('secret-bridge-token');

    const converted = await transcodeImage(Buffer.from('RAW_IMG'), {
      format: 'webp',
      quality: 88,
      maxDim: 32,
    });
    expect(converted.mimeType).toBe('image/webp');
    expect(converted.width).toBe(32);
    expect(converted.height).toBe(32);
    expect(converted.buffer.toString()).toBe('WEBP_MOCK_BYTES');
  });
});
