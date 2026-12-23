/**
 * Embedded Node.js 24 entry point for the FreeLLMAPI Android app.
 *
 * Kotlin's ServerForegroundService spawns `libnode.so server.mjs` inside the
 * app sandbox with Android Keystore secrets, internal data/cache directories,
 * Android Image Bitmap bridge URL, and initial DNS resolvers in env vars.
 * Control messages arrive as single-line JSON on stdin and lifecycle events
 * are emitted as `[FREEAPI_EVENT] {...}` lines on stdout.
 */
import dns from 'node:dns';
import http from 'node:http';
import readline from 'node:readline';
import { installLogRedaction } from '../../server/src/lib/log-redaction.js';
import { installProcessSafetyNet } from '../../server/src/lib/process-safety-net.js';
import { loadConfig } from '../../server/src/lib/config.js';
import { NodeScheduler } from '../../server/src/lib/scheduler.js';
import { flushProxyCache } from '../../server/src/lib/proxy.js';
import { initDb, getDb } from '../../server/src/db/index.js';
import { createApp } from '../../server/src/app.js';
import { desktopSessionToken } from '../../server/src/services/auth.js';
import { startHealthChecker, stopHealthChecker } from '../../server/src/services/health.js';
import { startModelProbe, stopModelProbe } from '../../server/src/services/model-probe.js';
import { startCooldownProbe, stopCooldownProbe } from '../../server/src/services/cooldown-probe.js';
import { startCatalogSync, stopCatalogSync } from '../../server/src/services/catalog-sync.js';
import { startCustomModelSync } from '../../server/src/services/custom-model-sync.js';
import { startBuiltinModelDiscovery } from '../../server/src/services/builtin-model-discovery.js';
import { startRetentionSweep } from '../../server/src/services/request-retention.js';
import { startBackupScheduler } from '../../server/src/services/backups.js';
import { startDbBackupPump } from '../../server/src/lib/db-backup.js';
import { setTunnelConfig } from '../../server/src/middleware/tunnel-guard.js';

function emitEvent(payload: Record<string, unknown>): void {
  process.stdout.write(`[FREEAPI_EVENT] ${JSON.stringify(payload)}\n`);
}

function applyDnsServers(raw: string | undefined): void {
  if (!raw) return;
  const ips = raw
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0);
  if (ips.length === 0) return;
  try {
    dns.setServers(ips);
  } catch (err: any) {
    console.warn(`[AndroidHost] Failed to set DNS servers (${ips.join(', ')}): ${err?.message ?? err}`);
  }
}

async function listenWithFallback(
  server: http.Server,
  port: number,
  host: string,
): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && port !== 0) {
        server.removeListener('error', onError);
        server.listen(0, host, () => {
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : 0);
        });
        return;
      }
      reject(err);
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : port);
    });
  });
}

async function main(): Promise<void> {
  process.env.FREEAPI_DESKTOP = '1';
  process.env.FREEAPI_ANDROID = '1';
  process.env.FREELLMAPI_INSTALL_METHOD = 'android';

  applyDnsServers(process.env.FREEAPI_ANDROID_DNS);

  const restoreRedaction = installLogRedaction();
  installProcessSafetyNet();

  const cfg = loadConfig();
  const db = initDb(cfg.dbPath);

  if (process.env.FREEAPI_TUNNEL_ACTIVE === '1') {
    setTunnelConfig({
      active: true,
      host: process.env.FREEAPI_TUNNEL_HOST ?? null,
    });
  }

  const app = createApp(cfg);
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 0;

  const scheduler = new NodeScheduler();
  const stoppers: Array<() => void> = [];

  startHealthChecker(scheduler);
  stoppers.push(stopHealthChecker);
  startModelProbe(scheduler);
  stoppers.push(stopModelProbe);
  startCooldownProbe(scheduler);
  stoppers.push(stopCooldownProbe);
  startCatalogSync(scheduler);
  stoppers.push(stopCatalogSync);

  const stopCustomSync = startCustomModelSync(db, scheduler);
  if (stopCustomSync) stoppers.push(stopCustomSync);

  const stopBuiltinDiscovery = startBuiltinModelDiscovery(db, scheduler);
  if (stopBuiltinDiscovery) stoppers.push(stopBuiltinDiscovery);

  stoppers.push(startRetentionSweep(scheduler));
  stoppers.push(startBackupScheduler(scheduler));

  const stopDbBackup = startDbBackupPump(db, scheduler, cfg.dbPath);
  if (stopDbBackup) stoppers.push(stopDbBackup);

  const boundPort = await listenWithFallback(server, cfg.port, cfg.host);

  let closing = false;
  const shutdown = (code = 0) => {
    if (closing) return;
    closing = true;
    for (const stop of stoppers) {
      try { stop(); } catch { /* ignore shutdown cleanup error */ }
    }
    const timer = setTimeout(() => {
      try { getDb().close?.(); } catch { /* ignore */ }
      restoreRedaction();
      process.exit(code);
    }, 3_000);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
      try { getDb().close?.(); } catch { /* ignore */ }
      restoreRedaction();
      process.exit(code);
    });
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const cmd = JSON.parse(trimmed) as {
        type?: string;
        active?: boolean;
        host?: string | null;
        servers?: string[];
      };
      if (cmd.type === 'tunnel') {
        const active = Boolean(cmd.active);
        setTunnelConfig({ active, host: cmd.host ?? null });
        app.set('trust proxy', active ? 1 : cfg.trustProxy);
      } else if (cmd.type === 'dns' && Array.isArray(cmd.servers)) {
        applyDnsServers(cmd.servers.join(','));
      } else if (cmd.type === 'network-resume') {
        flushProxyCache();
      } else if (cmd.type === 'shutdown') {
        shutdown(0);
      }
    } catch {
      // Ignore malformed stdin IPC lines
    }
  });

  emitEvent({
    type: 'ready',
    port: boundPort,
    host: cfg.host,
    sessionToken: desktopSessionToken(),
  });
}

main().catch((err) => {
  emitEvent({ type: 'fatal', message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
