# Changelog

## Unreleased — Android Edition

### Added
- Standalone Android app (`co.freellmapi.app`) built with Kotlin, Jetpack Compose, hardened WebView, embedded Termux Node 24 LTS, and SQLite (`node:sqlite`).
- Master Gateway Power Switch across dashboard header, offline `standby.html`, foreground service notification, and Android Quick Settings tile.
- Cloudflare Quick Tunnel (`libcloudflared.so` with custom Android DNS resolver) generating on-demand `https://*.trycloudflare.com` endpoints, ZXing QR codes, revocable `sk-cp-...` mobile keys, and `/v1/t/...` URL tokens, protected by `tunnelAccessGuard` (`403` on dashboard/admin routes).
- Android `BitmapFactory` / `Bitmap.compress` loopback fallback for `sharp` (`AndroidImageBridgeServer`).
- In-app `freellmapi-provider-preset-v1` JSON file/paste import and `npm run add-provider` generator.
- Android `full` / `foss` Gradle product flavors and `arm64-v8a` / `x86_64` / `universal` ABI splits.

### Fixed
- Synced `FREEAPI_DB_PATH` so SQLite databases persist cleanly inside app-private storage encrypted with Android Keystore AES-256-GCM keys.
- Normalized Android SAF document filters (`*/*` fallback for `.env`, `.json`, `.jsonc`, `.md`, `.csv`) and enabled `allowContentAccess = true` so WebView file imports succeed cleanly.
- Fixed server upload filters for literal `.env` / `.env.*` filenames and content-URI JSON uploads.
- Replaced synchronous `URL.revokeObjectURL` races in key exports, database backups, and Playground artifacts with direct SAF `saveBase64Download` (`resolveDownloadMime` preserves `.env`, `.md`, and `.sql` extensions).
- Synced system status bar dark/light icon contrast with WebView theme and added `RECORD_AUDIO` WebView dictation grant handling.
