# GemHUD Delegation Section (Codex CLI — append to `AGENTS.md`)

Offload well-scoped, high-context subtasks (multi-file reads, repetitive refactors, unit test suites, documentation) to Gemini Desktop/Web via `gemhud` instead of burning Codex context quota.

## Triage

- **Keep in Codex**: architecture decisions, critical-path debugging, final acceptance review.
- **Delegate via `gemhud`**: clearly bounded edits, search/summary sweeps, test coverage expansion, docs.

## Commands

```bash
# 1. Dispatch (slim ticket for Connected folders; --mode full for remote web)
gemhud dispatch --root . --title "<title>" --prompt "<spec>" --files "path/a,path/b" --accept "<criterion>" --mode slim --risk write

# 2. Wait silently until <= 3 KiB JSON report arrives (MCP submit or file handshake)
gemhud wait <task-id>

# 3. Verify diff (or rollback instantaneously)
gemhud diff <txId>
gemhud rollback <txId>
```

Never bypass workspace sandbox rules or edit `.gemhud/config.json` / `.gemhud/snapshots/` directly.
