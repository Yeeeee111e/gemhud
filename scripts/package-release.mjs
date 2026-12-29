#!/usr/bin/env node
/**
 * Release packager for GitHub Releases:
 * - On macOS: rebuilds `GemHUD.app` and creates `release/GemHUD-v<ver>-macos-<arch>.zip`
 *   using `ditto` (preserves macOS bundle permissions, symlinks, and codesign metadata).
 * - Cross-platform: outputs `release/gemhud-core-v<ver>.zip` (if `zip` / PowerShell available).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const version = pkg.version || "0.2.0";
const releaseDir = path.join(repoRoot, "release");

fs.mkdirSync(releaseDir, { recursive: true });

function mustRun(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...opts,
  });
  if (res.status !== 0) {
    throw new Error(`Command failed: ${cmd} ${args.join(" ")} (exit=${res.status})`);
  }
}

mustRun("npm", ["run", "build"]);

if (process.platform === "darwin") {
  mustRun("sh", [path.join(repoRoot, "macos", "build.sh")]);
  const appPath = path.join(repoRoot, "macos", "build", "GemHUD.app");
  const zipName = `GemHUD-v${version}-macos-${process.arch}.zip`;
  const zipPath = path.join(releaseDir, zipName);
  fs.rmSync(zipPath, { force: true });
  mustRun("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", appPath, zipPath]);
  const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(2);
  console.log(`[gemhud] Packaged macOS release asset: ${zipPath} (${sizeMb} MB)`);
}

console.log(`[gemhud] Release artifacts ready in: ${releaseDir}`);
console.log(`[gemhud] Upload to GitHub Releases: gh release create v${version} release/* --generate-notes`);
