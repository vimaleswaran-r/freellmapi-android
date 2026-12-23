/**
 * Stages Android native executables and shared libraries for FreeLLMAPI:
 *  1. Fetches Termux Node 24 LTS + ca-certificates + minimal shared library
 *     dependencies for arm64-v8a and x86_64, rewrites versioned ELF SONAME /
 *     DT_NEEDED / VERNEED strings in-place to unversioned `lib*.so` names so
 *     Android PackageManager extracts them into `nativeLibraryDir`, keeps only
 *     the reachable DT_NEEDED closure from `libnode.so`, and writes `cert.pem`.
 *  2. Stages Android-DNS-patched `libcloudflared.so` binaries (from a prebuilt
 *     cache dir or cross-compiled from source using Go).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(__dirname, '..');
const JNI_LIBS_DIR = path.join(ANDROID_ROOT, 'app', 'src', 'main', 'jniLibs');
const FULL_JNI_LIBS_DIR = path.join(ANDROID_ROOT, 'app', 'src', 'full', 'jniLibs');
const ASSETS_DIR = path.join(ANDROID_ROOT, 'app', 'src', 'main', 'assets');
const CACHE_DIR = path.join(ANDROID_ROOT, '.cache');
const PATCH_FILE = path.join(ANDROID_ROOT, 'patches', 'cloudflared-android-dns.go');

const TERMUX_REPO = 'https://packages.termux.dev/apt/termux-main';
const CLOUDFLARED_VERSION = '2026.12.2';

const ABI_CONFIGS = [
  { androidAbi: 'arm64-v8a', termuxArch: 'aarch64', goArch: 'arm64' },
  { androidAbi: 'x86_64', termuxArch: 'x86_64', goArch: 'amd64' },
];

const ANDROID_SYSTEM_LIBS = new Set(['libc.so', 'libm.so', 'libdl.so', 'liblog.so']);

// In-place ELF string rewrites. Every replacement MUST be <= original byte
// length and valid for Android jniLibs packaging (`lib*.so`).
const ELF_NAME_REMAP = {
  'libcrypto.so.4': 'libcrypto_4.so',
  'libcrypto.so.3': 'libcrypto_3.so',
  'libssl.so.4': 'libssl_4.so',
  'libssl.so.3': 'libssl_3.so',
  'libz.so.1': 'libz_1.so',
  'libsqlite3.so.0': 'libsqlite3.so',
  'libicudata.so.79': 'libicudata79.so',
  'libicuuc.so.79': 'libicuuc79.so',
  'libicui18n.so.79': 'libicui18n79.so',
  'libicudata.so.78': 'libicudata78.so',
  'libicuuc.so.78': 'libicuuc78.so',
  'libicui18n.so.78': 'libicui18n78.so',
  'libicudata.so.80': 'libicudata80.so',
  'libicuuc.so.80': 'libicuuc80.so',
  'libicui18n.so.80': 'libicui18n80.so',
};

function targetOutputName(extractedBase) {
  if (extractedBase === 'node') return 'libnode.so';
  if (extractedBase === 'libc++_shared.so' || extractedBase === 'libcares.so') return extractedBase;
  if (/^libcrypto\.so\.(\d+)$/.test(extractedBase)) {
    return `libcrypto_${extractedBase.split('.').pop()}.so`;
  }
  if (/^libssl\.so\.(\d+)$/.test(extractedBase)) {
    return `libssl_${extractedBase.split('.').pop()}.so`;
  }
  if (/^libz\.so\./.test(extractedBase)) return 'libz_1.so';
  if (/^libsqlite3\.so/.test(extractedBase)) return 'libsqlite3.so';
  if (/^lib(icudata|icuuc|icui18n)\.so\.(\d+)/.test(extractedBase)) {
    const [, stem, major] = extractedBase.match(/^lib(icudata|icuuc|icui18n)\.so\.(\d+)/);
    return `lib${stem}${major}.so`;
  }
  return null;
}

function parseArgs(argv) {
  const opts = {
    abis: new Set(['arm64-v8a', 'x86_64']),
    cloudflaredDir: process.env.FREEAPI_CLOUDFLARED_BIN_DIR || '',
    flavor: (process.env.FREEAPI_ANDROID_FLAVOR || 'full').toLowerCase(),
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--abi' && argv[i + 1]) {
      opts.abis = new Set(argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    } else if (arg === '--cloudflared-dir' && argv[i + 1]) {
      opts.cloudflaredDir = argv[++i];
    } else if (arg === '--flavor' && argv[i + 1]) {
      opts.flavor = argv[++i].toLowerCase();
    } else if (arg === '--foss') {
      opts.flavor = 'foss';
    } else if (arg === '--force') {
      opts.force = true;
    }
  }
  return opts;
}

function unpackArDataTar(debPath, outTarPrefix) {
  const buf = fs.readFileSync(debPath);
  if (buf.subarray(0, 8).toString('ascii') !== '!<arch>\n') {
    throw new Error(`Not a Debian ar archive: ${debPath}`);
  }
  let off = 8;
  while (off + 60 <= buf.length) {
    const hdr = buf.subarray(off, off + 60);
    const name = hdr.subarray(0, 16).toString('ascii').trim().replace(/\/$/, '');
    const size = parseInt(hdr.subarray(48, 58).toString('ascii').trim(), 10);
    off += 60;
    const data = buf.subarray(off, off + size);
    if (name.startsWith('data.tar')) {
      const tarPath = `${outTarPrefix}.${name}`;
      fs.writeFileSync(tarPath, data);
      return tarPath;
    }
    off += size + (size % 2);
  }
  throw new Error(`No data.tar.* entry inside ${debPath}`);
}

function extractTarEntries(debPath) {
  const tarPath = unpackArDataTar(debPath, debPath);
  const results = [];
  try {
    const listing = execFileSync('tar', ['-tvf', tarPath], {
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    });
    for (const line of listing.split(/\r?\n/)) {
      if (!line.trim() || !line.startsWith('-')) continue;
      const parts = line.trim().split(/\s+/);
      const member = parts[parts.length - 1];
      const base = path.basename(member);
      const isNode = member.endsWith('/usr/bin/node');
      const isSo = member.includes('/usr/lib/') && (base.endsWith('.so') || base.includes('.so.'));
      const isCert = member.endsWith('/usr/etc/tls/cert.pem');
      if (!isNode && !isSo && !isCert) continue;
      const bytes = execFileSync('tar', ['-xOf', tarPath, member], {
        maxBuffer: 120 * 1024 * 1024,
      });
      results.push({ member, base, bytes, isCert });
    }
  } finally {
    if (fs.existsSync(tarPath)) fs.unlinkSync(tarPath);
  }
  return results;
}

/**
 * Rewrites DT_SONAME, DT_NEEDED, and VERNEED file strings inside a 64-bit ELF
 * binary in-place without shifting section offsets or breaking shared symbols.
 */
