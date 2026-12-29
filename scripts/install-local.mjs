#!/usr/bin/env node
/**
 * One-command cross-platform local installer for GemHUD:
 * 1. Compiles TypeScript (src/ -> dist/)
 * 2. Installs zero-dependency runtime into ~/.local/share/gemhud/runtime
 *    (Windows: %LOCALAPPDATA%\gemhud\runtime) + POSIX ~/.local/bin/gemhud shim
 * 3. On macOS with Command Line Tools (`swiftc`), compiles macos/build/GemHUD.app
 * 4. Prints the ready-to-paste absolute-path Local MCP command for Gemini Desktop
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...opts,
  });
  return res.status === 0;
}

console.log("[gemhud] 1/3 Building TypeScript core...");
if (!run("npm", ["run", "build"])) {
  console.error("[gemhud] TypeScript build failed.");
  process.exit(1);
}

console.log("\n[gemhud] 2/3 Installing global runtime & CLI shim...");
if (!run(process.execPath, [path.join(repoRoot, "scripts", "install-runtime.mjs")])) {
  console.error("[gemhud] Runtime installation failed.");
  process.exit(1);
}

if (process.platform === "darwin") {
  console.log("\n[gemhud] 3/3 Checking swiftc for native macOS Floating HUD...");
  const swiftCheck = spawnSync("swiftc", ["--version"], { stdio: "ignore" });
  if (swiftCheck.status === 0) {
    if (run("sh", [path.join(repoRoot, "macos", "build.sh")])) {
      console.log(`[gemhud] Launch HUD anytime with: open "${path.join(repoRoot, "macos", "build", "GemHUD.app")}"`);
    } else {
      console.warn("[gemhud] Warning: GemHUD.app build failed; CLI & MCP runtime are still ready.");
    }
  } else {
    console.log("[gemhud] swiftc not found (install Xcode Command Line Tools via `xcode-select --install` to build GemHUD.app).");
  }
} else {
  console.log("\n[gemhud] 3/3 Non-macOS platform detected: skipping Swift menu bar HUD build.");
  console.log("[gemhud] Core CLI, Streamable HTTP MCP, pure-file handshake, and cloudflared scripts are ready.");
}

console.log("\n[gemhud] All done! Copy the dynamic Local MCP command printed above into Gemini Desktop.");
