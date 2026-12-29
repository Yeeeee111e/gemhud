import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureGemhudDirs, getGemhudDir } from "./config.js";
import type { CompactReport, MetricsData, TaskRecord } from "./types.js";

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function atomicWriteText(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

export function createEmptyMetrics(): MetricsData {
  return {
    totalTasksDispatched: 0,
    totalTasksCompleted: 0,
    totalBundlesClaimed: 0,
    totalBundlesSubmitted: 0,
    totalContextBytesOffloaded: 0,
    totalEstimatedTokensSaved: 0,
    totalRollbacks: 0,
    bySource: {
      mcp_stdio: 0,
      mcp_http: 0,
      file_handshake: 0,
      cli: 0,
    },
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Lightweight cross-process file lock so concurrent CLI, `mcp-stdio` (Gemini Desktop),
 * and HTTP server processes never clobber tasks.json or metrics.json.
 */
function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

export function withStoreLock<T>(workspaceRoot: string, fn: () => T): T {
  const dir = ensureGemhudDirs(workspaceRoot);
  const lockPath = path.join(dir, ".lock");
  const deadline = Date.now() + 5000;
  let fd: number | null = null;

  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, `${process.pid} ${Date.now()}\n`);
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;
      // Recover stale lock older than 15 seconds
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 15_000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      sleepSync(15);
    }
  }

  if (fd === null) {
    throw new Error("Timed out acquiring .gemhud/.lock");
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

export class GemhudStore {
  public readonly gemhudDir: string;
  public readonly tasksPath: string;
  public readonly metricsPath: string;

  constructor(public readonly workspaceRoot: string) {
    this.gemhudDir = getGemhudDir(workspaceRoot);
    this.tasksPath = path.join(this.gemhudDir, "tasks.json");
    this.metricsPath = path.join(this.gemhudDir, "metrics.json");
  }

  public readTasks(): TaskRecord[] {
    if (!fs.existsSync(this.tasksPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.tasksPath, "utf8"));
      return Array.isArray(parsed) ? (parsed as TaskRecord[]) : [];
    } catch {
      return [];
    }
  }

  public writeTasks(tasks: TaskRecord[]): void {
    ensureGemhudDirs(this.workspaceRoot);
    atomicWriteJson(this.tasksPath, tasks);
  }

  public readMetrics(): MetricsData {
    if (!fs.existsSync(this.metricsPath)) return createEmptyMetrics();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.metricsPath, "utf8")) as Partial<MetricsData>;
      return {
        ...createEmptyMetrics(),
        ...parsed,
        bySource: {
          ...createEmptyMetrics().bySource,
          ...(parsed.bySource ?? {}),
        },
      };
    } catch {
      return createEmptyMetrics();
    }
  }

  public writeMetrics(metrics: MetricsData): void {
    ensureGemhudDirs(this.workspaceRoot);
    metrics.updatedAt = new Date().toISOString();
    atomicWriteJson(this.metricsPath, metrics);
  }

  public writeTicketMarkdown(taskId: string, markdown: string): string {
    ensureGemhudDirs(this.workspaceRoot);
    const rel = `.gemhud/tasks/${taskId}.md`;
    const abs = path.join(getGemhudDir(this.workspaceRoot), "tasks", `${taskId}.md`);
    atomicWriteText(abs, markdown);
    return rel;
  }

  public getReportAbsPath(taskId: string): string {
    return path.join(getGemhudDir(this.workspaceRoot), "reports", `${taskId}.json`);
  }

  public writeCompactReport(taskId: string, reportJson: string): string {
    ensureGemhudDirs(this.workspaceRoot);
    const rel = `.gemhud/reports/${taskId}.json`;
    atomicWriteText(this.getReportAbsPath(taskId), reportJson + "\n");
    return rel;
  }

  public readExternalReport(taskId: string): CompactReport | null {
    const abs = this.getReportAbsPath(taskId);
    if (!fs.existsSync(abs)) return null;
    try {
      const raw = fs.readFileSync(abs, "utf8");
      const parsed = JSON.parse(raw) as Partial<CompactReport>;
      if (!parsed || typeof parsed !== "object" || typeof parsed.summary !== "string") {
        return null;
      }
      return {
        v: 1,
        id: parsed.id ?? taskId,
        bundleId: parsed.bundleId,
        status:
          parsed.status === "verified" ||
          parsed.status === "submitted" ||
          parsed.status === "failed" ||
          parsed.status === "rolled_back"
            ? parsed.status
            : "submitted",
        source: parsed.source ?? "file_handshake",
        summary: parsed.summary,
        txId: parsed.txId,
        filesChanged: Array.isArray(parsed.filesChanged) ? parsed.filesChanged : [],
        verify: parsed.verify,
        tokensSavedEst: typeof parsed.tokensSavedEst === "number" ? parsed.tokensSavedEst : 0,
        warnings: parsed.warnings,
        timestamp: parsed.timestamp ?? new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }
}
