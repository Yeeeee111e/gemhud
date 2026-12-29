#!/usr/bin/env node
/**
 * Cross-platform global runtime installer:
 * - macOS / Linux: ~/.local/share/gemhud/runtime (and optional ~/.local/bin/gemhud shim)
 * - Windows: %LOCALAPPDATA%\gemhud\runtime
 *
 * Keeps the compiled zero-dependency MCP runtime under standard user data directories
 * (e.g. ~/.local/share/gemhud) instead of TCC-protected ~/Documents, and supports
 * dynamic multi-project switching via active-workspace.json without re-editing connectors.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcDist = path.join(repoRoot, "dist");
const srcPkg = path.join(repoRoot, "package.json");

if (!fs.existsSync(path.join(srcDist, "cli", "index.js"))) {
  console.error("[gemhud] Missing dist/cli/index.js. Run `npm run build` first.");
  process.exit(1);
}

function getGlobalDataDir() {
  if (process.platform === "win32") {
    const base =
      process.env.LOCALAPPDATA ||
      process.env.APPDATA ||
      path.win32.join(os.homedir(), "AppData", "Local");
    return path.win32.join(base, "gemhud");
  }
  const xdg = process.env.XDG_DATA_HOME;
  return xdg && xdg.trim() ? path.join(xdg, "gemhud") : path.join(os.homedir(), ".local", "share", "gemhud");
}

const dataDir = getGlobalDataDir();
const runtimeDir = path.join(dataDir, "runtime");
const destDist = path.join(runtimeDir, "dist");

fs.rmSync(destDist, { recursive: true, force: true });
fs.mkdirSync(runtimeDir, { recursive: true });
fs.cpSync(srcDist, destDist, { recursive: true });
fs.copyFileSync(srcPkg, path.join(runtimeDir, "package.json"));

const cliEntry = path.join(destDist, "cli", "index.js");

// Also install a convenient ~/.local/bin/gemhud shim on POSIX (does not touch ~/.zshrc)
if (process.platform !== "win32") {
  const localBin = path.join(os.homedir(), ".local", "bin");
  fs.mkdirSync(localBin, { recursive: true });
  const shimPath = path.join(localBin, "gemhud");
  const shim = `#!/bin/sh\nexec "${process.execPath}" "${cliEntry}" "$@"\n`;
  fs.writeFileSync(shimPath, shim, { mode: 0o755 });
  console.log(`[gemhud] CLI shim installed to: ${shimPath}`);
}

const dynamicCmd = `${process.execPath} ${cliEntry} mcp-stdio --mode slim`;
const pinnedCmd = `${process.execPath} ${cliEntry} mcp-stdio --root ${repoRoot} --mode slim`;

console.log(`[gemhud] Runtime installed to: ${runtimeDir}`);
console.log(`\n[Recommended — Dynamic multi-project Local MCP command (follows 'gemhud use <dir>')]`);
console.log(dynamicCmd);
console.log(`\n[Optional — Pinned single-project Local MCP command]`);
console.log(pinnedCmd);
console.log(`\n[Sandbox tip] Keep Gemini for Mac Sandbox settings on Default + check Folders in Task mode (Cmd+.).`);
console.log(`If macOS returns EPERM on a protected folder, prefer Custom Access for that folder over Full Access.`);
