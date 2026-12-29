import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { loadOrInitConfig } from "./config.js";
import {
  estimateTokensFromBytes,
  measureReferencedBytes,
  packTaskContext,
  renderSlimTicketMarkdown,
} from "./packer.js";
import {
  applyAtomicPatch,
  listSnapshots,
  PatchError,
  renderSnapshotDiff,
  rollbackSnapshot,
} from "./patcher.js";
import { fitCompactReport } from "./report.js";
import { GemhudStore, withStoreLock } from "./store.js";
import type {
  ClaimBundleResponse,
  CompactReport,
  GemhudConfig,
  GemhudEvent,
  HandshakeSource,
  MetricsData,
  PatchOperation,
  RiskLevel,
  SnapshotManifest,
  TaskMode,
  TaskRecord,
} from "./types.js";
import { runVerificationCommand } from "./verifier.js";

export interface DispatchInput {
  title: string;
  prompt: string;
  mode?: TaskMode;
  risk?: RiskLevel;
  files?: string[];
  keywords?: string[];
  errorLog?: string;
  acceptance?: string[];
  verifyCommand?: string;
}

export interface ClaimOptions {
  taskIds?: string[];
  limit?: number;
  mode?: TaskMode;
  source: HandshakeSource;
}

export interface SubmitOptions {
  taskIds: string[];
  bundleId?: string;
  summary: string;
  patches?: PatchOperation[];
  runVerify?: boolean;
  verifyCommand?: string;
  source: HandshakeSource;
}

function generateShortId(prefix: string): string {
  const num = crypto.randomInt(1000, 9999);
  const tail = crypto.randomBytes(2).toString("hex");
  return `${prefix}-${num}${tail}`;
}

export class GemhudQueueEngine extends EventEmitter {
  public readonly store: GemhudStore;

  constructor(public readonly workspaceRoot: string) {
    super();
    this.store = new GemhudStore(workspaceRoot);
  }

  public getConfig(): GemhudConfig {
    return loadOrInitConfig(this.workspaceRoot);
  }

  private emitEvent(event: Omit<GemhudEvent, "timestamp">): void {
    const full: GemhudEvent = { ...event, timestamp: new Date().toISOString() };
    this.emit("event", full);
  }

  public dispatchTask(input: DispatchInput): TaskRecord {
    const cfg = this.getConfig();
    const id = generateShortId("t");
    const now = new Date().toISOString();
    const mode: TaskMode = input.mode ?? cfg.defaultTaskMode;
    const files = (input.files ?? []).map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean);
    const keywords = (input.keywords ?? []).map((k) => k.trim()).filter(Boolean);
    const acceptance = (input.acceptance ?? []).map((a) => a.trim()).filter(Boolean);
    const refBytes =
      measureReferencedBytes(this.workspaceRoot, files) +
      Buffer.byteLength(input.errorLog ?? "", "utf8") +
      Buffer.byteLength(input.prompt, "utf8");

    const record: TaskRecord = {
      id,
      title: input.title.trim(),
      prompt: input.prompt.trim(),
      mode,
      risk: input.risk ?? "write",
      status: "pending",
      files,
      keywords,
      errorLog: input.errorLog,
      acceptance,
      verifyCommand: input.verifyCommand?.trim() || undefined,
      ticketPath: `.gemhud/tasks/${id}.md`,
      reportPath: `.gemhud/reports/${id}.json`,
      contextBytes: refBytes,
      estimatedTokensSaved: estimateTokensFromBytes(refBytes),
      createdAt: now,
      updatedAt: now,
    };

    const ticketMd = renderSlimTicketMarkdown(this.workspaceRoot, record);
    this.store.writeTicketMarkdown(id, ticketMd);

    withStoreLock(this.workspaceRoot, () => {
      const tasks = this.store.readTasks();
      tasks.push(record);
      this.store.writeTasks(tasks);

      const metrics = this.store.readMetrics();
      metrics.totalTasksDispatched += 1;
      this.store.writeMetrics(metrics);
    });

