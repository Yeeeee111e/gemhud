#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildStdioStartupCommand,
  getLocalMcpUrl,
  loadOrInitConfig,
  saveConfig,
} from "../core/config.js";
import {
  getActiveWorkspaceFilePath,
  getGlobalRuntimeDir,
  loadGlobalWorkspaceState,
  resolveEffectiveWorkspace,
  setActiveWorkspace,
} from "../core/globalState.js";
import { GemhudQueueEngine } from "../core/queue.js";
import type { RiskLevel, TaskMode } from "../core/types.js";
import { startHttpMcpServer } from "../mcp/server.js";
import { startStdioMcpServer } from "../mcp/stdio.js";
import {
  detectTailscaleStatus,
  probeHealthUrl,
  resolveCloudflaredBinary,
  startCloudflaredQuickTunnel,
} from "../tunnel/manager.js";

const __filename = fileURLToPath(import.meta.url);

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string[]>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "help";
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        const key = token.slice(2, eq);
        const val = token.slice(eq + 1);
        const arr = flags.get(key) ?? [];
        arr.push(val);
        flags.set(key, arr);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          const arr = flags.get(key) ?? [];
          arr.push(next);
          flags.set(key, arr);
          i++;
        } else {
          const arr = flags.get(key) ?? [];
          arr.push("true");
          flags.set(key, arr);
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return { command, positionals, flags };
}

function getFlag(parsed: ParsedArgs, key: string): string | undefined {
  return parsed.flags.get(key)?.[0];
}

function getFlags(parsed: ParsedArgs, key: string): string[] {
  return parsed.flags.get(key) ?? [];
}

