/**
 * Builds the FreeLLMAPI workspace and bundles the Node server (`server.mjs`)
 * plus compiled React dashboard (`client-dist/`) into `android/app/src/main/assets/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(ANDROID_ROOT, '..');
const ASSETS_DIR = path.join(ANDROID_ROOT, 'app', 'src', 'main', 'assets');
const CLIENT_DIST_SRC = path.join(REPO_ROOT, 'client', 'dist');
const CLIENT_DIST_DEST = path.join(ASSETS_DIR, 'client-dist');
const SERVER_ENTRY = path.join(ANDROID_ROOT, 'src', 'server-host.ts');
const SERVER_OUT = path.join(ASSETS_DIR, 'server.mjs');

const skipBuild = process.argv.includes('--skip-build');

function runNpmBuild() {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  console.log('[android:bundle] Building shared, server, and client workspaces...');
  execFileSync(npmCmd, ['run', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

async function bundleServer() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  console.log('[android:bundle] Bundling server-host -> android/app/src/main/assets/server.mjs...');
  await esbuild.build({
    entryPoints: [SERVER_ENTRY],
    outfile: SERVER_OUT,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    sourcemap: false,
    minify: false,
    external: ['better-sqlite3', 'sharp'],
    banner: {
      js: [
        "import { createRequire as __flmCreateRequire } from 'node:module';",
        'const require = __flmCreateRequire(import.meta.url);',
      ].join('\n'),
    },
  });
  const mb = (fs.statSync(SERVER_OUT).size / (1024 * 1024)).toFixed(2);
  console.log(`[android:bundle] Wrote server.mjs (${mb} MB)`);
}

function copyClientDist() {
  if (!fs.existsSync(path.join(CLIENT_DIST_SRC, 'index.html'))) {
    throw new Error(`Missing built client at ${CLIENT_DIST_SRC}. Run npm run build first.`);
  }
  fs.rmSync(CLIENT_DIST_DEST, { recursive: true, force: true });
  fs.cpSync(CLIENT_DIST_SRC, CLIENT_DIST_DEST, { recursive: true });
  console.log('[android:bundle] Copied client/dist -> android/app/src/main/assets/client-dist');
}

async function main() {
  if (!skipBuild) {
    runNpmBuild();
  }
  await bundleServer();
  copyClientDist();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
