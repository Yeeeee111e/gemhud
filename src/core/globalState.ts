import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface GlobalWorkspaceState {
  version: 1;
  activeWorkspace: string | null;
  recentWorkspaces: string[];
  updatedAt: string;
}

/**
 * Cross-platform global data directory:
 * - macOS / Linux: $XDG_DATA_HOME/gemhud or ~/.local/share/gemhud
 * - Windows: %LOCALAPPDATA%\gemhud or %APPDATA%\gemhud
 */
export function getGlobalDataDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA ||
      process.env.APPDATA ||
      path.win32.join(os.homedir(), "AppData", "Local");
    return path.win32.join(localAppData, "gemhud");
  }
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg && xdg.trim().length > 0) {
    return path.join(xdg, "gemhud");
  }
  return path.join(os.homedir(), ".local", "share", "gemhud");
}

export function getGlobalRuntimeDir(): string {
  return path.join(getGlobalDataDir(), "runtime");
}

export function getActiveWorkspaceFilePath(): string {
  return path.join(getGlobalDataDir(), "active-workspace.json");
}

function emptyState(): GlobalWorkspaceState {
  return {
    version: 1,
    activeWorkspace: null,
    recentWorkspaces: [],
    updatedAt: new Date().toISOString(),
  };
}

export function loadGlobalWorkspaceState(): GlobalWorkspaceState {
  const file = getActiveWorkspaceFilePath();
  if (!fs.existsSync(file)) return emptyState();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<GlobalWorkspaceState>;
    const recent = Array.isArray(parsed.recentWorkspaces)
      ? parsed.recentWorkspaces.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
    return {
      version: 1,
      activeWorkspace:
        typeof parsed.activeWorkspace === "string" && parsed.activeWorkspace.trim().length > 0
          ? path.resolve(parsed.activeWorkspace)
          : null,
      recentWorkspaces: recent.map((p) => path.resolve(p)),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return emptyState();
  }
}

export function saveGlobalWorkspaceState(state: GlobalWorkspaceState): void {
  const dir = getGlobalDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = getActiveWorkspaceFilePath();
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  const next: GlobalWorkspaceState = {
    version: 1,
    activeWorkspace: state.activeWorkspace ? path.resolve(state.activeWorkspace) : null,
    recentWorkspaces: state.recentWorkspaces.slice(0, 12),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

/**
 * Validates and registers a workspace directory as active in active-workspace.json.
 */
export function setActiveWorkspace(workspacePath: string): GlobalWorkspaceState {
  const resolved = path.resolve(workspacePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Workspace directory does not exist: ${resolved}`);
  }
  const real = fs.realpathSync(resolved);
  const st = fs.statSync(real);
  if (!st.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${real}`);
  }

  const current = loadGlobalWorkspaceState();
  const dedupCmp = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const filtered = current.recentWorkspaces.filter((p) => dedupCmp(p) !== dedupCmp(real));
  const next: GlobalWorkspaceState = {
    version: 1,
    activeWorkspace: real,
    recentWorkspaces: [real, ...filtered].slice(0, 12),
    updatedAt: new Date().toISOString(),
  };
  saveGlobalWorkspaceState(next);
  return next;
}

/**
 * Resolves the effective workspace root:
 * 1. Explicit `--root` flag (highest priority)
 * 2. Dynamic `activeWorkspace` from ~/.local/share/gemhud/active-workspace.json
 * 3. Current working directory fallback
 */
export function resolveEffectiveWorkspace(explicitRoot?: string): string {
  if (explicitRoot && explicitRoot.trim().length > 0) {
    return path.resolve(explicitRoot);
  }
  const state = loadGlobalWorkspaceState();
  if (state.activeWorkspace && fs.existsSync(state.activeWorkspace)) {
    try {
      if (fs.statSync(state.activeWorkspace).isDirectory()) {
        return fs.realpathSync(state.activeWorkspace);
      }
    } catch {
      // Fallback cleanly to cwd
    }
  }
  return path.resolve(process.cwd());
}