    this.emitEvent({ type: "task_created", taskId: id, data: record });
    return record;
  }

  public listTasks(): TaskRecord[] {
    this.syncExternalReports();
    return this.store.readTasks();
  }

  public getTask(taskId: string): TaskRecord | null {
    this.syncExternalReports();
    return this.store.readTasks().find((t) => t.id === taskId) ?? null;
  }

  public getMetrics(): MetricsData {
    return this.store.readMetrics();
  }

  public listSnapshots(): SnapshotManifest[] {
    return listSnapshots(this.workspaceRoot);
  }

  public getDiff(txIdOrLast: string): string {
    return renderSnapshotDiff(this.workspaceRoot, txIdOrLast);
  }

  /**
   * Detects pure-file handshake reports written directly by Gemini Task mode
   * (`.gemhud/reports/<id>.json`) even when MCP submit wasn't called.
   */
  public syncExternalReports(): TaskRecord[] {
    const updated: TaskRecord[] = [];
    withStoreLock(this.workspaceRoot, () => {
      const tasks = this.store.readTasks();
      let dirty = false;
      let metricsDirty = false;
      const metrics = this.store.readMetrics();

      for (const task of tasks) {
        if (
          task.status === "submitted" ||
          task.status === "verified" ||
          task.status === "rolled_back" ||
          task.status === "cancelled"
        ) {
          continue;
        }
        const ext = this.store.readExternalReport(task.id);
        if (!ext) continue;

        const fitted = fitCompactReport({
          ...ext,
          id: task.id,
          tokensSavedEst: ext.tokensSavedEst || task.estimatedTokensSaved,
        });
        task.compactReport = fitted.report;
        task.status = ext.status === "failed" ? "failed" : ext.status === "verified" ? "verified" : "submitted";
        task.submittedBy = ext.source;
        task.completedAt = ext.timestamp;
        task.updatedAt = new Date().toISOString();
        dirty = true;
        updated.push({ ...task });

        metrics.totalTasksCompleted += 1;
        metrics.bySource[ext.source] = (metrics.bySource[ext.source] ?? 0) + 1;
        if (!task.claimedAt) {
          metrics.totalContextBytesOffloaded += task.contextBytes;
          metrics.totalEstimatedTokensSaved += task.estimatedTokensSaved;
        }
        metricsDirty = true;
      }

      if (dirty) this.store.writeTasks(tasks);
      if (metricsDirty) this.store.writeMetrics(metrics);
    });

    for (const task of updated) {
      this.emitEvent({
        type: task.status === "failed" ? "task_failed" : task.status === "verified" ? "task_verified" : "task_submitted",
        taskId: task.id,
        data: task.compactReport,
      });
    }
    return updated;
  }

  public claimTaskBundle(options: ClaimOptions): ClaimBundleResponse {
    const cfg = this.getConfig();
    const limit = Math.max(1, Math.min(options.limit ?? 5, 20));
    const bundleId = generateShortId("b");
    const now = new Date().toISOString();

    let claimedTasks: TaskRecord[] = [];
    withStoreLock(this.workspaceRoot, () => {
      const tasks = this.store.readTasks();
      let selected: TaskRecord[];
      if (options.taskIds && options.taskIds.length > 0) {
        const wanted = new Set(options.taskIds);
        selected = tasks.filter(
          (t) => wanted.has(t.id) && (t.status === "pending" || t.status === "claimed"),
        );
      } else {
        selected = tasks.filter((t) => t.status === "pending").slice(0, limit);
      }

      for (const t of selected) {
        t.status = "claimed";
        t.claimedBy = options.source;
        t.claimedAt = now;
        t.updatedAt = now;
      }

      if (selected.length > 0) {
        this.store.writeTasks(tasks);
        const metrics = this.store.readMetrics();
        metrics.totalBundlesClaimed += 1;
        metrics.bySource[options.source] = (metrics.bySource[options.source] ?? 0) + 1;
        this.store.writeMetrics(metrics);
      }
      claimedTasks = selected.map((t) => ({ ...t }));
    });

    let totalBytesSaved = 0;
    const responseTasks = claimedTasks.map((task) => {
      const effectiveMode: TaskMode = options.mode ?? task.mode;
      let prepacked: ClaimBundleResponse["tasks"][number]["prepacked"];
      if (effectiveMode === "full") {
        const perTaskBudget = Math.max(
          8192,
          Math.floor(cfg.maxBundleBytes / Math.max(1, claimedTasks.length)),
        );
        prepacked = packTaskContext(this.workspaceRoot, task, perTaskBudget);
        totalBytesSaved += Math.max(prepacked.totalBytes, task.contextBytes);
      } else {
        totalBytesSaved += task.contextBytes;
      }

      return {
        id: task.id,
        title: task.title,
        prompt: task.prompt,
        mode: effectiveMode,
        risk: task.risk,
        files: task.files,
        acceptance: task.acceptance,
        verifyCommand: task.verifyCommand,
        ticketPath: task.ticketPath,
        reportPath: task.reportPath,
        errorLog: task.errorLog,
        prepacked,
      };
    });

    const estimatedTokensSaved = estimateTokensFromBytes(totalBytesSaved);
    if (claimedTasks.length > 0) {
      withStoreLock(this.workspaceRoot, () => {
        const tasks = this.store.readTasks();
        for (const t of tasks) {
          if (claimedTasks.some((c) => c.id === t.id)) {
            t.contextBytes = Math.max(t.contextBytes, Math.round(totalBytesSaved / claimedTasks.length));
            t.estimatedTokensSaved = Math.max(
              t.estimatedTokensSaved,
              Math.round(estimatedTokensSaved / claimedTasks.length),
            );
          }
        }
        this.store.writeTasks(tasks);

        const metrics = this.store.readMetrics();
        metrics.totalContextBytesOffloaded += totalBytesSaved;
        metrics.totalEstimatedTokensSaved += estimatedTokensSaved;
        this.store.writeMetrics(metrics);
      });

      this.emitEvent({
        type: "task_claimed",
        bundleId,
        data: { taskIds: claimedTasks.map((t) => t.id), source: options.source },
      });
    }

    const effectiveBundleMode: TaskMode =
      options.mode ?? (claimedTasks[0]?.mode ?? cfg.defaultTaskMode);

    return {
      bundleId,
      workspaceRoot: this.workspaceRoot,
      mode: effectiveBundleMode,
      claimedAt: now,
      protocolNote:
        effectiveBundleMode === "slim"
          ? "Slim ticket mode: read target files directly from your Connected folder (and ticketPath). When done, call submit_task_bundle once (or write compact JSON <= 3 KiB to reportPath)."
          : "Full pre-packed mode: inspect bundled context and call submit_task_bundle once with atomic patches[].",
      tasks: responseTasks,
      estimatedTokensSaved,
    };
  }

  public async submitTaskBundle(options: SubmitOptions): Promise<{
    report: CompactReport;
    reportJson: string;
    reportBytes: number;
    manifest?: SnapshotManifest;
  }> {
    if (!Array.isArray(options.taskIds) || options.taskIds.length === 0) {
      throw new Error("submit_task_bundle requires at least one task_id.");
    }
    const cfg = this.getConfig();
    const warnings: string[] = [];
    let manifest: SnapshotManifest | undefined;

    if (options.patches && options.patches.length > 0) {
      manifest = applyAtomicPatch({
        workspaceRoot: this.workspaceRoot,
        operations: options.patches,
        taskIds: options.taskIds,
        bundleId: options.bundleId,
      });
    }

    // Determine optional verification command
    const existingTasks = this.store.readTasks();
    const firstTask = existingTasks.find((t) => options.taskIds.includes(t.id));
    const verifyCmd = options.verifyCommand?.trim() || (options.runVerify ? firstTask?.verifyCommand : undefined);

    let verifySummary: CompactReport["verify"] | undefined;
    let status: CompactReport["status"] = "submitted";

    if (options.runVerify && verifyCmd) {
      const vr = await runVerificationCommand({
        workspaceRoot: this.workspaceRoot,
        command: verifyCmd,
        config: cfg,
      });
      if (vr.blockedReason) {
        warnings.push(`verify skipped: ${vr.blockedReason}`);
      } else {
        verifySummary = {
          command: vr.command,
          ok: vr.ok,
          exitCode: vr.exitCode,
          durationMs: vr.durationMs,
          outputTail: vr.outputTail,
        };
        status = vr.ok ? "verified" : "failed";
      }
    }

    const primaryId = options.taskIds[0]!;
    const tokensSavedEst = existingTasks
      .filter((t) => options.taskIds.includes(t.id))
      .reduce((acc, t) => acc + t.estimatedTokensSaved, 0);

    const rawReport: CompactReport = {
      v: 1,
      id: primaryId,
      bundleId: options.bundleId,
      status,
      source: options.source,
      summary: options.summary.trim() || "Submitted via GemHUD",
      txId: manifest?.txId,
      filesChanged: manifest
        ? manifest.entries.map((e) => ({
            path: e.relPath,
            action: e.action,
            added: e.added,
            removed: e.removed,
          }))
        : [],
      verify: verifySummary,
      tokensSavedEst,
      warnings: warnings.length > 0 ? warnings : undefined,
      timestamp: new Date().toISOString(),
    };

    const fitted = fitCompactReport(rawReport);

    // Write compact report file for each task ID so `gemhud wait <id>` detects immediately
    for (const id of options.taskIds) {
      const perTaskFitted = fitCompactReport({ ...fitted.report, id });
      this.store.writeCompactReport(id, perTaskFitted.json);
    }

    withStoreLock(this.workspaceRoot, () => {
      const tasks = this.store.readTasks();
      const now = new Date().toISOString();
      const wanted = new Set(options.taskIds);
      let newlyCompleted = 0;

      for (const t of tasks) {
        if (!wanted.has(t.id)) continue;
        const wasDone =
          t.status === "submitted" || t.status === "verified" || t.status === "rolled_back";
        t.status = status;
        t.submittedBy = options.source;
        t.txId = manifest?.txId ?? t.txId;
        t.completedAt = now;
        t.updatedAt = now;
        t.compactReport = fitCompactReport({ ...fitted.report, id: t.id }).report;
        if (!wasDone) newlyCompleted += 1;
      }
      this.store.writeTasks(tasks);

      const metrics = this.store.readMetrics();
      metrics.totalBundlesSubmitted += 1;
      metrics.totalTasksCompleted += newlyCompleted;
      metrics.bySource[options.source] = (metrics.bySource[options.source] ?? 0) + 1;
      this.store.writeMetrics(metrics);
    });

    this.emitEvent({
      type: status === "verified" ? "task_verified" : status === "failed" ? "task_failed" : "task_submitted",
      taskId: primaryId,
      bundleId: options.bundleId,
      data: fitted.report,
    });

    return {
      report: fitted.report,
      reportJson: fitted.json,
      reportBytes: fitted.bytes,
      manifest,
    };
  }

  public rollback(txIdOrLast: string): {
    manifest: SnapshotManifest;
    restored: string[];
    deleted: string[];
  } {
    const result = rollbackSnapshot(this.workspaceRoot, txIdOrLast);

    withStoreLock(this.workspaceRoot, () => {
      const tasks = this.store.readTasks();
      const now = new Date().toISOString();
      for (const t of tasks) {
        if (t.txId === result.manifest.txId || result.manifest.taskIds.includes(t.id)) {
          t.status = "rolled_back";
          t.updatedAt = now;
          if (t.compactReport) {
            t.compactReport = { ...t.compactReport, status: "rolled_back", timestamp: now };
          }
        }
      }
      this.store.writeTasks(tasks);

      const metrics = this.store.readMetrics();
      metrics.totalRollbacks += 1;
      this.store.writeMetrics(metrics);
    });

    this.emitEvent({
      type: "task_rolled_back",
      data: { txId: result.manifest.txId, restored: result.restored, deleted: result.deleted },
    });
    return result;
  }

  /**
   * Watches for completion via either MCP submit or pure-file handshake
   * (`.gemhud/reports/<id>.json`). Zero token consumption while waiting.
   */
  public async waitForTask(
    taskId: string,
    timeoutMs = 30 * 60 * 1000,
    pollMs = 400,
  ): Promise<TaskRecord> {
    const deadline = Date.now() + timeoutMs;
    const reportPath = this.store.getReportAbsPath(taskId);

    const check = (): TaskRecord | null => {
      this.syncExternalReports();
      const t = this.store.readTasks().find((x) => x.id === taskId);
      if (!t) {
        throw new PatchError("SNAPSHOT_NOT_FOUND", `Task not found: ${taskId}`);
      }
      if (
        t.status === "submitted" ||
        t.status === "verified" ||
        t.status === "failed" ||
        t.status === "rolled_back" ||
        t.status === "cancelled"
      ) {
        return t;
      }
      return null;
    };

    const immediate = check();
    if (immediate) return immediate;

    return new Promise<TaskRecord>((resolve, reject) => {
      let settled = false;
      let watcher: fs.FSWatcher | null = null;
      let interval: NodeJS.Timeout | null = null;

      const cleanup = () => {
        if (watcher) {
          watcher.close();
          watcher = null;
        }
        if (interval) {
          clearInterval(interval);
          interval = null;
        }
      };

      const attempt = () => {
        if (settled) return;
        try {
          const done = check();
          if (done) {
            settled = true;
            cleanup();
            resolve(done);
            return;
          }
        } catch (err) {
          settled = true;
          cleanup();
          reject(err);
          return;
        }
        if (Date.now() >= deadline) {
          settled = true;
          cleanup();
          reject(new Error(`Timed out waiting for task ${taskId} after ${timeoutMs}ms`));
        }
      };

      try {
        watcher = fs.watch(this.store.gemhudDir, { recursive: true }, (_evt, filename) => {
          if (!filename || filename.includes(taskId) || filename.endsWith("tasks.json") || filename.endsWith(".json")) {
            attempt();
          }
        });
        watcher.on("error", () => {
          // Polling fallback handles fs.watch errors cleanly on all platforms
        });
      } catch {
        // Ignore if recursive fs.watch unsupported
      }

      // Ensure report file creation triggers promptly even on filesystems with coarse watch
      if (fs.existsSync(reportPath)) {
        attempt();
      }
      interval = setInterval(attempt, pollMs);
    });
  }
}
