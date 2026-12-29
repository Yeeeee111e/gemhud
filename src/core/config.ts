import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { GemhudConfig, TaskMode } from "./types.js";

export const GEMHUD_DIR_NAME = ".gemhud";
export const CONFIG_FILE_NAME = "config.json";
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 43120;
export const DEFAULT_MAX_BUNDLE_BYTES = 64 * 1024;

export function getGemhudDir(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), GEMHUD_DIR_NAME);
}

export function getConfigPath(workspaceRoot: string): string {
  return path.join(getGemhudDir(workspaceRoot), CONFIG_FILE_NAME);
}

export function generateToken(): string {
  return crypto.randomBytes(16).toString("hex");
}

export function createDefaultConfig(
  workspaceRoot: string,
  overrides: Partial<GemhudConfig> = {},
): GemhudConfig {
  const absRoot = path.resolve(workspaceRoot);
  return {
    version: 1,
    workspaceRoot: absRoot,
    host: overrides.host ?? DEFAULT_HOST,
    port: overrides.port ?? DEFAULT_PORT,
    token: overrides.token ?? generateToken(),
    allowedVerifyCommands: overrides.allowedVerifyCommands ?? [
      "npm test",
      "npm run test",
      "npm run build",
      "npm run lint",
      "node --test",
      "pnpm test",
      "yarn test",
      "pytest",
    ],
    defaultTaskMode: overrides.defaultTaskMode ?? "slim",
    maxBundleBytes: overrides.maxBundleBytes ?? DEFAULT_MAX_BUNDLE_BYTES,
    cloudflaredPath: overrides.cloudflaredPath,
    tunnel: overrides.tunnel,
  };
}

export function ensureGemhudDirs(workspaceRoot: string): string {
  const dir = getGemhudDir(workspaceRoot);
  const subdirs = ["tasks", "reports", "snapshots", "bin", "logs"];
  fs.mkdirSync(dir, { recursive: true });
  for (const sub of subdirs) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  return dir;
}

export function ensureGitignoreEntry(workspaceRoot: string): void {
  const gitignorePath = path.join(path.resolve(workspaceRoot), ".gitignore");
  if (!fs.existsSync(gitignorePath)) return;
  try {
    const content = fs.readFileSync(gitignorePath, "utf8");
    const lines = content.split(/\r?\n/);
    if (lines.some((l) => l.trim() === ".gemhud" || l.trim() === ".gemhud/")) {
      return;
    }
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    const prefix = content.length > 0 && !content.endsWith("\n") ? eol : "";
    fs.writeFileSync(gitignorePath, `${content}${prefix}.gemhud/${eol}`, "utf8");
  } catch {
    // Non-fatal: workspace might be read-only .gitignore
  }
}

export function loadOrInitConfig(
  workspaceRoot: string,
  overrides: Partial<GemhudConfig> = {},
): GemhudConfig {
  const absRoot = path.resolve(workspaceRoot);
  ensureGemhudDirs(absRoot);
  const cfgPath = getConfigPath(absRoot);

  let cfg: GemhudConfig;
  if (fs.existsSync(cfgPath)) {
    const raw = fs.readFileSync(cfgPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<GemhudConfig>;
    cfg = createDefaultConfig(absRoot, {
      ...parsed,
      ...overrides,
      workspaceRoot: absRoot,
    });
  } else {
    cfg = createDefaultConfig(absRoot, overrides);
    saveConfig(cfg);
    ensureGitignoreEntry(absRoot);
  }
  return cfg;
}

export function saveConfig(cfg: GemhudConfig): void {
  ensureGemhudDirs(cfg.workspaceRoot);
  const cfgPath = getConfigPath(cfg.workspaceRoot);
  const tmpPath = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, cfgPath);
}

export function getLocalMcpUrl(cfg: GemhudConfig): string {
  return `http://${cfg.host}:${cfg.port}/mcp/${cfg.token}`;
}

export function shellQuotePosix(arg: string): string {
  if (/^[a-zA-Z0-9_./:=+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function shellQuoteWindows(arg: string): string {
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

/**
 * Generates an absolute-path startup command safe for non-interactive `/bin/sh -c`
 * (used by Gemini for Mac Local Custom MCP) as well as Windows CMD/PowerShell.
 */
export function buildStdioStartupCommand(options: {
  nodePath?: string;
  cliEntryPath: string;
  workspaceRoot?: string;
  defaultMode?: TaskMode;
  platform?: NodeJS.Platform;
}): string {
  const plat = options.platform ?? process.platform;
  const nodeExec = path.resolve(options.nodePath ?? process.execPath);
  const entry = path.resolve(options.cliEntryPath);
  const args = [nodeExec, entry, "mcp-stdio"];
  if (options.workspaceRoot) {
    args.push("--root", path.resolve(options.workspaceRoot));
  }
  if (options.defaultMode) {
    args.push("--mode", options.defaultMode);
  }
  if (plat === "win32") {
    return args.map(shellQuoteWindows).join(" ");
  }
  return args.map(shellQuotePosix).join(" ");
}
