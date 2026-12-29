# GemHUD Delegation Rule (Antigravity)

Copy this file into your workspace rules (e.g., `.agent/rules/gemhud.md` or project `AGENTS.md`).

## Smart Task Triage

- **Keep in Primary IDE (Antigravity)**:
  - Architecture decisions, ambiguous product tradeoffs, and API contract design
  - Complex root-cause debugging requiring live interactive tools or rapid iteration
  - Final code review, security auditing, and release sign-off
- **Offload to Gemini Desktop/Web via `gemhud dispatch`**:
  - Multi-file scanning, codebase summarization, and repetitive refactors
  - Writing/expanding unit tests, docstrings, READMEs, and i18n copy
  - Well-scoped bug fixes with clear entry files and verification commands

## Standard Two-Step Folded Workflow

1. **Dispatch a slim ticket** (preferred on macOS/Windows Desktop with Connected folders):
   ```bash
   gemhud dispatch \
     --root . \
     --title "Short task title" \
     --prompt "Clear goal, constraints, and expected output" \
     --files "src/foo.ts,test/foo.test.ts" \
     --accept "All tests pass" \
     --verify "npm test" \
     --mode slim \
     --risk write
   ```
   - Use `--mode full` when handing off to Gemini Web DevMode (no Connected folders).
   - Use `--risk read` for analysis-only tasks, `--risk write` for code edits, `--risk verify` for test/check runs.
2. **Wait with zero token burn**:
   ```bash
   gemhud wait <task-id> --timeout-s 1800
   ```
   - Give the user the short handoff command (`@GemHUD pull #<task-id>` or `Option+Space` via GemHUD menu bar HUD).
3. **Inspect & verify the `<= 3 KiB` briefing**:
   - Check the compact JSON summary returned by `gemhud wait`.
   - Inspect exact changes with `gemhud diff <txId>` before approving.
   - If anything is off, restore cleanly in one command: `gemhud rollback <txId>`.
