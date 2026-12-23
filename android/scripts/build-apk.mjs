/**
 * End-to-end Android APK builder:
 *  1. Stages Node 24 + cloudflared jniLibs/cert.pem via prepare-binaries.mjs
 *  2. Bundles server.mjs and client-dist via bundle-server.mjs
 *  3. Invokes Gradle `:app:assembleDebug` (or `--release` for `:app:assembleRelease`)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const release = args.includes('--release');
const skipPrepare = args.includes('--skip-prepare');
const skipBuild = args.includes('--skip-build');
const flavorIdx = args.indexOf('--flavor');
const flavor = (flavorIdx !== -1 && args[flavorIdx + 1]) ? args[flavorIdx + 1].toLowerCase() : 'full';

function runNodeScript(scriptName, extraArgs = []) {
  execFileSync(process.execPath, [path.join(__dirname, scriptName), ...extraArgs], {
    cwd: path.resolve(ANDROID_ROOT, '..'),
    stdio: 'inherit',
  });
}

if (!skipPrepare) {
  const prepArgs = flavor === 'foss' ? ['--flavor', 'foss'] : [];
  runNodeScript('prepare-binaries.mjs', prepArgs);
}
runNodeScript('bundle-server.mjs', skipBuild ? ['--skip-build'] : []);

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const buildSuffix = release ? 'Release' : 'Debug';
const gradleTasks = flavor === 'all'
  ? [`:app:assembleFull${buildSuffix}`, `:app:assembleFoss${buildSuffix}`]
  : [`:app:assemble${cap(flavor)}${buildSuffix}`];

const gradlew = process.platform === 'win32'
  ? path.join(ANDROID_ROOT, 'gradlew.bat')
  : path.join(ANDROID_ROOT, 'gradlew');

for (const task of gradleTasks) {
  console.log(`[android:apk] Running Gradle ${task}...`);
  execFileSync(gradlew, [task, '--no-daemon'], {
    cwd: ANDROID_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

const apkRoot = path.join(ANDROID_ROOT, 'app', 'build', 'outputs', 'apk');
function listApks(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'baselineProfiles') continue;
      listApks(full);
    } else if (entry.name.endsWith('.apk')) {
      const mb = (fs.statSync(full).size / (1024 * 1024)).toFixed(1);
      console.log(`[android:apk] Built ${full} (${mb} MB)`);
    }
  }
}
listApks(apkRoot);
