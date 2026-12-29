# Contributing to GemHUD

Thank you for your interest in contributing to **GemHUD**!

## Strict Compliance Boundaries

Every contribution MUST preserve these non-negotiable rules:
1. **Official protocols only**: Gemini Developer Mode / Streamable HTTP MCP and Local Custom MCP (`stdio`).
2. **Zero scraping or automation hacks**: No private/undocumented API reverse engineering, no cookie/token extraction, no Playwright/Tampermonkey/Accessibility auto-clicking of official `Allow` / `Deny` cards or CAPTCHAs.
3. **No embedded login WebViews**: Always launch the native desktop app (`Gemini.app`) or standalone browser app mode (`--app=...`).
4. **Workspace sandbox first**: All file mutations go through `src/core/sandbox.ts` + `src/core/patcher.ts` with pre-write snapshots and atomic rollback.

## Local Development

Prerequisites:
- **Node.js >= 20** (tested on v22.14)
- **macOS HUD (optional)**: Command Line Tools (`swiftc` 5.10+, no full Xcode required)

```bash
# 1. Install devDependencies (only TypeScript + @types/node; zero runtime deps)
npm install

# 2. Build & run unit/integration tests
npm test

# 3. Install runtime + CLI shim (+ compile GemHUD.app on macOS)
npm run install:local
```

## Project Layout

- `src/core/` — Cross-platform sandbox, atomic patcher (CRLF/LF-safe), context packer, global workspace state, queue & event bus, verifier, compact `<= 3 KiB` report fitter.
- `src/mcp/` — Dual-mode MCP protocol (`2026-07-28` stateless + `2025-11-25` handshake), `stdio` transport, and loopback-only Streamable HTTP server with SSE control plane.
- `src/tunnel/` — Cross-platform `cloudflared` Quick Tunnel manager + health check (with Tailscale detection).
- `src/cli/` — Zero-dependency CLI entry (`gemhud`).
- `macos/` — Native Swift 5.10 menu bar popover & Floating HUD (`NSStatusItem` + `NSPanel.nonactivatingPanel` + Carbon `Option+Space`).
- `rules/` — Drop-in prompt/workflow rules for Antigravity, Claude Code, Codex CLI, and Cursor.
- `test/` — `node:test` suites covering sandbox escapes, Windows path semantics, CRLF preservation, atomic rollback, `mcp-stdio`, pure-file handshake, and Streamable HTTP.

## Submitting Changes

1. Run `npm test` and ensure all tests pass.
2. On macOS, if you edited `macos/Sources/`, run `npm run build:macos` and verify zero warnings/errors.
3. Ensure no personal paths, tokens, `.gemhud/` files, or build artifacts are staged.
