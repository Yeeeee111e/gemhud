import { spawn } from "node:child_process";
import type { GemhudConfig } from "./types.js";

export interface VerifyResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  outputTail: string;
  blockedReason?: string;
}

export function isVerifyCommandAllowed(
  command: string,
  cfg: GemhudConfig,
): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  // Disallow command chaining / shell injection separators
  if (/[;&|`$<>]/.test(trimmed) || trimmed.includes("\n") || trimmed.includes("\r")) {
    return false;
  }
  return cfg.allowedVerifyCommands.some((prefix) => {
    const p = prefix.trim();
    return trimmed === p || trimmed.startsWith(`${p} `);
  });
}

function tailUtf8(text: string, maxBytes = 1200): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text.trim();
  return "...\n" + buf.subarray(buf.length - maxBytes).toString("utf8").trim();
}

export async function runVerificationCommand(options: {
  workspaceRoot: string;
  command: string;
  config: GemhudConfig;
  timeoutMs?: number;
  bypassAllowlist?: boolean;
}): Promise<VerifyResult> {
  const { workspaceRoot, command, config, timeoutMs = 60_000, bypassAllowlist = false } = options;
  const trimmed = command.trim();

  if (!bypassAllowlist && !isVerifyCommandAllowed(trimmed, config)) {
    return {
      command: trimmed,
      ok: false,
      exitCode: null,
      durationMs: 0,
      outputTail: "",
      blockedReason:
        "Command is not in allowedVerifyCommands or contains shell metacharacters. Configure .gemhud/config.json to allow it.",
    };
  }

  const startedAt = Date.now();
  return new Promise<VerifyResult>((resolve) => {
    const child = spawn(trimmed, {
      cwd: workspaceRoot,
      shell: true,
      windowsHide: true,
      env: process.env,
    });

    const chunks: Buffer[] = [];
    let total = 0;
    const maxCapture = 64 * 1024;
    const push = (chunk: Buffer) => {
      if (total >= maxCapture) return;
      const keep = chunk.subarray(0, maxCapture - total);
      chunks.push(keep);
      total += keep.length;
    };

    child.stdout?.on("data", (d: Buffer) => push(d));
    child.stderr?.on("data", (d: Buffer) => push(d));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    }, timeoutMs);
    timer.unref();

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        command: trimmed,
        ok: false,
        exitCode: null,
        durationMs: Date.now() - startedAt,
        outputTail: tailUtf8(err.message),
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString("utf8");
      resolve({
        command: trimmed,
        ok: !timedOut && code === 0,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        outputTail: timedOut
          ? `[TIMEOUT after ${timeoutMs}ms]\n${tailUtf8(output)}`
          : tailUtf8(output),
      });
    });
  });
}
