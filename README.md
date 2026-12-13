# SoftGlaze Browser

SoftGlaze Browser is a **multi-profile (anti-detect) browser for teams on Windows,
with a built-in MCP server**. It is a local-first Electron + React desktop app for
managing isolated browser profiles, reusable proxies and spreadsheet-based profile
imports. Each profile runs in its own data directory with its own proxy and its
own browser fingerprint, so several accounts can be worked side by side without
sharing cookies, storage or device characteristics.

Profiles, proxies, cookies and browsing data stay on your computer; there is no
profile syncing to a remote server. The app talks to our licensing server only for
the account email check and the licence.

## Download and demo

- **Website:** [browser.softglaze.com](https://browser.softglaze.com)
- **Microsoft Store:** [SoftGlaze Multi Profile Browser](https://apps.microsoft.com/detail/9N50D5MPQJJL)
  (signed by Microsoft)
- **Download:** the Windows installer and its SHA-256 are on the
  [download page](https://browser.softglaze.com/download).
- **Try it now:** an [interactive demo](https://browser.softglaze.com/demo) runs in
  your browser with simulated data, no install required.
- **Pricing:** 7-day free trial, no card. Pro US$5 a month (US$50 a year),
  Enterprise US$29 a month (US$290 a year). See [pricing](https://browser.softglaze.com/pricing).

Released for **Windows 10 and 11, 64-bit**. macOS and Linux builds are produced
in CI but are not released yet.

## SoftGlaze AI: an MCP server inside the browser (Beta)

SoftGlaze AI is a Model Context Protocol (MCP) server built into SoftGlaze Browser.
Claude Desktop, Claude Code, Cursor, VS Code, Gemini CLI, Codex, Windsurf, Cline,
n8n and other MCP apps can list and check profiles and proxies, start profiles, run
macros and work inside a running profile's page, through that profile's own proxy
and fingerprint.

- Local only: it answers on `127.0.0.1`, off until you switch it on.
- Every change asks you first inside SoftGlaze (Allow once, Allow for 1 hour, or
  Deny), and one button stops all AI activity.
- 40 tools; cookies, 2FA codes, proxy passwords and saved passwords are never
  available to an AI app.
- Guides: [SoftGlaze AI](https://browser.softglaze.com/features/ai-agents),
  [connect your AI app](https://browser.softglaze.com/docs/ai-agents),
  [tool reference](https://browser.softglaze.com/docs/ai-tools).
- Claude Code plugins: [softglazee/softglaze-claude-plugin](https://github.com/softglazee/softglaze-claude-plugin).

## Stack

- Electron main process
- React renderer via Vite
- Tailwind CSS v4 with Shadcn-style local UI primitives
- SQLite through Prisma ORM
- `puppeteer-extra` with the stealth plugin for launching profile windows
- `rebrowser-puppeteer-core` in `enableDisable` runtime-fix mode
- SheetJS `xlsx` for Excel/CSV parsing

## Features

**Anti-detect engine**

- Runs each profile on a fingerprint-capable Chromium build (fingerprint-chromium),
  on a real installed Chrome, or on Firefox, chosen per profile
- Per-profile fingerprint: User-Agent and client hints, GPU (WebGL vendor and
  renderer), CPU cores, RAM, screen, languages, fonts and media devices
- Noise on canvas, WebGL image, AudioContext and client rects, so the hashes
  sites build from them differ per profile and stay stable within one
- WebRTC handling per profile, so the real IP does not leak past the proxy
- Timezone and locale taken from the proxy's IP, so they match the exit country
- Automation tells hidden by a stealth layer, with its overlapping evasions
  switched off so it can never contradict the profile's own values

**Profiles and isolation**

- Local browser profile management with per-profile data directories
- Per-profile fingerprint values for GPU, RAM, WebRTC and screen, applied as the
  single source of truth (the overlapping stealth-plugin evasions are disabled
  so the two layers cannot disagree)
- Coherence guard: the reported Chrome major version is kept consistent with the
  browser actually launched
- Optional use of a real installed Chrome binary instead of bundled Chromium
- Profile grouping, tagging, bulk operations, trash/restore

**Networking**

- Reusable proxy pool with health checking and background re-checks
- HTTP/3 (QUIC) disabled by default when a profile is proxied, so UDP cannot
  bypass the proxy
- Optional local-network-access blocking

**Import and workflow**

- Spreadsheet (`.xlsx` / `.xls` / `.csv`) batch import with preview-before-commit
- Profile import from other platforms via their APIs
- Managed browser extensions, with uBlock Origin (MV3) available per profile
- Team members with role-based access control
- Localized interface (English and Spanish)

## Intended use

Profile isolation of this kind is used for legitimate multi-account work such as
agency and client account management, ad-account separation, QA across device
profiles, and privacy-motivated browsing separation.

You are responsible for complying with the terms of service of any site you use
it with. Do not use it to evade a ban, misrepresent identity, commit fraud, or
break the rules of a platform you have agreed to.

## Requirements

- Node.js 20.19.0 or newer
- npm 10 or newer
- Windows for released installers; development and CI builds also run on macOS
  and Linux

## Install

```bash
cd softglaze-browser
npm install
```

`npm install` runs `prisma generate` automatically through the `postinstall` script.

## Development run

```bash
npm run dev
```

The app will:

1. Start the Vite renderer at `127.0.0.1:5173`.
2. Start Electron.
3. Create the SQLite database in Electron's user data directory.
4. Create the local profile root folder in Electron's user data directory.
5. Bootstrap missing tables/indexes automatically.

## Optional development migration

The runtime app can bootstrap the required SQLite schema automatically. For standard Prisma migration workflow, run:

```bash
cp .env.example .env
npm run prisma:migrate
```

## Build packaged app

```bash
npm run build
```

Build output is written to:

```txt
dist_installer/
```

### Cross-platform installers

`npm run build` produces an installer for whichever OS it runs on:

- **Windows** — NSIS `.exe` (x64)
- **macOS** — `.dmg`
- **Linux** — `.AppImage` and `.deb`

The [`Release builds`](.github/workflows/release.yml) GitHub Actions workflow builds
all three from a single matrix (Windows, macOS and Linux runners) and uploads them as
artifacts. macOS builds are currently unsigned, pending an Apple Developer certificate.

### Testing build

```bash
npm run build:testing
```

Packages the same source under a separate identity so it can be installed alongside a
production build and tested without disturbing it. Output goes to
`dist_installer_testing/`.

The testing build installs as **SoftGlaze Browser Testing**, gets its own uninstall
entry, and — because Electron derives its user-data path from the packaged `name` —
keeps its database, profile folders and downloaded browsers in
`%APPDATA%/softglaze-browser-testing`. It cannot read or write the production
workspace, and there is no flag for the tester to remember. Its update feed is stripped
so it can never auto-update itself into a production release.

Only identity is overridden (see `electron-builder.testing.js`); everything else is
inherited from the `build` block in `package.json`, so the two builds cannot drift.

## Local data locations

The app stores runtime data under Electron's `userData` path:

- SQLite DB: `softglaze.sqlite`
- Browser profile folders: `softglaze_profiles/`

You can view exact resolved paths in the app under:

```txt
Settings → Local Runtime
```

## Proxy formats

Single proxy fields:

```txt
host
port
username optional
password optional
```

Batch proxy input supports one proxy per line:

```txt
host:port:username:password
host:port
http://username:password@host:port
socks5://username:password@host:port
```

## Spreadsheet import

The batch importer supports `.xlsx`, `.xls`, and `.csv` files.

Expected behavior:

- Finds the header row by matching column names in the first 30 rows, so title or instruction rows above it are fine.
- Detects profile title/name columns.
- Maps proxy methods:
  - `Custom` or `2` → profile proxy
  - `System` or `1` → system proxy
  - `Direct`, `None`, or `0` → direct connection
- Supports combined proxy cells such as:

```txt
Proxy Host:Proxy Port:Proxy Account:Proxy Password
```

Import flow:

1. Open `Batch Import`.
2. Click `Open File Picker`.
3. Review parsed rows in the preview table.
4. Click `Commit Import` only after the preview is correct.

## Browser launch behavior

When launching a profile, the engine opens Chromium (or a real installed
Chrome, if configured) with:

- A dedicated `userDataDir` per profile.
- An optional proxy server argument, with authentication through
  `page.authenticate`.
- A window size defaulting to `1280x720` and configurable per profile.
- A per-profile user agent built by `buildUserAgentBundle()`, kept consistent
  with the Chrome major version actually launched, together with matching
  `userAgentMetadata` so the `Sec-CH-UA-*` Client Hints headers agree with it.
- Per-profile GPU, RAM, WebRTC and screen values applied over CDP.

The stealth plugin's `user-agent-override`, `navigator.hardwareConcurrency`,
`navigator.languages` and `webgl.vendor` evasions are deliberately disabled so
they cannot contradict the per-profile values, which are the single source of
truth.

## Security model

- Renderer has no direct Node.js access.
- `contextIsolation` is enabled.
- `nodeIntegration` is disabled.
- The preload exposes only narrow `window.softglaze` APIs.
- External navigation is blocked from replacing the app UI and is opened through the OS browser instead.
- Renderer permissions are denied by default.

## Important note about Chromium download

Installing Puppeteer downloads a compatible Chrome for Testing browser binary by default. This can be a large download. To use a system Chrome/Chromium instead, configure Puppeteer environment variables and pass an executable path in the backend before packaging.

## License

SoftGlaze Browser is source-available under the
[Business Source License 1.1](LICENSE).

- **Non-production use is free.** Evaluation, development, testing and personal
  experimentation are permitted, including copying and modifying the source.
- **Production or commercial use requires a commercial licence** from SoftGlaze.
- You may not offer it to third parties as a hosted or managed service,
  redistribute it as a competing product, resell it, or remove or circumvent
  the licensing mechanism.
- On **1 January 2030** this version converts automatically to the
  **Apache License 2.0**.

For commercial licensing, see [softglaze.com](https://softglaze.com).

Copyright (c) 2026 SOFTGLAZE (SMC-PRIVATE) LIMITED, a company registered in Pakistan (SECP CUIN 0335492).
