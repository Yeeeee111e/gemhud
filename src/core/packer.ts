import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveSafePath } from "./sandbox.js";
import type { PackedFileSnippet, TaskRecord } from "./types.js";

const IGNORED_DIRS = new Set([
  ".git",
  ".gemhud",
  ".bin",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  "__pycache__",
  ".venv",
  "venv",
  ".DS_Store",
]);

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".dmg",
  ".exe",
  ".dll",
  ".dylib",
  ".so",
  ".wasm",
  ".mp3",
  ".mp4",
  ".mov",
  ".woff",
  ".woff2",
  ".ttf",
  ".sqlite",
  ".db",
]);

export function estimateTokensFromBytes(bytes: number): number {
  if (bytes <= 0) return 0;
  // Conservative mixed code/English/CJK estimate
  return Math.ceil(bytes / 3.8);
}

function hasRipgrep(): boolean {
  const res = spawnSync("rg", ["--version"], { stdio: "ignore" });
  return res.status === 0;
}

function loadBasicGitignoreNames(workspaceRoot: string): Set<string> {
  const names = new Set<string>();
  const gi = path.join(workspaceRoot, ".gitignore");
  if (!fs.existsSync(gi)) return names;
  try {
    const raw = fs.readFileSync(gi, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#") || t.startsWith("!")) continue;
      if (/^[a-zA-Z0-9._-]+\/?$/.test(t)) {
        names.add(t.replace(/\/$/, ""));
      }
    }
  } catch {
    // ignore
  }
  return names;
}

export function buildDirectoryTree(
  workspaceRoot: string,
  maxDepth = 3,
  maxEntries = 120,
): string {
  const absRoot = path.resolve(workspaceRoot);
  const ignored = new Set([...IGNORED_DIRS, ...loadBasicGitignoreNames(absRoot)]);
  const lines: string[] = [];

  function walk(dir: string, depth: number, prefix: string): void {
    if (lines.length >= maxEntries || depth > maxDepth) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const item of items) {
      if (lines.length >= maxEntries) {
        lines.push(`${prefix}... (truncated)`);
        return;
      }
      if (ignored.has(item.name)) continue;
      if (item.isDirectory()) {
        lines.push(`${prefix}${item.name}/`);
        walk(path.join(dir, item.name), depth + 1, prefix + "  ");
      } else {
        lines.push(`${prefix}${item.name}`);
      }
    }
  }

  walk(absRoot, 1, "");
  return lines.join("\n");
}

function isProbablyBinary(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 512);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function searchKeywords(
  workspaceRoot: string,
  keywords: string[],
  maxMatches = 40,
): Array<{ path: string; line: number; text: string }> {
  const cleanKeywords = keywords.map((k) => k.trim()).filter(Boolean);
  if (cleanKeywords.length === 0) return [];

  if (hasRipgrep()) {
    const args = [
      "--no-heading",
      "--line-number",
      "--color",
      "never",
      "--max-count",
      "8",
      "--glob",
      "!.gemhud/**",
      "--glob",
      "!.git/**",
      "--glob",
      "!node_modules/**",
      "--glob",
      "!dist/**",
      "-F",
    ];
    for (const kw of cleanKeywords) {
      args.push("-e", kw);
    }
    args.push(".");
    const res = spawnSync("rg", args, {
      cwd: workspaceRoot,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });
    if (res.status === 0 && res.stdout) {
      const hits: Array<{ path: string; line: number; text: string }> = [];
      for (const line of res.stdout.split(/\r?\n/)) {
        if (!line) continue;
        const m = line.match(/^(.*?):(\d+):(.*)$/);
        if (!m) continue;
        hits.push({
          path: (m[1] ?? "").replace(/^\.\//, "").replace(/\\/g, "/"),
          line: Number(m[2] ?? "0"),
          text: (m[3] ?? "").slice(0, 180),
        });
        if (hits.length >= maxMatches) break;
      }
      return hits;
    }
  }

  // Pure Node fallback (works on Windows/macOS without rg)
  const absRoot = path.resolve(workspaceRoot);
  const ignored = new Set([...IGNORED_DIRS, ...loadBasicGitignoreNames(absRoot)]);
  const lowerKws = cleanKeywords.map((k) => k.toLowerCase());
  const hits: Array<{ path: string; line: number; text: string }> = [];

  function walk(dir: string): void {
    if (hits.length >= maxMatches) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (hits.length >= maxMatches) return;
      if (ignored.has(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full);
        continue;
      }
      if (BINARY_EXTS.has(path.extname(item.name).toLowerCase())) continue;
      let buf: Buffer;
      try {
        const st = fs.statSync(full);
        if (st.size > 512 * 1024) continue;
        buf = fs.readFileSync(full);
      } catch {
        continue;
      }
      if (isProbablyBinary(buf)) continue;
      const rel = path.relative(absRoot, full).replace(/\\/g, "/");
      const lines = buf.toString("utf8").split(/\r?\n/);
      let fileHits = 0;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i] ?? "";
        const ll = l.toLowerCase();
        if (lowerKws.some((k) => ll.includes(k))) {
          hits.push({ path: rel, line: i + 1, text: l.slice(0, 180) });
          fileHits++;
          if (hits.length >= maxMatches || fileHits >= 8) break;
        }
      }
    }
  }

  walk(absRoot);
  return hits;
}

/**
 * Estimates context bytes that Gemini will read directly in Connected-folders slim mode
 * (for honest token-savings accounting).
 */