function splitCsvFlags(parsed: ParsedArgs, key: string): string[] {
  const out: string[] = [];
  for (const val of getFlags(parsed, key)) {
    for (const part of val.split(",")) {
      const t = part.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

function resolvePreferredCliEntry(): string {
  const globalEntry = path.join(getGlobalRuntimeDir(), "dist", "cli", "index.js");
  return fs.existsSync(globalEntry) ? globalEntry : __filename;
}

function printHelp(): void {
  console.log(`GemHUD CLI v0.2.0 — Dual-mode MCP Bridge (Gemini for Mac stdio + Web Streamable HTTP)

Usage:
  gemhud <command> [options]

Commands:
  init [--root DIR] [--mode slim|full]     Initialize .gemhud/ config & show setup instructions
  use <dir>                                Switch active workspace (for dynamic mcp-stdio + HUD)
  workspaces                               Show active & recent workspaces
  config-stdio [--pinned] [--root DIR]     Print Startup Command (default: dynamic active workspace)
  mcp-stdio [--root DIR] [--mode slim]     Start zero-tunnel stdio MCP server (omitting --root follows 'gemhud use')
  serve [--root DIR] [--port N]            Start local Streamable HTTP MCP server & HUD SSE API (127.0.0.1 only)
  tunnel [--root DIR] [--port N]           Start local HTTP server + cloudflared Quick Tunnel & health check
  dispatch --title T --prompt P [opts]     Enqueue a task (auto-switches active workspace unless --no-switch)
      --files a.ts,b.ts                    Target entry files (comma-separated or repeatable)
      --keywords foo,bar                   Search hints for full-mode prepacking
      --accept "criterion"                 Acceptance criteria (repeatable)
      --verify "npm test"                  Optional allowlisted verification command
      --error-file path.log                Attach error log snippet from file
      --mode slim|full                     Override task mode
      --risk read|write|verify             Risk badge for HUD
      --no-switch                          Do not update active-workspace.json
  list [--root DIR]                        List tasks and statuses
  status [--root DIR]                      Show queue summary, token savings, and tunnel/tool status
  wait <task-id> [--timeout-s N]           Wait for completion (MCP submit OR pure-file report handshake)
  diff [txId|last] [--root DIR]            Show compact unified diff preview of a snapshot
  rollback [txId|last] [--root DIR]        Restore exact file state from snapshot
  health [--url URL]                       Check health of local or tunneled HTTP server
`);
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const explicitRoot = getFlag(parsed, "root");
  const workspaceRoot = resolveEffectiveWorkspace(explicitRoot);

  switch (parsed.command) {
    case "help":
    case "--help":
    case "-h": {
      printHelp();
      return;
    }

    case "use": {
      const target = parsed.positionals[0] ?? explicitRoot;
      if (!target) {
        throw new Error("use requires a workspace directory path.");
      }
      const next = setActiveWorkspace(target);
      console.log(`Active workspace switched to: ${next.activeWorkspace}`);
      console.log(`State file: ${getActiveWorkspaceFilePath()}`);
      console.log(
        `Reminder: In Gemini for Mac Task mode (Cmd+.), make sure Folders includes this workspace.`,
      );
      return;
    }

    case "workspaces": {
      const state = loadGlobalWorkspaceState();
      if (getFlag(parsed, "json")) {
        console.log(JSON.stringify(state, null, 2));
        return;
      }
      console.log(`Active workspace: ${state.activeWorkspace ?? "(none — falls back to cwd)"}`);
      console.log(`State file:       ${getActiveWorkspaceFilePath()}`);
      if (state.recentWorkspaces.length > 0) {
        console.log("Recent:");
        for (const p of state.recentWorkspaces) {
          const mark = p === state.activeWorkspace ? "*" : " ";
          console.log(`  ${mark} ${p}`);
        }
      }
      return;
    }

    case "init": {
      const modeFlag = getFlag(parsed, "mode");
      const defaultTaskMode: TaskMode | undefined =
        modeFlag === "slim" || modeFlag === "full" ? modeFlag : undefined;
      const cfg = loadOrInitConfig(workspaceRoot, {
        ...(defaultTaskMode ? { defaultTaskMode } : {}),
      });
      saveConfig(cfg);
      setActiveWorkspace(cfg.workspaceRoot);
      const startupCmd = buildStdioStartupCommand({
        cliEntryPath: resolvePreferredCliEntry(),
        defaultMode: cfg.defaultTaskMode,
      });
      console.log(`Initialized GemHUD in ${cfg.workspaceRoot}/.gemhud/`);
      console.log(`Active workspace set to: ${cfg.workspaceRoot}`);
      console.log(`\n[Mode A — Recommended for Gemini for Mac Task Mode (Dynamic Multi-Project)]`);
      console.log(`1. Open Gemini.app -> Customize -> Connectors -> + Add custom app -> Local MCP`);
      console.log(`2. Paste this Startup Command (follows 'gemhud use <dir>' automatically):`);
      console.log(`\n   ${startupCmd}\n`);
      console.log(`3. Recommended Sandbox settings: keep Default + check Folders in Task mode (Cmd+.).`);
      console.log(`   If macOS blocks a directory with EPERM, prefer Custom Access for that folder over Full Access.`);
      console.log(`\n[Mode B — Web / Windows Fallback (Streamable HTTP + cloudflared)]`);
      console.log(`   Local MCP URL: ${getLocalMcpUrl(cfg)}`);
      console.log(`   Start tunnel:  node ${__filename} tunnel --root ${cfg.workspaceRoot}`);
      return;
    }

    case "config-stdio": {
      const modeFlag = getFlag(parsed, "mode");
      const mode: TaskMode = modeFlag === "full" ? "full" : "slim";
      const pinned = Boolean(getFlag(parsed, "pinned"));
      const entry = resolvePreferredCliEntry();
      const cmd = buildStdioStartupCommand({
        cliEntryPath: entry,
        workspaceRoot: pinned ? workspaceRoot : undefined,
        defaultMode: mode,
      });
      if (getFlag(parsed, "json")) {
        console.log(
          JSON.stringify(
            {
              startupCommand: cmd,
              dynamic: !pinned,
              nodePath: process.execPath,
              cliEntryPath: entry,
              workspaceRoot: pinned ? workspaceRoot : null,
              defaultMode: mode,
              mcpServersSnippet: {
                gemhud: {
                  command: process.execPath,
                  args: pinned
                    ? [entry, "mcp-stdio", "--root", workspaceRoot, "--mode", mode]
                    : [entry, "mcp-stdio", "--mode", mode],
                },
              },
            },
            null,
            2,
          ),
        );
      } else {
        console.log(cmd);
      }
      return;
    }

    case "mcp-stdio": {
      const modeFlag = getFlag(parsed, "mode");
      const defaultMode: TaskMode = modeFlag === "full" ? "full" : "slim";
      // When --root is omitted, dynamically follows ~/.local/share/gemhud/active-workspace.json
      startStdioMcpServer({
        workspaceRoot: explicitRoot ? path.resolve(explicitRoot) : undefined,
        defaultMode,
      });
      return;
    }

    case "serve": {
      const portFlag = getFlag(parsed, "port");
      const port = portFlag ? Number(portFlag) : undefined;
      const modeFlag = getFlag(parsed, "mode");
      const defaultMode: TaskMode | undefined =
        modeFlag === "slim" || modeFlag === "full" ? modeFlag : undefined;
      const handle = await startHttpMcpServer({
        workspaceRoot,
        port,
        defaultMode,
      });
      console.log(`[gemhud] Streamable HTTP MCP listening on http://${handle.host}:${handle.port}`);
      console.log(`[gemhud] Active workspace:   ${workspaceRoot}`);
      console.log(`[gemhud] Local MCP endpoint: ${handle.localMcpUrl}`);
      console.log(`[gemhud] Health check:       http://${handle.host}:${handle.port}/health`);
      console.log(`[gemhud] HUD SSE events:     http://${handle.host}:${handle.port}/api/events`);

      const shutdown = async () => {
        console.log("\n[gemhud] Shutting down...");
        await handle.close();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
      return;
    }

    case "tunnel": {
      const portFlag = getFlag(parsed, "port");
      const port = portFlag ? Number(portFlag) : undefined;
      const handle = await startHttpMcpServer({ workspaceRoot, port, defaultMode: "full" });
      console.log(`[gemhud] Local HTTP ready at http://${handle.host}:${handle.port}`);
      console.log("[gemhud] Starting cloudflared Quick Tunnel...");
      try {
        const tunnel = await startCloudflaredQuickTunnel({
          workspaceRoot,
          localPort: handle.port,
          token: handle.token,
        });
        const healthy = await probeHealthUrl(tunnel.publicUrl, 10_000);
        console.log(`\n[gemhud] Tunnel ready! Health check: ${healthy ? "PASS" : "PENDING (retry in a few seconds)"}`);
        console.log(`[gemhud] Public MCP URL (paste into Gemini Web DevMode):`);
        console.log(`\n   ${tunnel.mcpUrl}\n`);
        console.log(`[gemhud] Press Ctrl+C to stop both tunnel and local server.`);

        const shutdown = async () => {
          console.log("\n[gemhud] Stopping tunnel and HTTP server...");
          tunnel.stop();
          await handle.close();
          process.exit(0);
        };
        process.on("SIGINT", () => void shutdown());
        process.on("SIGTERM", () => void shutdown());
      } catch (err) {
        await handle.close();
        throw err;
      }
      return;
    }

    case "dispatch": {
      const title = getFlag(parsed, "title") ?? parsed.positionals[0];
      const prompt = getFlag(parsed, "prompt") ?? parsed.positionals[1];
      if (!title || !prompt) {
        throw new Error("dispatch requires --title <title> and --prompt <prompt>.");
      }
      const noSwitch = Boolean(getFlag(parsed, "no-switch"));
      if (!noSwitch) {
        setActiveWorkspace(workspaceRoot);
      }
      const modeFlag = getFlag(parsed, "mode");
      const mode: TaskMode | undefined =
        modeFlag === "slim" || modeFlag === "full" ? modeFlag : undefined;
      const riskFlag = getFlag(parsed, "risk");
      const risk: RiskLevel | undefined =
        riskFlag === "read" || riskFlag === "write" || riskFlag === "verify" ? riskFlag : undefined;
      const errorFile = getFlag(parsed, "error-file");
      const errorLog = errorFile ? fs.readFileSync(path.resolve(errorFile), "utf8") : undefined;

      const engine = new GemhudQueueEngine(workspaceRoot);
      const task = engine.dispatchTask({
        title,
        prompt,
        mode,
        risk,
        files: splitCsvFlags(parsed, "files"),
        keywords: splitCsvFlags(parsed, "keywords"),
        acceptance: getFlags(parsed, "accept"),
        verifyCommand: getFlag(parsed, "verify"),
        errorLog,
      });

      if (getFlag(parsed, "json")) {
        console.log(JSON.stringify(task, null, 2));
      } else {
        console.log(`Dispatched task: ${task.id}`);
        console.log(`  Workspace:   ${workspaceRoot}${noSwitch ? "" : " (set active)"}`);
        console.log(`  Title:       ${task.title}`);
        console.log(`  Mode:        ${task.mode}`);
        console.log(`  Risk:        ${task.risk}`);
        console.log(`  Ticket:      ${task.ticketPath}`);
        console.log(`  Report path: ${task.reportPath}`);
        console.log(`  Est. tokens: ~${task.estimatedTokensSaved}`);
        console.log(`\nHandoff prompt (copy to Gemini):`);
        console.log(`  @GemHUD pull #${task.id}`);
        console.log(`Reminder: Ensure Gemini Task Folders includes ${workspaceRoot}`);
      }
      return;
    }

    case "list": {
      const engine = new GemhudQueueEngine(workspaceRoot);
      const tasks = engine.listTasks();
      if (getFlag(parsed, "json")) {
        console.log(JSON.stringify(tasks, null, 2));
        return;
      }
      if (tasks.length === 0) {
        console.log("No tasks in queue.");
        return;
      }
      for (const t of tasks) {
        console.log(
          `${t.id.padEnd(12)} ${t.status.padEnd(12)} [${t.mode}/${t.risk}] ${t.title}${t.txId ? ` (${t.txId})` : ""}`,
        );
      }
      return;
    }

    case "status": {
      const cfg = loadOrInitConfig(workspaceRoot);
      const gs = loadGlobalWorkspaceState();
      const engine = new GemhudQueueEngine(workspaceRoot);
      const tasks = engine.listTasks();
      const metrics = engine.getMetrics();
      const snapshots = engine.listSnapshots();
      const cfBin = resolveCloudflaredBinary(workspaceRoot);
      const ts = detectTailscaleStatus();

      const counts: Record<string, number> = {};
      for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;

      const summary = {
        workspaceRoot: cfg.workspaceRoot,
        activeWorkspace: gs.activeWorkspace,
        defaultTaskMode: cfg.defaultTaskMode,
        queueCounts: counts,
        metrics,
        snapshotCount: snapshots.length,
        latestTxId: snapshots[0]?.txId ?? null,
        cloudflared: cfBin ?? "not installed",
        tailscale: ts.installed ? ts.dnsName ?? "installed" : "not installed",
        tunnel: cfg.tunnel ?? null,
      };
      if (getFlag(parsed, "json")) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(`GemHUD Status (${cfg.workspaceRoot})`);
        console.log(`  Active global:    ${gs.activeWorkspace ?? "(none)"}`);
        console.log(`  Default mode:     ${cfg.defaultTaskMode}`);
        console.log(`  Tasks:            ${JSON.stringify(counts)}`);
        console.log(`  Tokens saved est: ~${metrics.totalEstimatedTokensSaved}`);
        console.log(`  Bytes offloaded:  ${metrics.totalContextBytesOffloaded} B`);
        console.log(`  Snapshots:        ${snapshots.length}${snapshots[0] ? ` (latest: ${snapshots[0].txId})` : ""}`);
        console.log(`  cloudflared:      ${summary.cloudflared}`);
        console.log(`  tailscale:        ${summary.tailscale}`);
        if (cfg.tunnel) {
          console.log(`  Active tunnel:    ${cfg.tunnel.mcpUrl}`);
        }
      }
      return;
    }

    case "wait": {
      const taskId = parsed.positionals[0];
      if (!taskId) throw new Error("wait requires <task-id>.");
      const timeoutS = Number(getFlag(parsed, "timeout-s") ?? "1800");
      const engine = new GemhudQueueEngine(workspaceRoot);
      const task = await engine.waitForTask(taskId, timeoutS * 1000);
      if (task.compactReport) {
        console.log(JSON.stringify(task.compactReport));
      } else {
        console.log(JSON.stringify({ id: task.id, status: task.status, txId: task.txId }));
      }
      return;
    }

    case "diff": {
      const txId = parsed.positionals[0] ?? "last";
      const engine = new GemhudQueueEngine(workspaceRoot);
      console.log(engine.getDiff(txId));
      return;
    }

    case "rollback": {
      const txId = parsed.positionals[0] ?? "last";
      const engine = new GemhudQueueEngine(workspaceRoot);
      const res = engine.rollback(txId);
      console.log(`Rolled back ${res.manifest.txId}`);
      if (res.restored.length > 0) console.log(`  Restored: ${res.restored.join(", ")}`);
      if (res.deleted.length > 0) console.log(`  Removed:  ${res.deleted.join(", ")}`);
      return;
    }

    case "health": {
      const cfg = loadOrInitConfig(workspaceRoot);
      const target = getFlag(parsed, "url") ?? `http://${cfg.host}:${cfg.port}`;
      const ok = await probeHealthUrl(target, 5000);
      console.log(`${target}/health -> ${ok ? "OK" : "UNREACHABLE"}`);
      if (!ok) process.exitCode = 1;
      return;
    }

    default: {
      throw new Error(`Unknown command: ${parsed.command}. Run 'gemhud help'.`);
    }
  }
}

main().catch((err) => {
  console.error(`[gemhud] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
