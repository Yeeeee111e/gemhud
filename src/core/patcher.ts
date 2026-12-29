import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getGemhudDir } from "./config.js";
import { resolveSafePath, SandboxError } from "./sandbox.js";
import type { FileSnapshotEntry, PatchOperation, SnapshotManifest } from "./types.js";

export class PatchError extends Error {
  constructor(
    public readonly code:
      | "EMPTY_PATCH"
      | "DUPLICATE_PATH"
      | "FILE_EXISTS"
      | "FILE_NOT_FOUND"
      | "IS_DIRECTORY"
      | "INVALID_OP"
      | "ANCHOR_NOT_FOUND"
      | "ANCHOR_AMBIGUOUS"
      | "APPLY_FAILED"
      | "SNAPSHOT_NOT_FOUND"
      | "ALREADY_ROLLED_BACK",
    message: string,
  ) {
    super(message);
    this.name = "PatchError";
  }
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function detectEol(text: string): "lf" | "crlf" {
  const crlfCount = (text.match(/\r\n/g) ?? []).length;
  if (crlfCount === 0) return "lf";
  const lfOnlyCount = (text.match(/(?<!\r)\n/g) ?? []).length;
  return crlfCount >= lfOnlyCount ? "crlf" : "lf";
}

export function normalizeToLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function applyEol(textLf: string, eol: "lf" | "crlf"): string {
  if (eol === "crlf") {
    return normalizeToLf(textLf).replace(/\n/g, "\r\n");
  }
  return normalizeToLf(textLf);
}

function splitLinesForDiff(text: string | null): string[] {
  if (text === null || text === "") return [];
  const lf = normalizeToLf(text);
  // Ignore the single trailing empty element produced by a terminating newline
  const lines = lf.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function countLineStats(
  beforeText: string | null,
  afterText: string | null,
): { added: number; removed: number; diffPreview: string } {
  const beforeLines = splitLinesForDiff(beforeText);
  const afterLines = splitLinesForDiff(afterText);

  // Trim common prefix & suffix for compact accurate preview without O(N*M) blowup
  let prefix = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const removedSlice = beforeLines.slice(prefix, beforeLines.length - suffix);
  const addedSlice = afterLines.slice(prefix, afterLines.length - suffix);

  const previewLines: string[] = [];
  const ctxStart = Math.max(0, prefix - 2);
  if (removedSlice.length > 0 || addedSlice.length > 0) {
    previewLines.push(
      `@@ -${prefix + 1},${removedSlice.length} +${prefix + 1},${addedSlice.length} @@`,
    );
    for (let i = ctxStart; i < prefix; i++) {
      previewLines.push(` ${beforeLines[i] ?? ""}`);
    }
    const maxShow = 24;
    for (const line of removedSlice.slice(0, maxShow)) {
      previewLines.push(`-${line}`);
    }
    if (removedSlice.length > maxShow) {
      previewLines.push(`-... (${removedSlice.length - maxShow} more removed lines)`);
    }
    for (const line of addedSlice.slice(0, maxShow)) {
      previewLines.push(`+${line}`);
    }
    if (addedSlice.length > maxShow) {
      previewLines.push(`+... (${addedSlice.length - maxShow} more added lines)`);
    }
    const ctxEnd = Math.min(beforeLines.length, beforeLines.length - suffix + 2);
    for (let i = beforeLines.length - suffix; i < ctxEnd; i++) {
      previewLines.push(` ${beforeLines[i] ?? ""}`);
    }
  }

  return {
    added: addedSlice.length,
    removed: removedSlice.length,
    diffPreview: previewLines.join("\n"),
  };
}

interface PreparedOp {
  relPosix: string;
  absPath: string;
  action: "create" | "modify" | "delete";
  existed: boolean;
  beforeBuf: Buffer | null;
  afterBuf: Buffer | null;
  eol?: "lf" | "crlf";
  mode?: number;
  added: number;
  removed: number;
  diffPreview: string;
}

function generateTxId(): string {
  const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `tx_${ts}_${rand}`;
}

function getSnapshotsRoot(workspaceRoot: string): string {
  return path.join(getGemhudDir(workspaceRoot), "snapshots");
}

function getLastTxPointerPath(workspaceRoot: string): string {
  return path.join(getSnapshotsRoot(workspaceRoot), "latest.txt");
}

function writeAtomicFile(filePath: string, data: Buffer, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.gemhud.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, data);
  if (mode !== undefined) {
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Windows chmod is limited; ignore non-fatal error
    }
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * Validates all operations in memory, snapshots every existing affected file,
 * applies all file mutations atomically, and rolls back automatically on failure.
 */
export function applyAtomicPatch(options: {
  workspaceRoot: string;
  operations: PatchOperation[];
  taskIds?: string[];
  bundleId?: string;
}): SnapshotManifest {
  const { workspaceRoot, operations, taskIds = [], bundleId } = options;
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new PatchError("EMPTY_PATCH", "Patch contains no file operations.");
  }

  // Phase 1: Validate ALL operations strictly in memory
  const seen = new Set<string>();
  const prepared: PreparedOp[] = [];

  for (const op of operations) {
    if (!op || typeof op !== "object") {
      throw new PatchError("INVALID_OP", "Patch operation must be an object.");
    }
    const safe = resolveSafePath(workspaceRoot, op.path);
    const dedupKey = process.platform === "win32" ? safe.relPosix.toLowerCase() : safe.relPosix;
    if (seen.has(dedupKey)) {
      throw new PatchError(
        "DUPLICATE_PATH",
        `Duplicate target path in single atomic patch: ${safe.relPosix}`,
      );
    }
    seen.add(dedupKey);

    const exists = fs.existsSync(safe.absPath);
    let stat: fs.Stats | null = null;
    if (exists) {
      stat = fs.lstatSync(safe.absPath);
      if (stat.isDirectory()) {
        throw new PatchError("IS_DIRECTORY", `Target path is a directory: ${safe.relPosix}`);
      }
    }

    if (op.action === "create") {
      if (exists && !op.overwrite) {
        throw new PatchError(
          "FILE_EXISTS",
          `Cannot create existing file without overwrite=true: ${safe.relPosix}`,
        );
      }
      if (typeof op.content !== "string") {
        throw new PatchError(
          "INVALID_OP",
          `create operation requires string content: ${safe.relPosix}`,
        );
      }
      const beforeBuf = exists ? fs.readFileSync(safe.absPath) : null;
      const beforeText = beforeBuf ? beforeBuf.toString("utf8") : null;
      const eol = beforeText ? detectEol(beforeText) : detectEol(op.content);
      const afterText = beforeText ? applyEol(op.content, eol) : op.content;
      const afterBuf = Buffer.from(afterText, "utf8");
      const stats = countLineStats(beforeText, afterText);
      prepared.push({
        relPosix: safe.relPosix,
        absPath: safe.absPath,
        action: exists ? "modify" : "create",
        existed: exists,
        beforeBuf,
        afterBuf,
        eol,
        mode: stat?.mode,
        ...stats,
      });
    } else if (op.action === "modify") {
      if (!exists) {
        throw new PatchError("FILE_NOT_FOUND", `Cannot modify missing file: ${safe.relPosix}`);
      }
      const hasContent = typeof op.content === "string";
      const hasEdits = Array.isArray(op.edits) && op.edits.length > 0;
      if (hasContent === hasEdits) {
        throw new PatchError(
          "INVALID_OP",
          `modify operation must provide exactly one of content or edits[]: ${safe.relPosix}`,
        );
      }
      const beforeBuf = fs.readFileSync(safe.absPath);
      const beforeText = beforeBuf.toString("utf8");
      const eol = detectEol(beforeText);
      let workingLf = normalizeToLf(beforeText);

      if (hasContent) {
        workingLf = normalizeToLf(op.content as string);
      } else {
        for (const [idx, edit] of (op.edits ?? []).entries()) {
          if (typeof edit.target !== "string" || typeof edit.replacement !== "string") {
            throw new PatchError(
              "INVALID_OP",
              `Invalid edit #${idx + 1} for ${safe.relPosix}: target/replacement must be strings.`,
            );
          }
          const targetLf = normalizeToLf(edit.target);
          const replLf = normalizeToLf(edit.replacement);
          if (targetLf.length === 0) {
            throw new PatchError(
              "INVALID_OP",
              `Empty edit target #${idx + 1} for ${safe.relPosix}.`,
            );
          }
          const occurrences = workingLf.split(targetLf).length - 1;
          if (occurrences === 0) {
            throw new PatchError(
              "ANCHOR_NOT_FOUND",
              `Edit anchor #${idx + 1} not found in ${safe.relPosix}.`,
            );
          }
          if (occurrences > 1 && !edit.replaceAll) {
            throw new PatchError(
              "ANCHOR_AMBIGUOUS",
              `Edit anchor #${idx + 1} matched ${occurrences} times in ${safe.relPosix}; set replaceAll=true or supply more context.`,
            );
          }
          workingLf = edit.replaceAll
            ? workingLf.split(targetLf).join(replLf)
            : workingLf.replace(targetLf, replLf);
        }
      }

      const afterText = applyEol(workingLf, eol);
      const afterBuf = Buffer.from(afterText, "utf8");
      const stats = countLineStats(beforeText, afterText);
      prepared.push({
        relPosix: safe.relPosix,
        absPath: safe.absPath,
        action: "modify",
        existed: true,
        beforeBuf,
        afterBuf,
        eol,
        mode: stat?.mode,
        ...stats,
      });
    } else if (op.action === "delete") {
      if (!exists) {
        throw new PatchError("FILE_NOT_FOUND", `Cannot delete missing file: ${safe.relPosix}`);
      }
      const beforeBuf = fs.readFileSync(safe.absPath);
      const beforeText = beforeBuf.toString("utf8");
      const stats = countLineStats(beforeText, null);
      prepared.push({
        relPosix: safe.relPosix,
        absPath: safe.absPath,
        action: "delete",
        existed: true,
        beforeBuf,
        afterBuf: null,
        eol: detectEol(beforeText),
        mode: stat?.mode,
        ...stats,
      });
    } else {
      throw new PatchError(
        "INVALID_OP",
        `Unknown patch action "${String((op as { action?: unknown }).action)}" for ${safe.relPosix}`,
      );
    }
  }

  // Phase 2: Snapshot all existing files before applying anything
  const txId = generateTxId();
  const snapRoot = getSnapshotsRoot(workspaceRoot);
  const txDir = path.join(snapRoot, txId);
  const filesDir = path.join(txDir, "files");
  fs.mkdirSync(filesDir, { recursive: true });

  const entries: FileSnapshotEntry[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i]!;
    let snapshotFile: string | undefined;
    if (p.existed && p.beforeBuf) {
      snapshotFile = `files/${i}_${sha256Buffer(p.beforeBuf).slice(0, 12)}.bak`;
      fs.writeFileSync(path.join(txDir, snapshotFile), p.beforeBuf);
    }
    entries.push({
      relPath: p.relPosix,
      action: p.action,
      existed: p.existed,
      snapshotFile,
      sha256Before: p.beforeBuf ? sha256Buffer(p.beforeBuf) : undefined,
      sha256After: p.afterBuf ? sha256Buffer(p.afterBuf) : undefined,
      sizeBefore: p.beforeBuf?.byteLength ?? 0,
      sizeAfter: p.afterBuf?.byteLength ?? 0,
      eol: p.eol,
      mode: p.mode,
      added: p.added,
      removed: p.removed,
      diffPreview: p.diffPreview,
    });
  }

