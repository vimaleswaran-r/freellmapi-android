<div align="center">

# FreeLLMAPI for Android

**Run a multi-provider OpenAI, Anthropic, Gemini, and Ollama API gateway directly on your Android phone without root, Termux, a PC, or Docker.**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
![Platform](https://img.shields.io/badge/Platform-Android%207.0%2B%20(API%2024%2B)-3DDC84?logo=android&logoColor=white)
![Architecture](https://img.shields.io/badge/Arch-arm64--v8a%20%7C%20x86__64-blue)
[![Upstream](https://img.shields.io/badge/Upstream-tashfeenahmed%2Ffreellmapi-black?logo=github)](https://github.com/tashfeenahmed/freellmapi)

Built on top of **[FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi)** by [Tashfeen Ahmed](https://github.com/tashfeenahmed) and contributors.

</div>

---

## Contents

- [What Is This?](#what-is-this)
- [Screenshots](#screenshots)
- [Features](#features)
- [Installation](#installation)
- [Using the API from Other Apps](#using-the-api-from-other-apps)
- [Works with Your Tools](#works-with-your-tools)
- [How It Works](#how-it-works)
- [Building from Source](#building-from-source)
- [Known Limitations](#known-limitations)
- [FAQ](#faq)
- [Credits & License](#credits--license)

---

## What Is This?

**FreeLLMAPI for Android** turns an Android phone or tablet into a self-contained AI API gateway exposing OpenAI-, Anthropic-, Gemini-, and Ollama-compatible endpoints (`http://127.0.0.1:3456` locally, over Wi-Fi LAN, or temporarily through Cloudflare Quick Tunnels).

### Why This Build?

Upstream FreeLLMAPI ships for desktop OSes, Node.js servers, and Docker. Getting it running on a phone previously meant maintaining a Termux shell, manual packages, and background wakelocks by hand.

This port packages the full Express/Node 24 router, SQLite storage, and React dashboard inside a standalone Android APK with:
- A dedicated foreground service and Quick Settings tile to toggle the gateway on/off cleanly
- Hardware-backed **Android Keystore** AES-256-GCM secrets protecting your stored API keys
- Native Android `BitmapFactory` image transcoding fallback in place of desktop `sharp` native bindings
- Optional one-tap **Cloudflare Quick Tunnels** to share temporary HTTPS endpoints with laptops or other phones

---

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/android-dashboard.png" width="220" alt="Dashboard and Gateway Power Toggle"/><br/><sub><b>Dashboard & Power Switch</b></sub></td>
    <td align="center"><img src="docs/screenshots/android-tunnel-qr.png" width="220" alt="Cloudflare Quick Tunnel and QR Code"/><br/><sub><b>Quick Tunnel & QR Share</b></sub></td>
    <td align="center"><img src="docs/screenshots/android-standby.png" width="220" alt="Gateway Standby Screen"/><br/><sub><b>Standby Mode</b></sub></td>
    <td align="center"><img src="docs/screenshots/android-preset-applied.png" width="220" alt="Custom Provider Preset Import"/><br/><sub><b>Custom Preset JSON Import</b></sub></td>
  </tr>
</table>

---

## Features

- **Full FreeLLMAPI Router on Device:** `/v1/chat/completions`, `/v1/responses`, `/v1/messages` (Anthropic wire format), `/v1beta` (Gemini), `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/mcp`, and Ollama endpoints.
- **Master Gateway Power Switch:** One toggle in the dashboard navbar, notification drawer, or Quick Settings tile shuts down Node, Cloudflare Tunnels, and wake locks immediately (`standby.html`), while preserving SQLite state on restart.
- **Temporary Public Sharing (Quick Tunnels):** Built-in `libcloudflared.so` generates temporary `https://*.trycloudflare.com` URLs, QR codes, and revocable per-device `sk-cp-...` keys or `/v1/t/...` URL tokens. Dashboard UI and `/api/*` admin routes remain blocked (`403`) over any public tunnel.
- **Local Wi-Fi (LAN) Mode:** Optional toggle to expose `http://<phone-ip>:3456/v1` across your home or studio Wi-Fi network without touching public internet tunnels.
- **Mobile-Friendly Key Import & Export:** Native Android Storage Access Framework support for importing `.env`, `.env.*`, `.json`, `.jsonc`, `.csv`, `.md`, and `.txt` key files, exporting keys/backups cleanly, and applying secret-free `freellmapi-provider-preset-v1` JSON presets in-app.
- **Extensible Provider Manifest:** Add new OpenAI-compatible providers cleanly via preset JSON or `npm run add-provider`.

---

## Installation

Download the APK matching your device from the **[Releases](../../releases)** page:

| APK File | Tunnel Support | Best For |
|---|---|---|
| `FreeLLMAPI-full-arm64-v8a-release.apk` | Included (`libcloudflared.so`) | **Most modern Android phones** (smallest Quick Tunnel build) |
| `FreeLLMAPI-full-x86_64-release.apk` | Included (`libcloudflared.so`) | Android emulators and x86_64 tablets |
| `FreeLLMAPI-full-universal-release.apk` | Included (`libcloudflared.so`) | When unsure of CPU architecture |
| `FreeLLMAPI-foss-arm64-v8a-release.apk` | Excluded (Local & LAN only) | Lean phones, local/Wi-Fi usage without `cloudflared` |
| `FreeLLMAPI-foss-x86_64-release.apk` | Excluded (Local & LAN only) | Lean x86_64 emulators without `cloudflared` |
| `FreeLLMAPI-foss-universal-release.apk` | Excluded (Local & LAN only) | Universal FOSS-only APK |

### Sideloading Steps

1. Download the APK for your device (start with `FreeLLMAPI-full-arm64-v8a-release.apk` on modern phones).
2. Tap the downloaded APK and allow **Install unknown apps** for your browser or file manager if prompted.
3. Open **FreeLLMAPI**, grant **Notifications** permission so Android keeps the gateway foreground service alive, and add keys or use keyless free models.
4. *(Recommended)* Under **Mobile & Public Access -> Advanced**, tap **Disable battery optimization** if your device OEM kills background services.

---

## Using the API from Other Apps

Choose the endpoint URL depending on where the calling client runs:

| Client Location | Base URL |
|---|---|
| Same Android phone (Termux, local apps) | `http://127.0.0.1:3456/v1` |
| Laptop / same Wi-Fi (enable **Local Wi-Fi (LAN) access**) | `http://<phone-ip>:3456/v1` |
| Remote phone or laptop (enable **Cloudflare Quick Tunnel**) | `https://<random-subdomain>.trycloudflare.com/v1` |

Test with `curl`:

```bash
curl http://127.0.0.1:3456/v1/chat/completions \
  -H "Authorization: Bearer <your-unified-or-mobile-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Hello from Android"}]
  }'
```

---

## Works with Your Tools

Point any OpenAI-, Anthropic-, Gemini-, or Ollama-compatible tool to your phone's base URL and unified/mobile API key:

- **Coding Assistants & IDEs:** Cursor, Cline, Roo Code, Continue, OpenCode, Aider, Zed, JetBrains AI
- **CLI Agents:** Claude Code (`ANTHROPIC_BASE_URL=http://<host>:3456`), Codex CLI (`/v1/responses`), Gemini CLI (`/v1beta`)
- **SDKs:**

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:3456/v1",
    api_key="sk-cp-...",
)
```

---

## How It Works

```mermaid
flowchart LR
  UI["Compose + Hardened WebView\n(127.0.0.1:3456)"] --> FGS["ServerForegroundService\n(Notification + QS Tile + WakeLock)"]
  FGS --> NODE["Embedded Node 24 LTS\n(server.mjs + node:sqlite)"]
  FGS --> IMG["AndroidImageBridgeServer\n(BitmapFactory Fallback)"]
  FGS --> CF["libcloudflared.so\n(Quick / Named Tunnel)"]
  KS["Android Keystore\nAES-256-GCM"] --> FGS
  NODE -->|"Blocked 403 via Tunnel"| PUB["Public Internet / Other Mobiles"]
  CF --> PUB
```

1. **Android Shell (`MainActivity.kt`, `ServerForegroundService.kt`):** Manages wake locks, network-change DNS updates (`ConnectivityManager`), Quick Settings tile (`FreeLlmTileService`), Android SAF file pickers/exporters, and `standby.html` power states.
2. **Embedded Runtime (`libnode.so`, `server.mjs`):** Runs Node 24 LTS with Termux shared libraries patched for Android's `nativeLibraryDir`, storing encrypted keys in app-private `files/freellmapi.db`.
3. **Tunnel Isolation (`tunnelAccessGuard`):** Strips reverse-proxy trust headers on Cloudflare traffic and returns HTTP `403` for dashboard HTML and `/api/*` admin endpoints while serving `/v1`, `/v1beta`, `/mcp`, and health probes.

---

## Building from Source

### Prerequisites

- Node.js `>= 20.18` (`Node 24` recommended) & npm `>= 10`
- JDK `17`
- Android SDK (`compileSdk 35`)
- Go `1.24+` (only required if cross-compiling `libcloudflared.so` from source for the `full` flavor; skipped for `--flavor foss`)

### Commands

```bash
# 1. Install dependencies
npm ci

# 2. Stage Termux Node 24 binaries (+ cloudflared for full flavor) and build full debug APKs
npm run android:apk

# Build FOSS-only (no Go / cloudflared required)
node android/scripts/build-apk.mjs --flavor foss

# Build all release APKs (full + foss, arm64-v8a + x86_64 + universal)
npm run android:release:all
```

Generated APKs are placed under `android/app/build/outputs/apk/<flavor>/<buildType>/`. Without a signing keystore configured, Gradle appends `-unsigned` (`*-release-unsigned.apk`). For fast installable local builds use `npm run android:apk` (`fullDebug`), or pass `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` (or a gitignored `android/keystore.properties`) to produce signed release APKs.

---

## Known Limitations

- **Cloudflare Quick Tunnel Streaming:** TryCloudflare free tunnels buffer responses and do not support SSE streaming. Disable streaming in remote clients, use LAN Wi-Fi mode, or set up a Cloudflare Named Tunnel under **Advanced**.
- **Aggressive OEM Battery Killers:** Phones with strict background limits (MIUI, ColorOS, OneUI power saving) may suspend long-running servers unless battery optimization is disabled for the app.
- **Supported ABIs:** Ships prebuilt runtime support for `arm64-v8a` and `x86_64` (Android 7.0 / API 24+). Older 32-bit `armeabi-v7a` devices are not bundled by default.
- **Provider Catalog Feed:** Uses the upstream FreeLLMAPI catalog feed; quota limits and free-tier availability depend on third-party providers.

---

## FAQ

<details>
<summary><b>Is there a FreeLLMAPI APK for Android?</b></summary>

Yes. Download prebuilt `full` or `foss` APKs from the [Releases](../../releases) page.
</details>

<details>
<summary><b>Can I run FreeLLMAPI on Android without Termux?</b></summary>

Yes. Node.js 24, SQLite, CA certificates, and `cloudflared` (`full` flavor) are embedded inside the APK. No Termux installation or shell setup is needed.
</details>

<details>
<summary><b>Is this the official FreeLLMAPI app?</b></summary>

No. This is an independent open-source Android distribution built on top of [tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi).
</details>

<details>
<summary><b>Do I need root, a PC, Docker or a server?</b></summary>

No. Everything runs self-contained on your Android device once the APK is installed.
</details>

<details>
<summary><b>Which models and providers does it support?</b></summary>

All upstream FreeLLMAPI providers (chat, embeddings, image, video, audio, search, decisions, and custom OpenAI-compatible endpoints), plus in-app custom preset JSON import.
</details>

<details>
<summary><b>Is it really free?</b></summary>

Yes. The app is open source under the MIT License and routes across free provider tiers or your own endpoints. Optional paid catalog upgrades belong to upstream FreeLLMAPI services and are never required to run locally.
</details>

<details>
<summary><b>Where are my API keys stored?</b></summary>

In app-private SQLite (`files/freellmapi.db`), encrypted at rest using an `ENCRYPTION_KEY` sealed by **Android Keystore** (`AES/GCM/NoPadding`). Android cloud backups are explicitly disabled (`allowBackup="false"`).
</details>

<details>
<summary><b>Can my laptop use the phone's API over Wi-Fi?</b></summary>

Yes. Open **Mobile & Public Access** in the top bar and switch **Local Wi-Fi (LAN) access** ON to get `http://<phone-ip>:3456/v1`.
</details>

<details>
<summary><b>Which Android versions and devices are supported?</b></summary>

Android 7.0 (API 24) and newer (`targetSdk 35`), on `arm64-v8a` phones/tablets and `x86_64` emulators/tablets.
</details>

<details>
<summary><b>How do I update?</b></summary>

Download the latest APK for your flavor (`full` or `foss`) from GitHub Releases and install it over the existing app to keep your database and keys intact.
</details>

<details>
<summary><b>Does the app show ads?</b></summary>

No. There are zero ads, analytics SDKs, or trackers in the Android shell.
</details>

<details>
<summary><b>Is it safe to install?</b></summary>

All source code (including the Kotlin shell, binary staging scripts, Express server, and React dashboard) is open in this repository, and GitHub Actions workflows build the APKs transparently from source.
</details>

---

## Credits & License

- **Upstream Project:** **[tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi)** created by **Tashfeen Ahmed** and the FreeLLMAPI contributors.
- **License:** Released under the **[MIT License](./LICENSE)** (`Copyright (c) 2026 Tashfeen Ahmed`).
