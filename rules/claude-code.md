# GemHUD Delegation Section (Claude Code — append to `CLAUDE.md`)

When a subtask is well-scoped and repetitive (batch refactors, unit tests, cross-file analysis, docs/i18n), offload it to Gemini Desktop/Web via **GemHUD** to save primary Claude Code quota.

## Decision Rule

- **Handle directly in Claude Code**: architecture design, subtle multi-system debugging, final verification.
- **Delegate via `gemhud`**: well-specified multi-file edits, test generation, documentation, boilerplate scaffolding.

## Workflow

1. Enqueue task (defaults to `slim` ticket mode for Connected folders):
   ```bash
   gemhud dispatch --root . --title "<title>" --prompt "<details>" --files "<csv>" --verify "<allowlisted cmd>" --mode slim --risk write
   ```
   Switch to `--mode full` when targeting Gemini Web over Streamable HTTP.
2. Prompt user to press `Option+Space` (GemHUD HUD) or paste `@GemHUD pull #<task-id>` in Gemini Task mode.
3. Block cheaply with zero token polling:
   ```bash
   gemhud wait <task-id>
   ```
4. Review the compact `<= 3 KiB` JSON report, run `gemhud diff <txId>`, and use `gemhud rollback <txId>` if the change should be reverted.