export function measureReferencedBytes(workspaceRoot: string, relPaths: string[]): number {
  let total = 0;
  for (const rel of relPaths) {
    try {
      const safe = resolveSafePath(workspaceRoot, rel);
      if (fs.existsSync(safe.absPath) && fs.statSync(safe.absPath).isFile()) {
        total += fs.statSync(safe.absPath).size;
      }
    } catch {
      // Skip invalid/sensitive paths
    }
  }
  return total;
}

export function packTaskContext(
  workspaceRoot: string,
  task: TaskRecord,
  maxBundleBytes: number,
): {
  tree: string;
  files: PackedFileSnippet[];
  matches: Array<{ path: string; line: number; text: string }>;
  totalBytes: number;
  truncated: boolean;
} {
  let remaining = Math.max(4096, maxBundleBytes);
  let truncated = false;

  const treeRaw = buildDirectoryTree(workspaceRoot, 3, 120);
  const treeBytes = Buffer.byteLength(treeRaw, "utf8");
  const tree = treeBytes > remaining * 0.25 ? treeRaw.slice(0, Math.floor(remaining * 0.25)) + "\n..." : treeRaw;
  remaining -= Buffer.byteLength(tree, "utf8");

  const files: PackedFileSnippet[] = [];
  for (const rel of task.files) {
    if (remaining <= 256) {
      truncated = true;
      break;
    }
    try {
      const safe = resolveSafePath(workspaceRoot, rel);
      if (!fs.existsSync(safe.absPath) || !fs.statSync(safe.absPath).isFile()) continue;
      if (BINARY_EXTS.has(path.extname(safe.absPath).toLowerCase())) continue;
      const buf = fs.readFileSync(safe.absPath);
      if (isProbablyBinary(buf)) continue;
      const perFileCap = Math.min(remaining, Math.max(4096, Math.floor(maxBundleBytes * 0.45)));
      let content = buf.toString("utf8");
      let fileTrunc = false;
      if (Buffer.byteLength(content, "utf8") > perFileCap) {
        content = buf.subarray(0, perFileCap).toString("utf8") + "\n... [truncated by GemHUD budget]";
        fileTrunc = true;
        truncated = true;
      }
      const bytes = Buffer.byteLength(content, "utf8");
      files.push({ path: safe.relPosix, bytes, truncated: fileTrunc, content });
      remaining -= bytes;
    } catch {
      // Skip blocked/missing files cleanly
    }
  }

  const matches = searchKeywords(workspaceRoot, task.keywords, 35);
  const matchBytes = Buffer.byteLength(JSON.stringify(matches), "utf8");
  const totalBytes = Math.max(0, maxBundleBytes - remaining) + matchBytes;

  return { tree, files, matches, totalBytes, truncated };
}

/**
 * Generates a concise "Slim Ticket" markdown file (`.gemhud/tasks/<id>.md`)
 * tailored for Gemini for Mac Task mode with Connected folders enabled.
 */
export function renderSlimTicketMarkdown(workspaceRoot: string, task: TaskRecord): string {
  const absRoot = path.resolve(workspaceRoot);
  const lines: string[] = [
    `# GemHUD Task Ticket: \`${task.id}\``,
    "",
    `- **Title**: ${task.title}`,
    `- **Mode**: \`${task.mode}\` (read files directly from connected folder instead of bloating MCP payloads)`,
    `- **Risk**: \`${task.risk}\``,
    `- **Workspace Root**: \`${absRoot}\``,
    `- **Report Output Path**: \`${task.reportPath}\` (<= 3 KiB compact JSON)`,
    "",
    "## Objective",
    task.prompt,
    "",
  ];

  if (task.files.length > 0) {
    lines.push("## Target Entry Files");
    for (const f of task.files) {
      lines.push(`- \`${f}\``);
    }
    lines.push("");
  }

  if (task.keywords.length > 0) {
    lines.push("## Search Hints");
    lines.push(task.keywords.map((k) => `\`${k}\``).join(", "));
    lines.push("");
  }

  if (task.errorLog) {
    lines.push("## Error Context", "```text", task.errorLog.trim(), "```", "");
  }

  if (task.acceptance.length > 0) {
    lines.push("## Acceptance Criteria");
    for (const a of task.acceptance) {
      lines.push(`- [ ] ${a}`);
    }
    lines.push("");
  }

  if (task.verifyCommand) {
    lines.push("## Verification Command", `\`${task.verifyCommand}\``, "");
  }

  lines.push(
    "## How to Complete (Choose Either Path)",
    "",
    "### Option 1: Via GemHUD Local MCP (`submit_task_bundle`)",
    `- Call \`submit_task_bundle\` with \`task_ids: ["${task.id}"]\`, atomic \`patches[]\`, and a concise \`summary\`.`,
    "- GemHUD automatically creates a rollback snapshot, validates sandbox boundaries, applies patches, and returns a <= 3 KiB briefing.",
    "",
    "### Option 2: Zero-MCP Pure-File Handshake (Connected folders)",
    `- Edit files directly in the connected folder (use \`@Git\` in Gemini Desktop for git diff/status if needed).`,
    `- Write a compact JSON report (<= 3 KiB) to \`${task.reportPath}\`:`,
    "```json",
    JSON.stringify(
      {
        v: 1,
        id: task.id,
        status: "verified",
        source: "file_handshake",
        summary: "Short summary of what changed and test status",
        filesChanged: [{ path: "path/to/file", action: "modify", added: 0, removed: 0 }],
        tokensSavedEst: task.estimatedTokensSaved,
        timestamp: new Date().toISOString(),
      },
      null,
      2,
    ),
    "```",
    "",
  );

  return lines.join("\n");
}
