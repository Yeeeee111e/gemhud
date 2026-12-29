#!/usr/bin/env node
/**
 * Cross-platform cloudflared installer (macOS arm64/amd64, Windows amd64/386, Linux arm64/amd64).
 * Zero brew / bash required. Downloads directly from Cloudflare's official GitHub releases.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";

function parseRootArg() {
  const idx = process.argv.indexOf("--root");
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  return process.cwd();
}

function getAssetSpec(platform, arch) {
  const base = "https://github.com/cloudflare/cloudflared/releases/latest/download";
  if (platform === "darwin" && arch === "arm64") {
    return { url: `${base}/cloudflared-darwin-arm64.tgz`, archive: "tgz", binName: "cloudflared" };
  }
  if (platform === "darwin" && arch === "x64") {
    return { url: `${base}/cloudflared-darwin-amd64.tgz`, archive: "tgz", binName: "cloudflared" };
  }
  if (platform === "win32" && arch === "x64") {
    return { url: `${base}/cloudflared-windows-amd64.exe`, archive: "none", binName: "cloudflared.exe" };
  }
  if (platform === "win32" && arch === "ia32") {
    return { url: `${base}/cloudflared-windows-386.exe`, archive: "none", binName: "cloudflared.exe" };
  }
  if (platform === "linux" && arch === "arm64") {
    return { url: `${base}/cloudflared-linux-arm64`, archive: "none", binName: "cloudflared" };
  }
  if (platform === "linux" && arch === "x64") {
    return { url: `${base}/cloudflared-linux-amd64`, archive: "none", binName: "cloudflared" };
  }
  throw new Error(`Unsupported platform/arch: ${platform}/${arch}`);
}

async function main() {
  const root = parseRootArg();
  const binDir = path.join(root, ".gemhud", "bin");
  fs.mkdirSync(binDir, { recursive: true });

  const spec = getAssetSpec(process.platform, process.arch);
  const destPath = path.join(binDir, spec.binName);

  if (fs.existsSync(destPath)) {
    console.log(`[gemhud] cloudflared already installed at: ${destPath}`);
    return;
  }

  console.log(`[gemhud] Downloading cloudflared from ${spec.url} ...`);
  const res = await fetch(spec.url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed: HTTP ${res.status} ${res.statusText}`);
  }

  if (spec.archive === "tgz") {
    const tmpTgz = path.join(binDir, "cloudflared.tgz");
    await pipeline(res.body, fs.createWriteStream(tmpTgz));
    const tar = spawnSync("tar", ["-xzf", tmpTgz, "-C", binDir], { stdio: "inherit" });
    fs.rmSync(tmpTgz, { force: true });
    if (tar.status !== 0) {
      throw new Error(`Failed to extract cloudflared.tgz (exit=${tar.status})`);
    }
  } else {
    await pipeline(res.body, fs.createWriteStream(destPath));
  }

  if (process.platform !== "win32") {
    fs.chmodSync(destPath, 0o755);
  }

  const check = spawnSync(destPath, ["--version"], { encoding: "utf8", windowsHide: true });
  if (check.status !== 0) {
    throw new Error(`Installed binary failed version check: ${check.stderr || check.stdout}`);
  }

  console.log(`[gemhud] Installed successfully: ${destPath}`);
  console.log(`[gemhud] Version: ${(check.stdout || check.stderr).trim()}`);
}

main().catch((err) => {
  console.error(`[gemhud] setup-cloudflared failed: ${err.message}`);
  process.exit(1);
});