function patchElfInPlace(buf, fileLabel) {
  if (buf.subarray(0, 4).toString('hex') !== '7f454c46' || buf[4] !== 2) {
    throw new Error(`${fileLabel} is not a 64-bit ELF binary`);
  }
  const eShoff = Number(buf.readBigUInt64LE(40));
  const eShentsize = buf.readUInt16LE(58);
  const eShnum = buf.readUInt16LE(60);
  const eShstrndx = buf.readUInt16LE(62);

  const readSh = (idx) => {
    const o = eShoff + idx * eShentsize;
    return {
      shName: buf.readUInt32LE(o),
      shType: buf.readUInt32LE(o + 4),
      shOffset: Number(buf.readBigUInt64LE(o + 24)),
      shSize: Number(buf.readBigUInt64LE(o + 32)),
      shLink: buf.readUInt32LE(o + 40),
      shInfo: buf.readUInt32LE(o + 44),
      shEntsize: Number(buf.readBigUInt64LE(o + 56)),
    };
  };
  const readStr = (sec, off) => {
    const start = sec.shOffset + off;
    let end = start;
    while (end < buf.length && buf[end] !== 0) end++;
    return { start, end, value: buf.subarray(start, end).toString('utf8') };
  };

  const shstr = readSh(eShstrndx);
  const sections = [];
  for (let i = 0; i < eShnum; i++) {
    const sh = readSh(i);
    sh.name = readStr(shstr, sh.shName).value;
    sections.push(sh);
  }

  const dynamic = sections.find(s => s.shType === 6);
  const dynstr = dynamic ? sections[dynamic.shLink] : sections.find(s => s.name === '.dynstr');
  const verneed = sections.find(s => s.shType === 0x6ffffffe);
  const dynsym = sections.find(s => s.shType === 11);
  if (!dynamic || !dynstr) {
    throw new Error(`${fileLabel} missing PT_DYNAMIC/.dynstr`);
  }

  const offsetsToRewrite = new Map();
  const neededAfter = [];

  for (let o = dynamic.shOffset; o < dynamic.shOffset + dynamic.shSize; o += 16) {
    const tag = Number(buf.readBigInt64LE(o));
    const val = Number(buf.readBigUInt64LE(o + 8));
    if (tag === 0) break;
    if (tag === 1 || tag === 14) {
      const s = readStr(dynstr, val);
      const mapped = ELF_NAME_REMAP[s.value];
      if (mapped) offsetsToRewrite.set(val, mapped);
      if (tag === 1) neededAfter.push(mapped || s.value);
    }
  }

  if (verneed) {
    let o = verneed.shOffset;
    for (let i = 0; i < verneed.shInfo; i++) {
      const vnFile = buf.readUInt32LE(o + 4);
      const vnNext = buf.readUInt32LE(o + 12);
      const s = readStr(dynstr, vnFile);
      const mapped = ELF_NAME_REMAP[s.value];
      if (mapped) offsetsToRewrite.set(vnFile, mapped);
      if (vnNext === 0) break;
      o += vnNext;
    }
  }

  if (dynsym) {
    for (let o = dynsym.shOffset; o < dynsym.shOffset + dynsym.shSize; o += dynsym.shEntsize) {
      const stName = buf.readUInt32LE(o);
      if (offsetsToRewrite.has(stName)) {
        throw new Error(`${fileLabel}: symbol table shares .dynstr offset ${stName}`);
      }
    }
  }

  for (const [strOff, replacement] of offsetsToRewrite.entries()) {
    const orig = readStr(dynstr, strOff);
    const origLen = orig.end - orig.start;
    const repBytes = Buffer.from(replacement, 'utf8');
    if (repBytes.length > origLen) {
      throw new Error(`${fileLabel}: replacement "${replacement}" (${repBytes.length}) > "${orig.value}" (${origLen})`);
    }
    buf.fill(0, orig.start, orig.end);
    repBytes.copy(buf, orig.start);
  }

  return neededAfter;
}