  const manifest: SnapshotManifest = {
    txId,
    bundleId,
    taskIds,
    createdAt: new Date().toISOString(),
    entries,
  };
  writeAtomicFile(
    path.join(txDir, "manifest.json"),
    Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"),
  );

  // Phase 3: Apply all operations; auto-rollback already-applied files on error
  const applied: PreparedOp[] = [];
  try {
    for (const p of prepared) {
      if (p.action === "delete") {
        fs.unlinkSync(p.absPath);
      } else {
        writeAtomicFile(p.absPath, p.afterBuf!, p.mode);
      }
      applied.push(p);
    }
  } catch (err) {
    // Immediate automatic rollback of everything applied in this tx
    for (const p of applied.reverse()) {
      try {
        if (p.existed && p.beforeBuf) {
          writeAtomicFile(p.absPath, p.beforeBuf, p.mode);
        } else if (!p.existed && fs.existsSync(p.absPath)) {
          fs.unlinkSync(p.absPath);
        }
      } catch {
        // Best effort rollback
      }
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new PatchError("APPLY_FAILED", `Atomic patch failed and rolled back: ${msg}`);
  }

  writeAtomicFile(getLastTxPointerPath(workspaceRoot), Buffer.from(txId + "\n", "utf8"));
  return manifest;
}

export function loadSnapshotManifest(workspaceRoot: string, txIdOrLast: string): SnapshotManifest {
  const snapRoot = getSnapshotsRoot(workspaceRoot);
  let txId = txIdOrLast;
  if (txIdOrLast === "last" || txIdOrLast === "latest") {
    const pointer = getLastTxPointerPath(workspaceRoot);
    if (!fs.existsSync(pointer)) {
      throw new PatchError("SNAPSHOT_NOT_FOUND", "No snapshots available to rollback.");
    }
    txId = fs.readFileSync(pointer, "utf8").trim();
  }
  if (!/^tx_[a-zA-Z0-9_]+$/.test(txId)) {
    throw new PatchError("SNAPSHOT_NOT_FOUND", `Invalid snapshot txId: ${txId}`);
  }
  const manifestPath = path.join(snapRoot, txId, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new PatchError("SNAPSHOT_NOT_FOUND", `Snapshot not found: ${txId}`);
  }
  return JSON.parse(fs.readFileSync(manifestPath, "utf8")) as SnapshotManifest;
}

export function listSnapshots(workspaceRoot: string): SnapshotManifest[] {
  const snapRoot = getSnapshotsRoot(workspaceRoot);
  if (!fs.existsSync(snapRoot)) return [];
  const entries = fs.readdirSync(snapRoot, { withFileTypes: true });
  const manifests: SnapshotManifest[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith("tx_")) continue;
    const mp = path.join(snapRoot, e.name, "manifest.json");
    if (!fs.existsSync(mp)) continue;
    try {
      manifests.push(JSON.parse(fs.readFileSync(mp, "utf8")) as SnapshotManifest);
    } catch {
      // Skip corrupt manifest
    }
  }
  manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return manifests;
}

