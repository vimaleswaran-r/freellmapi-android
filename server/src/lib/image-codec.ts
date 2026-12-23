type Sharp = typeof import('sharp').default;

let sharpModule: Sharp | null | undefined;
let forceBridgeForTest = false;

/**
 * Test-only hook to exercise the Android Bitmap HTTP bridge code path on hosts
 * where native `sharp` is installed.
 */
export function _setForceImageBridgeForTest(enabled: boolean): void {
  forceBridgeForTest = enabled;
}

export async function tryLoadSharp(cpuSupported = true): Promise<Sharp | null> {
  if (forceBridgeForTest || !cpuSupported) return null;
  if (sharpModule !== undefined) return sharpModule;
  try {
    sharpModule = (await import('sharp')).default;
  } catch (err: any) {
    sharpModule = null;
    console.warn(
      `[ImageCodec] sharp is unavailable; falling back to native bridge if configured: ${err?.message ?? err}`,
    );
  }
  return sharpModule;
}

export function androidImageBridgeConfig(): { baseUrl: string; token: string } | null {
  const baseUrl = process.env.FREEAPI_ANDROID_IMAGE_URL?.trim();
  if (!baseUrl) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    token: process.env.FREEAPI_ANDROID_IMAGE_TOKEN ?? '',
  };
}

export async function hasImageCodec(cpuSupported = true): Promise<boolean> {
  return (await tryLoadSharp(cpuSupported)) !== null || androidImageBridgeConfig() !== null;
}

async function callAndroidBridge(
  endpoint: 'stats' | 'convert',
  bytes: Buffer,
  params: Record<string, string | number | boolean | undefined>,
): Promise<Response> {
  const bridge = androidImageBridgeConfig();
  if (!bridge) {
    throw Object.assign(new Error('Image decoder is unavailable'), { status: 502 });
  }
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) qs.set(k, String(v));
  }
  const query = qs.toString();
  const url = `${bridge.baseUrl}/${endpoint}${query ? `?${query}` : ''}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-FreeAPI-Bridge-Token': bridge.token,
    },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw Object.assign(
      new Error(msg || `Android image bridge failed (${res.status})`),
      { status: res.status >= 400 && res.status < 500 ? res.status : 502 },
    );
  }
  return res;
}

export async function probeImageStats(
  bytes: Buffer,
  opts: {
    limitInputPixels?: number;
    failOn?: 'none' | 'truncated' | 'error' | 'warning';
    cpuSupported?: boolean;
  } = {},
): Promise<{ isOpaque: boolean; width?: number; height?: number; hasAlpha?: boolean }> {
  const limitInputPixels = opts.limitInputPixels ?? 16 * 1024 * 1024;
  const sharp = await tryLoadSharp(opts.cpuSupported ?? true);
  if (sharp) {
    const stats = await sharp(bytes, {
      limitInputPixels,
      failOn: opts.failOn ?? 'warning',
    }).stats();
    return { isOpaque: stats.isOpaque };
  }
  const res = await callAndroidBridge('stats', bytes, { limitInputPixels });
  const data = await res.json() as {
    isOpaque?: boolean;
    width?: number;
    height?: number;
    hasAlpha?: boolean;
  };
  return {
    isOpaque: Boolean(data.isOpaque),
    width: data.width,
    height: data.height,
    hasAlpha: data.hasAlpha,
  };
}

export async function transcodeImage(
  bytes: Buffer,
  opts: {
    format: 'png' | 'webp' | 'jpeg';
    quality?: number;
    lossless?: boolean;
    maxDim?: number;
    limitInputPixels?: number;
    failOn?: 'none' | 'truncated' | 'error' | 'warning';
    cpuSupported?: boolean;
  },
): Promise<{ buffer: Buffer; mimeType: string; width?: number; height?: number }> {
  const limitInputPixels = opts.limitInputPixels ?? 16 * 1024 * 1024;
  const sharp = await tryLoadSharp(opts.cpuSupported ?? true);
  if (sharp) {
    let pipeline = sharp(bytes, {
      limitInputPixels,
      ...(opts.failOn ? { failOn: opts.failOn } : {}),
    });
    if (opts.maxDim) {
      pipeline = pipeline.rotate().resize({
        width: opts.maxDim,
        height: opts.maxDim,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    if (opts.format === 'png') pipeline = pipeline.png();
    else if (opts.format === 'webp') {
      pipeline = pipeline.webp({
        lossless: opts.lossless ?? false,
        ...(opts.quality !== undefined ? { quality: opts.quality } : {}),
      });
    } else {
      pipeline = pipeline.jpeg({ quality: opts.quality ?? 90 });
    }

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return {
      buffer: data,
      mimeType: `image/${opts.format === 'jpeg' ? 'jpeg' : opts.format}`,
      width: info.width,
      height: info.height,
    };
  }

  const res = await callAndroidBridge('convert', bytes, {
    format: opts.format,
    quality: opts.quality,
    lossless: opts.lossless,
    maxDim: opts.maxDim,
    limitInputPixels,
  });
  const outBuf = Buffer.from(await res.arrayBuffer());
  const mimeType = res.headers.get('content-type') || `image/${opts.format}`;
  const width = Number(res.headers.get('x-image-width')) || undefined;
  const height = Number(res.headers.get('x-image-height')) || undefined;
  return { buffer: outBuf, mimeType, width, height };
}
