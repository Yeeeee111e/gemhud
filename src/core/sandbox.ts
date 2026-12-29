import fs from "node:fs";
import path from "node:path";

export class SandboxError extends Error {
  constructor(
    public readonly code:
      | "INVALID_PATH"
      | "OUTSIDE_ROOT"
      | "SYMLINK_ESCAPE"
      | "SENSITIVE_PATH"
      | "RESERVED_NAME",
    message: string,
  ) {
    super(message);
    this.name = "SandboxError";
  }
}

const WINDOWS_RESERVED_BASENAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const SENSITIVE_EXACT_NAMES = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".env.staging",
  ".env.test",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  ".npmrc",
  ".pypirc",
  "credentials.json",
  "secrets.json",
]);

const SENSITIVE_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".keystore"]);

/**
 * Normalize a user/model-supplied relative path across POSIX and Windows.
 */
export function normalizeRelativePosix(inputPath: string): string {
  const unified = inputPath.replace(/\\/g, "/");
  const normalized = path.posix.normalize(unified);
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

export function isWindowsDriveAbsolute(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || /^[a-zA-Z]:$/.test(p);
}

export function isUncPath(p: string): boolean {
  return p.startsWith("\\\\") || p.startsWith("//");
}

/**
 * Pure lexical containment check that works for BOTH POSIX and Windows semantics
 * (including drive letters, backslashes, and win32 case-insensitivity).
 */
export function checkLexicalContainment(
  workspaceRoot: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): { absPath: string; relPosix: string } {
  if (!candidatePath || typeof candidatePath !== "string") {
    throw new SandboxError("INVALID_PATH", "Path must be a non-empty string.");
  }
  if (candidatePath.includes("\0")) {
    throw new SandboxError("INVALID_PATH", "Path contains null byte.");
  }

  const trimmed = candidatePath.trim();
  if (!trimmed) {
    throw new SandboxError("INVALID_PATH", "Path cannot be whitespace only.");
  }

  const pImpl = platform === "win32" ? path.win32 : path.posix;

  // Reject foreign absolute paths on POSIX when someone passes Windows drive / UNC
  if (platform !== "win32" && (isWindowsDriveAbsolute(trimmed) || isUncPath(trimmed))) {
    throw new SandboxError(
      "OUTSIDE_ROOT",
      `Absolute Windows/UNC path rejected: ${candidatePath}`,
    );
  }

  const normRoot = pImpl.resolve(workspaceRoot);
  const candidateNormalizedForPlatform =
    platform === "win32" ? trimmed.replace(/\//g, "\\") : trimmed.replace(/\\/g, "/");

  // If absolute, verify it lies within root; if relative, join to root.
  const absPath = pImpl.isAbsolute(candidateNormalizedForPlatform)
    ? pImpl.resolve(candidateNormalizedForPlatform)
    : pImpl.resolve(normRoot, candidateNormalizedForPlatform);

  const cmpRoot = platform === "win32" ? normRoot.toLowerCase() : normRoot;
  const cmpAbs = platform === "win32" ? absPath.toLowerCase() : absPath;

  const sep = pImpl.sep;
  const rootWithSep = cmpRoot.endsWith(sep) ? cmpRoot : cmpRoot + sep;

  if (cmpAbs !== cmpRoot && !cmpAbs.startsWith(rootWithSep)) {
    throw new SandboxError(
      "OUTSIDE_ROOT",
      `Path escapes workspace root: ${candidatePath}`,
    );
  }

  const rawRel = pImpl.relative(normRoot, absPath);
  const relPosix = rawRel ? rawRel.replace(/\\/g, "/") : ".";

  // Validate segments for Windows reserved device names (good practice on all OSes)
  if (relPosix !== ".") {
    for (const seg of relPosix.split("/")) {
      const base = (seg.split(".")[0] ?? "").toLowerCase();
      if (WINDOWS_RESERVED_BASENAMES.has(base)) {
        throw new SandboxError(
          "RESERVED_NAME",
          `Path uses Windows reserved device name "${seg}": ${candidatePath}`,
        );
      }
      // Reject trailing dots or spaces on Windows-incompatible filenames
      if (platform === "win32" && /[. ]$/.test(seg) && seg !== "." && seg !== "..") {
        throw new SandboxError(
          "INVALID_PATH",
          `Path segment has trailing dot/space (invalid on Windows): ${candidatePath}`,
        );
      }
    }
  }

  return { absPath, relPosix };
}

export function isSensitiveRelativePath(relPosix: string): string | null {
  const lower = relPosix.toLowerCase();
  const segments = lower.split("/");

  if (segments.includes(".git")) {
    return "Access to .git/ internals is blocked in GemHUD sandbox (use @Git in Gemini Desktop).";
  }
  if (
    lower === ".gemhud/config.json" ||
    lower.startsWith(".gemhud/snapshots") ||
    lower.startsWith(".gemhud/bin") ||
    lower === ".gemhud/tasks.json" ||
    lower === ".gemhud/metrics.json"
  ) {
    return `Direct access to internal GemHUD state (${relPosix}) is blocked.`;
  }

  const base = segments[segments.length - 1] ?? "";
  if (SENSITIVE_EXACT_NAMES.has(base) || base.startsWith(".env.")) {
    return `Access to sensitive file (${base}) is blocked by sandbox policy.`;
  }
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (base.endsWith(ext)) {
      return `Access to key/certificate file (*${ext}) is blocked by sandbox policy.`;
    }
  }
  return null;
}

export interface SafePathResult {
  absPath: string;
  relPosix: string;
  realPath: string;
}

export interface SafePathOptions {
  allowSensitive?: boolean;
  /** Allow targeting workspace root itself ("."). Default false for write ops. */
  allowRoot?: boolean;
}

/**
 * Full runtime sandbox validation including realpath symlink-escape protection
 * (walks up to deepest existing ancestor for new/dangling paths).
 */
export function resolveSafePath(
  workspaceRoot: string,
  candidatePath: string,
  options: SafePathOptions = {},
): SafePathResult {
  const { absPath, relPosix } = checkLexicalContainment(workspaceRoot, candidatePath);

  if (relPosix === "." && !options.allowRoot) {
    throw new SandboxError("INVALID_PATH", "Target path cannot be the workspace root directory.");
  }

  if (!options.allowSensitive) {
    const reason = isSensitiveRelativePath(relPosix);
    if (reason) {
      throw new SandboxError("SENSITIVE_PATH", reason);
    }
  }

  const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
  const cmpRealRoot =
    process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
  const rootWithSep = cmpRealRoot.endsWith(path.sep)
    ? cmpRealRoot
    : cmpRealRoot + path.sep;

  // Walk up to deepest existing ancestor to resolve symlinks safely
  let cursor = absPath;
  const trailingSegments: string[] = [];
  while (true) {
    if (fs.existsSync(cursor)) {
      break;
    }
    // Check if cursor itself is a dangling symlink!
    try {
      const lst = fs.lstatSync(cursor);
      if (lst.isSymbolicLink()) {
        const target = fs.readlinkSync(cursor);
        const resolvedTarget = path.resolve(path.dirname(cursor), target);
        const cmpTarget =
          process.platform === "win32"
            ? resolvedTarget.toLowerCase()
            : resolvedTarget;
        if (cmpTarget !== cmpRealRoot && !cmpTarget.startsWith(rootWithSep)) {
          throw new SandboxError(
            "SYMLINK_ESCAPE",
            `Dangling symlink escapes workspace root: ${candidatePath} -> ${target}`,
          );
        }
        break;
      }
    } catch (err) {
      if (err instanceof SandboxError) throw err;
      // Truly doesn't exist yet; continue walking upward
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  const realAncestor = fs.realpathSync(cursor);
  const cmpAncestor =
    process.platform === "win32" ? realAncestor.toLowerCase() : realAncestor;
  if (cmpAncestor !== cmpRealRoot && !cmpAncestor.startsWith(rootWithSep)) {
    throw new SandboxError(
      "SYMLINK_ESCAPE",
      `Path resolves outside workspace root via symlink: ${candidatePath}`,
    );
  }

  const realPath =
    trailingSegments.length > 0
      ? path.join(realAncestor, ...trailingSegments)
      : realAncestor;

  const realRel = path.relative(realRoot, realPath).replace(/\\/g, "/");
  if (!options.allowSensitive && realRel && realRel !== ".") {
    const reason = isSensitiveRelativePath(realRel);
    if (reason) {
      throw new SandboxError("SENSITIVE_PATH", reason);
    }
  }

  return { absPath, relPosix: realRel || relPosix, realPath };
}