async function fetchPackageMap(termuxArch) {
  const url = `${TERMUX_REPO}/dists/stable/main/binary-${termuxArch}/Packages.gz`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed Packages.gz (${termuxArch}): ${res.status}`);
  const text = zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
  const map = new Map();
  for (const block of text.split('\n\n')) {
    const m = block.match(/^Package: (.+)$/m);
    if (m && !map.has(m[1].trim())) map.set(m[1].trim(), block);
  }
  return map;
}

function resolvePackageClosure(pkgMap, roots) {
  const visited = new Set();
  const queue = [...roots];
  const ordered = [];
  while (queue.length > 0) {
    const name = queue.shift();
    if (!name || visited.has(name)) continue;
    visited.add(name);
    const block = pkgMap.get(name);
    if (!block) continue;
    ordered.push(name);
    const depsLine = block.match(/^Depends: (.+)$/m)?.[1];
    if (!depsLine) continue;
    for (const altGroup of depsLine.split(',')) {
      const firstAlt = altGroup.split('|')[0].trim().replace(/\s*\([^)]*\)/g, '');
      if (firstAlt && !visited.has(firstAlt) && pkgMap.has(firstAlt)) {
        queue.push(firstAlt);
      }
    }
  }
  return ordered;
}

async function stageTermuxNodeForAbi({ androidAbi, termuxArch }, force) {
  const abiDir = path.join(JNI_LIBS_DIR, androidAbi);
  fs.mkdirSync(abiDir, { recursive: true });
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const marker = path.join(abiDir, 'libnode.so');
  const certOut = path.join(ASSETS_DIR, 'cert.pem');
  if (!force && fs.existsSync(marker) && fs.existsSync(certOut)) {
    console.log(`[${androidAbi}] libnode.so + cert.pem already staged; skipping.`);
    return;
  }

  const workDir = path.join(CACHE_DIR, `termux-${termuxArch}`);
  fs.mkdirSync(workDir, { recursive: true });

  console.log(`[${androidAbi}] Fetching Termux Packages.gz (${termuxArch})...`);
  const pkgMap = await fetchPackageMap(termuxArch);
  const packages = resolvePackageClosure(pkgMap, ['nodejs-lts', 'ca-certificates']);

  const candidateBins = new Map();
  for (const pkgName of packages) {
    const block = pkgMap.get(pkgName);
    const rel = block?.match(/^Filename: (.+)$/m)?.[1]?.trim();
    if (!rel) continue;
    const debPath = path.join(workDir, path.basename(rel));
    if (!fs.existsSync(debPath)) {
      console.log(`[${androidAbi}] Downloading ${rel}...`);
      const res = await fetch(`${TERMUX_REPO}/${rel}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${rel}`);
      fs.writeFileSync(debPath, Buffer.from(await res.arrayBuffer()));
    }
    const entries = extractTarEntries(debPath);
    for (const entry of entries) {
      if (entry.isCert) {
        fs.writeFileSync(certOut, entry.bytes);
        continue;
      }
      const outName = targetOutputName(entry.base);
      if (!outName) continue;
      const copy = Buffer.from(entry.bytes);
      const needed = patchElfInPlace(copy, `${androidAbi}/${outName}`);
      candidateBins.set(outName, { bytes: copy, needed });
    }
  }

  // Keep only libnode.so + transitive DT_NEEDED closure so APK stays lean.
  const keep = new Set();
  const stack = ['libnode.so'];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (keep.has(cur)) continue;
    const item = candidateBins.get(cur);
    if (!item) {
      throw new Error(`[${androidAbi}] Missing ELF binary "${cur}" in Termux closure`);
    }
    keep.add(cur);
    for (const dep of item.needed) {
      if (ANDROID_SYSTEM_LIBS.has(dep)) continue;
      if (!candidateBins.has(dep)) {
        throw new Error(`[${androidAbi}] ${cur} requires missing "${dep}"`);
      }
      stack.push(dep);
    }
  }

  for (const outName of keep) {
    fs.writeFileSync(path.join(abiDir, outName), candidateBins.get(outName).bytes);
  }

  console.log(`[${androidAbi}] Staged Node 24 runtime (${keep.size} ELF binaries) + cert.pem`);
}

function findGoBinary() {
  const candidates = [
    process.env.GO_BIN,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'go', 'bin', process.platform === 'win32' ? 'go.exe' : 'go'),
    'go',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      execFileSync(c, ['version'], { stdio: 'ignore' });
      return c;
    } catch {
      // try next
    }
  }
  return null;
}

function stageCloudflaredForAbi({ androidAbi, goArch }, cloudflaredDir, force) {
  const abiDir = path.join(FULL_JNI_LIBS_DIR, androidAbi);
  fs.mkdirSync(abiDir, { recursive: true });
  const destPath = path.join(abiDir, 'libcloudflared.so');
  const legacyPath = path.join(JNI_LIBS_DIR, androidAbi, 'libcloudflared.so');
  if (fs.existsSync(legacyPath)) {
    if (!fs.existsSync(destPath)) {
      fs.renameSync(legacyPath, destPath);
      console.log(`[${androidAbi}] Moved libcloudflared.so -> ${destPath}`);
    } else {
      fs.unlinkSync(legacyPath);
    }
  }
  if (!force && fs.existsSync(destPath)) {
    console.log(`[${androidAbi}] libcloudflared.so already staged; skipping.`);
    return;
  }

  const archFile = `libcloudflared-${androidAbi === 'arm64-v8a' ? 'arm64' : 'x86_64'}.so`;
  const prebuiltCandidates = [
    cloudflaredDir && path.join(cloudflaredDir, archFile),
    cloudflaredDir && path.join(cloudflaredDir, androidAbi, 'libcloudflared.so'),
  ].filter(Boolean);

  for (const candidate of prebuiltCandidates) {
    if (fs.existsSync(candidate)) {
      fs.copyFileSync(candidate, destPath);
      console.log(`[${androidAbi}] Copied prebuilt ${candidate} -> ${destPath}`);
      return;
    }
  }

  const goBin = findGoBinary();
  if (!goBin) {
    throw new Error(
      `libcloudflared.so missing for ${androidAbi} and Go toolchain not found. ` +
      `Set FREEAPI_CLOUDFLARED_BIN_DIR or install Go 1.24+ to cross-compile cloudflared ${CLOUDFLARED_VERSION}.`
    );
  }

  const cfSrcDir = path.join(CACHE_DIR, 'cloudflared-src');
  if (!fs.existsSync(path.join(cfSrcDir, 'go.mod'))) {
    fs.mkdirSync(path.dirname(cfSrcDir), { recursive: true });
    console.log(`Cloning cloudflared ${CLOUDFLARED_VERSION}...`);
    execFileSync('git', [
      'clone', '--depth', '1', '--branch', CLOUDFLARED_VERSION,
      'https://github.com/cloudflare/cloudflared.git', cfSrcDir,
    ], { stdio: 'inherit' });
  }
  fs.copyFileSync(PATCH_FILE, path.join(cfSrcDir, 'cmd', 'cloudflared', 'android_dns.go'));

  console.log(`[${androidAbi}] Cross-compiling libcloudflared.so (GOOS=linux GOARCH=${goArch})...`);
  execFileSync(goBin, [
    'build',
    `-ldflags=-s -w -X main.Version=${CLOUDFLARED_VERSION}-android`,
    '-o', destPath,
    './cmd/cloudflared',
  ], {
    cwd: cfSrcDir,
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: goArch },
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = ABI_CONFIGS.filter(a => opts.abis.has(a.androidAbi));
  if (selected.length === 0) {
    throw new Error(`No matching ABIs in ${[...opts.abis].join(',')}`);
  }
  for (const abi of selected) {
    await stageTermuxNodeForAbi(abi, opts.force);
    if (opts.flavor !== 'foss') {
      stageCloudflaredForAbi(abi, opts.cloudflaredDir, opts.force);
    }
  }
  console.log('Android binaries staged cleanly.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