export function rollbackSnapshot(
  workspaceRoot: string,
  txIdOrLast: string,
): { manifest: SnapshotManifest; restored: string[]; deleted: string[] } {
  const manifest = loadSnapshotManifest(workspaceRoot, txIdOrLast);
  if (manifest.rolledBackAt) {
    throw new PatchError(
      "ALREADY_ROLLED_BACK",
      `Snapshot ${manifest.txId} was already rolled back at ${manifest.rolledBackAt}.`,
    );
  }
  const txDir = path.join(getSnapshotsRoot(workspaceRoot), manifest.txId);

  // Pre-validate every target path stays inside sandbox
  for (const entry of manifest.entries) {
    resolveSafePath(workspaceRoot, entry.relPath);
  }

  const restored: string[] = [];
  const deleted: string[] = [];

  for (const entry of [...manifest.entries].reverse()) {
    const safe = resolveSafePath(workspaceRoot, entry.relPath);
    if (entry.existed && entry.snapshotFile) {
      const backupPath = path.join(txDir, entry.snapshotFile);
      if (!fs.existsSync(backupPath)) {
        throw new SandboxError(
          "INVALID_PATH",
          `Missing backup blob for ${entry.relPath} in ${manifest.txId}`,
        );
      }
      const data = fs.readFileSync(backupPath);
      writeAtomicFile(safe.absPath, data, entry.mode);
      restored.push(entry.relPath);
    } else if (!entry.existed) {
      if (fs.existsSync(safe.absPath)) {
        fs.unlinkSync(safe.absPath);
        deleted.push(entry.relPath);
      }
    }
  }

  manifest.rolledBackAt = new Date().toISOString();
  writeAtomicFile(
    path.join(txDir, "manifest.json"),
    Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"),
  );
  return { manifest, restored, deleted };
}

export function renderSnapshotDiff(workspaceRoot: string, txIdOrLast: string): string {
  const manifest = loadSnapshotManifest(workspaceRoot, txIdOrLast);
  const lines: string[] = [
    `Transaction: ${manifest.txId} (${manifest.createdAt})${manifest.rolledBackAt ? ` [ROLLED BACK ${manifest.rolledBackAt}]` : ""}`,
  ];
  for (const entry of manifest.entries) {
    lines.push(
      `--- ${entry.relPath} [${entry.action}] (+${entry.added}/-${entry.removed})`,
    );
    if (entry.diffPreview) {
      lines.push(entry.diffPreview);
    }
  }
  return lines.join("\n");
}
