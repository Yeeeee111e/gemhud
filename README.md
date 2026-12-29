<div align="center">

# GemHUD

**Your 100% compliant, zero-ban-risk MCP menu bar companion that offloads IDE work to Gemini Desktop & Web.**

[English](./README.md) · [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Runtime Deps](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen)](#-why-gemhud)
[![macOS Native HUD](https://img.shields.io/badge/macOS%20HUD-Swift%205.10%20(~860%20KB)-black?logo=apple)](#-quick-start-macos--mode-a-recommended)
[![MCP Dual-Mode](https://img.shields.io/badge/MCP-2026--07--28%20%2F%202025--11--25-6f42c1)](#-architecture)

</div>

---

<!-- Demo GIF placeholder: replace with your recorded 15s demo GIF at docs/assets/demo.gif -->
<p align="center">
  <img src="docs/assets/demo.gif" alt="GemHUD 15-second demo: dispatch -> Option+Space -> Gemini Task -> compact diff & rollback" width="760" />
  <br />
  <sub><em>Demo placeholder (<code>docs/assets/demo.gif</code>): IDE dispatches task → compact menu bar HUD pops → <code>Option+Space</code> copies prompt &amp; focuses Gemini → atomic patch applied → Diff acceptance card &amp; 1-click rollback.</em></sub>
</p>

<!-- Screenshot placeholders -->
| Dark / Light / Sepia HUD | Compact Diff & 1-Click Rollback | Menu Bar Workspace Switcher |
| :---: | :---: | :---: |
| `docs/assets/hud-themes.png` | `docs/assets/hud-diff-card.png` | `docs/assets/hud-menubar.png` |
| *Capture the `312pt` frosted popover in dark, light & sepia themes* | *Capture the live `+1/-0` diff card with Approve & Rollback* | *Capture right-click menu showing dynamic repos & tunnel* |

---

## Why GemHUD?

Primary coding IDEs (Antigravity, Claude Code, Codex, Cursor) are brilliant—and quota-limited. Meanwhile, Gemini Desktop/Web has generous quota, yet switching windows and manually pasting code fragments or clicking dozens of MCP `Allow` cards breaks your flow.

| Capability | CLI-Only MCP Gateways | Cookie / Scraper / Auto-Click Hacks | **GemHUD** |
| :--- | :---: | :---: | :---: |
| Account & ToS Safety | Compliant | High ban risk | **100% Compliant (Zero Ban Risk)** |
| Official MCP Prompts Reduced | Low (many micro calls) | Bypassed (unsafe) | **~80% Fewer via Two-Step Folded Protocol** |
| Native Menu Bar Popover (`312pt`) | None | Heavy browser extension / WebView | **Swift 5.10 Native (~860 KB, Zero Electron)** |
| Global `Option+Space` Handoff | Manual copy/switch | DOM injection | **Carbon Hotkey (No Accessibility Permission)** |
| Gemini for Mac Zero-Tunnel `stdio` | Rarely supported | N/A | **First-Class (`mcp-stdio` + Connected folders)** |
| Pure-File Handshake (Zero MCP) | No | No | **Yes (`.gemhud/reports/<id>.json`)** |
| Multi-Project Dynamic Switching | Re-edit connector config | N/A | **1 Command (`gemhud use <dir>`)** |
| Windows & CRLF Compatibility | Varies | Fragile | **Built-in (drive paths, UNC, CRLF preserved)** |
| Atomic Multi-File Patch & Rollback | Basic | None | **2-Phase Validate → Snapshot → Atomic Rename** |

---

## Strict Compliance & Safety Guarantees

GemHUD is intentionally engineered around **hard, non-negotiable red lines**:

- **Official Protocols Only**: Uses Gemini's official **Local Custom MCP (`stdio`)** and **Developer Mode Streamable HTTP MCP** (dual-mode `2026-07-28` stateless + `2025-11-25` stateful handshake).
- **Zero Scraping or Private APIs**: Never reads, steals, or replays browser cookies/tokens. Never reverse-engineers undocumented endpoints.
- **No Auto-Clicking or CAPTCHA Bypass**: Never uses Playwright, Tampermonkey, or macOS Accessibility scripts to click official `Allow` / `Deny` cards.
- **No Embedded Login WebView**: Never embeds Google login inside a third-party WebView. Always launches the official **Gemini for Mac** desktop app—or falls back to standalone **Chrome/Edge `--app`** window mode.
- **Strict Workspace Sandbox & Pre-Write Snapshots**: Every file operation validates canonical paths (blocks `..`, symlink/dangling-symlink escapes, Windows reserved names like `CON`/`NUL`, `.git/`, `.env`, keys/certs) and writes rollback snapshots to `.gemhud/snapshots/` **before** touching disk.
- **Loopback-Only Control Plane**: Local HTTP server binds strictly to `127.0.0.1` (never `0.0.0.0`). Remote `/api/*` access via tunnel headers is rejected with `403`.

---

## Architecture

```mermaid
flowchart LR
    IDE["Primary IDE / Agent<br/>(Antigravity · Claude Code · Codex · Cursor)"]
    CLI["gemhud CLI<br/>(dispatch · wait · diff · rollback · use)"]
    STORE[".gemhud/ Workspace State<br/>(lock · tasks · slim tickets · snapshots · reports)"]
    STDIO["Mode A: gemhud mcp-stdio<br/>(Zero-Tunnel · Dynamic active-workspace.json)"]
    HTTP["Mode B: Streamable HTTP<br/>(POST /mcp/token · Loopback 127.0.0.1)"]
    TUN["cloudflared Quick Tunnel<br/>(Cross-Platform Node Manager)"]
    MAC["Gemini for Mac Desktop<br/>(Task Mode · Connected folders · @Git)"]
    WEB["Gemini Web DevMode / Windows<br/>(Standalone Chrome/Edge --app)"]
    HUD["macOS Native Menu Bar HUD<br/>(Swift 5.10 · ~860 KB · SSE Live Sync)"]

    IDE -->|"1. dispatch"| CLI
    CLI -->|"slim ticket / pre-pack"| STORE
    STORE <-->|"cross-process file lock"| STDIO
    STORE <-->|"cross-process file lock"| HTTP
    STDIO <-->|"/bin/sh -c absolute path"| MAC
    MAC -.->|"Optional zero-MCP file handshake"| STORE
    HTTP <--> TUN
    TUN <-->|"HTTPS"| WEB
    HTTP -.->|"SSE /api/events"| HUD
    HUD -.->|"Option+Space handoff"| MAC
    CLI -->|"2. wait (0 tokens, <= 3 KiB JSON)"| STORE
```

### Core Innovations
1. **Two-Step Folded MCP Protocol** — Only **2 tools** exposed:
   - `claim_task_bundle` (`readOnlyHint: true`): pulls 1 or a batch of pending tasks. In **`slim` mode**, returns only task tickets and target paths so Gemini Task reads files directly from **Connected folders** without bloating context. In **`full` mode** (Gemini Web), pre-packs tree + target snippets + keyword hits (using `rg` when available, pure Node fallback otherwise).
   - `submit_task_bundle` (`destructiveHint: false`): applies a multi-file atomic patch (two-phase validate → snapshot → temp-rename, CRLF/LF preserved), runs an optional allowlisted verification command, and returns a hard-capped **`<= 3 KiB` compact JSON briefing** to wake the IDE cheaply.
2. **Dynamic Multi-Project Switching** — `active-workspace.json` lives in `~/.local/share/gemhud/` (Windows: `%LOCALAPPDATA%\gemhud\`). Run `gemhud use <path>` (or switch from the menu bar) and Gemini Desktop's `mcp-stdio` immediately targets the new repo—**zero connector re-configuration**.
3. **Pure-File Handshake Fallback** — Even without mounting any MCP server, Gemini Desktop Task mode can edit Connected folders and write a `<= 3 KiB` report to `.gemhud/reports/<id>.json`; `gemhud wait <id>` detects it instantly.

---

## Quick Start (macOS — Mode A Recommended)

> **Prerequisites**: Node.js `>= 20` (v22 recommended) and Command Line Tools (`swiftc` 5.10+, **no full Xcode needed**).

```bash
git clone https://github.com/Yeeeee111e/gemhud.git
cd gemhud
npm install
npm run install:local
```

`npm run install:local` automatically:
1. Builds TypeScript (`src/` → `dist/`, **zero runtime `node_modules`**).
2. Deploys the runtime to `~/.local/share/gemhud/runtime` and installs the `~/.local/bin/gemhud` CLI shim.
3. Compiles `macos/build/GemHUD.app` (~860 KB native arm64 menu bar app).
4. Prints your ready-to-paste **absolute-path Local MCP Startup Command** adapted to your machine's `node` binary.

### Connect Gemini for Mac (One-Time Setup)
1. Open **Gemini for Mac** → `Customize > Connectors > + Add custom app > Local MCP` (or `Settings > Connected Apps > + Add Custom App > Local MCP`).
2. Set **Server Name** to `GemHUD` and paste the printed **dynamic Command**:
   ```text
   /absolute/path/to/node /Users/<you>/.local/share/gemhud/runtime/dist/cli/index.js mcp-stdio --mode slim
   ```
3. **Sandbox Settings Best Practice**:
   - **Recommended**: Keep **`Sandbox settings: Default`** and check your project inside Task mode (`⌘.`) → **`Folders`**.
   - If Gemini's `Default` sandbox reports `MODULE_NOT_FOUND` / `EPERM` reading your script or a macOS TCC-protected folder (`~/Documents`, `~/Desktop`, etc.), prefer **`Custom Access`** scoped to the exact folder you trust. Use **`Full Access`** only as a last resort.
4. Launch the menu bar companion:
   ```bash
   open macos/build/GemHUD.app
   ```
5. Register your active project anytime:
   ```bash
   ~/.local/bin/gemhud use /path/to/your-project
   ```

> **Tip**: Make sure `~/.local/bin` is on your `PATH`, or invoke `~/.local/bin/gemhud` directly.

---

## Windows & Web Quick Start (Mode B & Pure-File Handshake)

GemHUD's Node core (`src/`) is **100% cross-platform** (Windows drive letters, backslashes, UNC rejection, reserved device names, and CRLF preservation are unit-tested on every build).

```bash
git clone https://github.com/Yeeeee111e/gemhud.git
cd gemhud
npm install
npm run install:local
```

- **Windows Desktop Task Mode (Zero-MCP Pure-File Handshake)**:
  1. Run `node dist/cli/index.js dispatch --root . --title "..." --prompt "..." --mode slim`.
  2. In Gemini Task mode with Connected folders enabled, point it to `.gemhud/tasks/<id>.md`.
  3. Once it writes the `<= 3 KiB` JSON report to `.gemhud/reports/<id>.json`, `gemhud wait <id>` wakes up immediately.
- **Gemini Web DevMode (`Streamable HTTP + cloudflared`)**:
  ```bash
  # Cross-platform official cloudflared installer (no brew / bash needed)
  npm run setup:cloudflared

  # Starts 127.0.0.1 HTTP MCP + Quick Tunnel + live health probe
  node dist/cli/index.js tunnel --root /path/to/your-project
  ```
  Copy the printed `https://<random>.trycloudflare.com/mcp/<token>` URL into `gemini.google.com/devmode`.
  *(If you use Tailscale, `gemhud status` also auto-detects installed `tailscale` for future persistent Funnel setups.)*

---

## IDE Rules Templates

Drop-in templates are provided under [`rules/`](./rules):
- **Antigravity**: [`rules/antigravity.md`](./rules/antigravity.md)
- **Claude Code (`CLAUDE.md`)**: [`rules/claude-code.md`](./rules/claude-code.md)
- **Codex CLI (`AGENTS.md`)**: [`rules/codex.md`](./rules/codex.md)
- **Cursor (`.cursor/rules/gemhud.mdc`)**: [`rules/cursor.mdc`](./rules/cursor.mdc)

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `gemhud init [--root DIR] [--mode slim\|full]` | Initialize `.gemhud/` config, set active workspace, and print setup guide |
| `gemhud use <dir>` | Switch active workspace globally (for dynamic `mcp-stdio` & menu bar HUD) |
| `gemhud workspaces [--json]` | Show active & recent workspaces |
| `gemhud config-stdio [--pinned] [--json]` | Print absolute-path Startup Command (default: dynamic multi-project) |
| `gemhud mcp-stdio [--root DIR] [--mode slim]` | Run zero-tunnel stdio MCP server |
| `gemhud serve [--root DIR] [--port N]` | Run loopback-only Streamable HTTP MCP server & HUD SSE API |
| `gemhud tunnel [--root DIR] [--port N]` | Start local HTTP MCP + `cloudflared` Quick Tunnel + health check |
| `gemhud dispatch --title T --prompt P [opts]` | Enqueue task (`--files`, `--keywords`, `--accept`, `--verify`, `--mode`, `--risk`, `--no-switch`) |
| `gemhud list [--json]` | List tasks and statuses |
| `gemhud status [--json]` | Show queue summary, token savings, snapshots, and tunnel/tool health |
| `gemhud wait <task-id> [--timeout-s N]` | Zero-token wait until MCP submit or pure-file report lands (`<= 3 KiB` JSON) |
| `gemhud diff [txId\|last]` | Render compact unified diff preview from snapshot |
| `gemhud rollback [txId\|last]` | Atomically restore original bytes / delete newly created files |
| `gemhud health [--url URL]` | Probe `/health` endpoint |

---

## FAQ & Troubleshooting

<details>
<summary><strong>Gemini for Mac shows <code>MODULE_NOT_FOUND</code> even though the JS file exists</strong></summary>

Gemini for Mac launches Local MCP commands via `/bin/sh -c` inside its `Default` sandbox, which can restrict reads on arbitrary user directories (such as `~/Documents` or `~/.gemhud`). First deploy the runtime with `npm run install:local` (under `~/.local/share/gemhud/runtime`); if your sandbox still denies access, add the exact directory under **`Custom Access`** in `Sandbox settings` (avoid `Full Access` unless strictly necessary).
</details>

<details>
<summary><strong>Why does `mcp-stdio` use absolute paths instead of `node`?</strong></summary>

GUI desktop apps invoke `/bin/sh -c` non-interactively and do **not** source `~/.zshrc` / `~/.bash_profile` or `nvm`/`fnm` hooks. Always pass the absolute `node` binary path printed by `npm run install:local` or `gemhud config-stdio`.
</details>

<details>
<summary><strong>Does `GemHUD.app` require Accessibility permissions for `Option+Space`?</strong></summary>

No. It uses Carbon's `RegisterEventHotKey`, which registers global shortcuts cleanly without requesting macOS Accessibility permissions.
</details>

<details>
<summary><strong>Can `trycloudflare.com` quick tunnels expose my repo to others?</strong></summary>

Quick tunnel URLs are reachable over HTTPS, so GemHUD protects them with a random 128-bit secret path (`/mcp/<token>`), rejects `/api/*` requests with forwarded headers (`403`), enforces workspace root + sensitive file sandboxing, and never exposes `0.0.0.0`. For zero-exposure desktop usage on macOS, prefer **Mode A (`mcp-stdio`)**.
</details>

---

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md).  
Released under the [MIT License](./LICENSE).
