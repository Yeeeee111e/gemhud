import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getGemhudDir, loadOrInitConfig, saveConfig } from "../core/config.js";

const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export interface TunnelHandle {
  provider: "cloudflared";
  publicUrl: string;
  mcpUrl: string;
  process: ChildProcess;
  stop: () => void;
}

export function resolveCloudflaredBinary(workspaceRoot: string): string | null {
  const cfg = loadOrInitConfig(workspaceRoot);
  const exe = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const candidates: string[] = [];

  if (cfg.cloudflaredPath) candidates.push(cfg.cloudflaredPath);
  candidates.push(path.join(getGemhudDir(workspaceRoot), "bin", exe));
  candidates.push(path.join(process.cwd(), ".bin", exe));

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  // Fallback to PATH lookup (cross-platform)
  const probe = spawnSync(exe, ["--version"], { stdio: "ignore", windowsHide: true });
  if (probe.status === 0) return exe;
  return null;
}

export function detectTailscaleStatus(): { installed: boolean; bin?: string; dnsName?: string } {
  const bin =
    process.platform === "darwin" && fs.existsSync("/usr/local/bin/tailscale")
      ? "/usr/local/bin/tailscale"
      : "tailscale";
  const res = spawnSync(bin, ["status", "--json"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 4000,
  });
  if (res.status !== 0 || !res.stdout) {
    return { installed: false };
  }
  try {
    const parsed = JSON.parse(res.stdout) as { Self?: { DNSName?: string } };
    const dnsName = parsed.Self?.DNSName?.replace(/\.$/, "");
    return { installed: true, bin, dnsName };
  } catch {
    return { installed: true, bin };
  }
}

export async function probeHealthUrl(baseUrl: string, timeoutMs = 8000): Promise<boolean> {
  const healthUrl = `${baseUrl.replace(/\/$/, "")}/health`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(healthUrl, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function startCloudflaredQuickTunnel(options: {
  workspaceRoot: string;
  localPort: number;
  token: string;
  onLog?: (line: string) => void;
  timeoutMs?: number;
}): Promise<TunnelHandle> {
  const bin = resolveCloudflaredBinary(options.workspaceRoot);
  if (!bin) {
    throw new Error(
      "cloudflared binary not found. Run `npm run setup:cloudflared` (cross-platform Node installer) or install cloudflared into PATH.",
    );
  }

  const targetUrl = `http://127.0.0.1:${options.localPort}`;
  const child = spawn(bin, ["tunnel", "--no-autoupdate", "--url", targetUrl], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const timeoutMs = options.timeoutMs ?? 25_000;

  const publicUrl = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const recent: string[] = [];

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(
        new Error(
          `Timed out waiting for trycloudflare.com URL after ${timeoutMs}ms.\nRecent logs:\n${recent.slice(-8).join("\n")}`,
        ),
      );
    }, timeoutMs);

    const handleChunk = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        recent.push(line);
        if (recent.length > 30) recent.shift();
        options.onLog?.(line);
        const m = line.match(TRY_CLOUDFLARE_RE);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m[0]);
        }
      }
    };

    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`cloudflared exited early (code=${code}).\n${recent.slice(-8).join("\n")}`));
    });
  });

  const mcpUrl = `${publicUrl}/mcp/${options.token}`;
  const cfg = loadOrInitConfig(options.workspaceRoot);
  cfg.tunnel = {
    provider: "cloudflared",
    publicUrl,
    mcpUrl,
    startedAt: new Date().toISOString(),
  };
  saveConfig(cfg);

  const stop = () => {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    try {
      const latestCfg = loadOrInitConfig(options.workspaceRoot);
      delete latestCfg.tunnel;
      saveConfig(latestCfg);
    } catch {
      // ignore
    }
  };

  return {
    provider: "cloudflared",
    publicUrl,
    mcpUrl,
    process: child,
    stop,
  };
}
