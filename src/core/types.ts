export type TaskMode = "slim" | "full";
export type RiskLevel = "read" | "write" | "verify";
export type TaskStatus =
  | "pending"
  | "claimed"
  | "submitted"
  | "verified"
  | "failed"
  | "rolled_back"
  | "cancelled";

export type HandshakeSource = "mcp_stdio" | "mcp_http" | "file_handshake" | "cli";

export interface PatchEdit {
  target: string;
  replacement: string;
  replaceAll?: boolean;
}

export interface PatchOperation {
  action: "create" | "modify" | "delete";
  /** Relative path inside workspace root (forward or back slashes accepted). */
  path: string;
  /** Full file content for create, or full replacement for modify. */
  content?: string;
  /** Exact anchor edits for modify. Mutually exclusive with content. */
  edits?: PatchEdit[];
  /** Allow overwriting an existing file on create. Defaults to false. */
  overwrite?: boolean;
}

export interface TaskRecord {
  id: string;
  title: string;
  prompt: string;
  mode: TaskMode;
  risk: RiskLevel;
  status: TaskStatus;
  /** Target entry files or globs/paths supplied by the IDE/user. */
  files: string[];
  /** Optional search keywords for pre-packing in full mode. */
  keywords: string[];
  /** Optional error log / stack trace snippet. */
  errorLog?: string;
  /** Optional acceptance criteria bullets. */
  acceptance: string[];
  /** Optional allowed verification command key or exact command (must be allowlisted or opted in). */
  verifyCommand?: string;
  /** Path relative to workspace root for the slim ticket markdown file. */
  ticketPath: string;
  /** Path relative to workspace root for pure-file handshake report JSON. */
  reportPath: string;
  /** Transaction ID created if atomic patch was applied. */
  txId?: string;
  /** Source that claimed/completed the task. */
  claimedBy?: HandshakeSource;
  submittedBy?: HandshakeSource;
  /** Estimated bytes of context packed or referenced. */
  contextBytes: number;
  /** Estimated tokens offloaded from primary IDE. */
  estimatedTokensSaved: number;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  completedAt?: string;
  /** Final compact briefing JSON string (<= 3072 UTF-8 bytes). */
  compactReport?: CompactReport;
}

export interface CompactReport {
  v: 1;
  id: string;
  bundleId?: string;
  status: "verified" | "submitted" | "failed" | "rolled_back";
  source: HandshakeSource;
  summary: string;
  txId?: string;
  filesChanged: Array<{
    path: string;
    action: "create" | "modify" | "delete";
    added: number;
    removed: number;
  }>;
  verify?: {
    command: string;
    ok: boolean;
    exitCode: number | null;
    durationMs: number;
    outputTail: string;
  };
  tokensSavedEst: number;
  warnings?: string[];
  timestamp: string;
}

export interface FileSnapshotEntry {
  relPath: string;
  action: "create" | "modify" | "delete";
  existed: boolean;
  snapshotFile?: string;
  sha256Before?: string;
  sha256After?: string;
  sizeBefore: number;
  sizeAfter: number;
  eol?: "lf" | "crlf";
  mode?: number;
  added: number;
  removed: number;
  diffPreview: string;
}

export interface SnapshotManifest {
  txId: string;
  bundleId?: string;
  taskIds: string[];
  createdAt: string;
  rolledBackAt?: string;
  entries: FileSnapshotEntry[];
}

export interface MetricsData {
  totalTasksDispatched: number;
  totalTasksCompleted: number;
  totalBundlesClaimed: number;
  totalBundlesSubmitted: number;
  totalContextBytesOffloaded: number;
  totalEstimatedTokensSaved: number;
  totalRollbacks: number;
  bySource: Record<HandshakeSource, number>;
  updatedAt: string;
}

export interface GemhudConfig {
  version: 1;
  workspaceRoot: string;
  host: string;
  port: number;
  token: string;
  /** Optional allowlisted verify command prefixes (e.g., ["npm test", "npm run build"]). */
  allowedVerifyCommands: string[];
  /** Default mode for new tasks: "slim" (Connected folders) or "full" (pre-packed). */
  defaultTaskMode: TaskMode;
  /** Maximum pre-packed bytes per task bundle in full mode. */
  maxBundleBytes: number;
  /** Optional path to cloudflared binary. */
  cloudflaredPath?: string;
  /** Active tunnel metadata if started. */
  tunnel?: {
    provider: "cloudflared" | "tailscale";
    publicUrl: string;
    mcpUrl: string;
    startedAt: string;
  };
}

export interface GemhudEvent {
  type:
    | "task_created"
    | "task_claimed"
    | "task_submitted"
    | "task_verified"
    | "task_failed"
    | "task_rolled_back"
    | "tunnel_updated"
    | "metrics_updated";
  timestamp: string;
  taskId?: string;
  bundleId?: string;
  data?: unknown;
}

export interface PackedFileSnippet {
  path: string;
  bytes: number;
  truncated: boolean;
  content: string;
}

export interface ClaimBundleResponse {
  bundleId: string;
  workspaceRoot: string;
  mode: TaskMode;
  claimedAt: string;
  protocolNote: string;
  tasks: Array<{
    id: string;
    title: string;
    prompt: string;
    mode: TaskMode;
    risk: RiskLevel;
    files: string[];
    acceptance: string[];
    verifyCommand?: string;
    ticketPath: string;
    reportPath: string;
    errorLog?: string;
    prepacked?: {
      tree: string;
      files: PackedFileSnippet[];
      matches: Array<{ path: string; line: number; text: string }>;
      totalBytes: number;
      truncated: boolean;
    };
  }>;
  estimatedTokensSaved: number;
}
