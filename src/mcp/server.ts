import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildStdioStartupCommand, getGemhudDir, loadOrInitConfig } from "../core/config.js";
import {
  getActiveWorkspaceFilePath,
  getGlobalRuntimeDir,
  loadGlobalWorkspaceState,
  setActiveWorkspace,
} from "../core/globalState.js";
import { GemhudQueueEngine } from "../core/queue.js";
import type { GemhudEvent, TaskMode } from "../core/types.js";
import {
  probeHealthUrl,
  resolveCloudflaredBinary,
  startCloudflaredQuickTunnel,
  type TunnelHandle,
} from "../tunnel/manager.js";
import { handleMcpMessage } from "./protocol.js";

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_CLI_ENTRY = path.resolve(path.dirname(__filename), "..", "cli", "index.js");

export interface HttpServerHandle {
  server: http.Server;
  host: string;
  port: number;
  token: string;
  localMcpUrl: string;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB safety cap

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body exceeds 8 MiB limit."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]") {
      return true;
    }
    if (
      u.hostname === "gemini.google.com" ||
      u.hostname.endsWith(".google.com") ||
      u.hostname.endsWith(".googleusercontent.goog")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function safeFileStamp(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function safeReportsStamp(workspaceRoot: string): string {
  const reportsDir = path.join(getGemhudDir(workspaceRoot), "reports");
  try {
    return fs
      .readdirSync(reportsDir)
      .sort()
      .map((name) => `${name}=${safeFileStamp(path.join(reportsDir, name))}`)
      .join("|");
  } catch {
    return "";
  }
}

export async function startHttpMcpServer(options: {
  workspaceRoot: string;
  host?: string;
  port?: number;
  token?: string;
  defaultMode?: TaskMode;
}): Promise<HttpServerHandle> {
  let currentRoot = path.resolve(options.workspaceRoot);
  const cfg = loadOrInitConfig(currentRoot, {
    ...(options.host ? { host: options.host } : {}),
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.token ? { token: options.token } : {}),
  });
  let engine = new GemhudQueueEngine(cfg.workspaceRoot);
  let activeTunnel: TunnelHandle | null = null;
  let tunnelInfo: { provider: string; publicUrl: string; mcpUrl: string; startedAt: string; healthy: boolean } | null = null;

  const host = options.host ?? cfg.host;
  const port = options.port ?? cfg.port;
  const token = options.token ?? cfg.token;
  const mcpPath = `/mcp/${token}`;
  const defaultMode: TaskMode = options.defaultMode ?? "full";

  const sessions = new Map<string, number>();
  const sseClients = new Set<http.ServerResponse>();

  const broadcast = (event: GemhudEvent | { type: string; timestamp: string; data?: unknown }) => {
    const frame = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const attachEngine = (nextRoot: string) => {
    engine.off("event", broadcast);
    currentRoot = path.resolve(nextRoot);
    engine = new GemhudQueueEngine(currentRoot);
    engine.on("event", broadcast);
  };
  engine.on("event", broadcast);

  // Cross-process sync timer so external CLI `dispatch` and Gemini for Mac `mcp-stdio`
  // immediately notify connected Swift Floating HUD clients over SSE.
  let lastTasksStamp = safeFileStamp(engine.store.tasksPath);
  let lastReportsStamp = safeReportsStamp(currentRoot);
  let lastGlobalStamp = safeFileStamp(getActiveWorkspaceFilePath());

  const syncTimer = setInterval(() => {
    if (sseClients.size === 0) return;

    const gStamp = safeFileStamp(getActiveWorkspaceFilePath());
    if (gStamp !== lastGlobalStamp) {
      lastGlobalStamp = gStamp;
      const gs = loadGlobalWorkspaceState();
      if (gs.activeWorkspace && gs.activeWorkspace !== currentRoot && fs.existsSync(gs.activeWorkspace)) {
        attachEngine(gs.activeWorkspace);
        lastTasksStamp = safeFileStamp(engine.store.tasksPath);
        lastReportsStamp = safeReportsStamp(currentRoot);
        broadcast({
          type: "workspace_changed",
          timestamp: new Date().toISOString(),
          data: { workspaceRoot: currentRoot },
        });
      }
    }

    // Sync any pure-file handshake reports too
    const extUpdated = engine.syncExternalReports();
    const tStamp = safeFileStamp(engine.store.tasksPath);
    const rStamp = safeReportsStamp(currentRoot);
    if (extUpdated.length > 0 || tStamp !== lastTasksStamp || rStamp !== lastReportsStamp) {
      lastTasksStamp = tStamp;
      lastReportsStamp = rStamp;
      broadcast({
        type: "state_changed",
        timestamp: new Date().toISOString(),
        data: { workspaceRoot: currentRoot },
      });
    }
  }, 600);
  syncTimer.unref();

  const buildStdioCommand = (dynamic: boolean) => {
    const runtimeEntry = path.join(getGlobalRuntimeDir(), "dist", "cli", "index.js");
    const entry = fs.existsSync(runtimeEntry) ? runtimeEntry : DEFAULT_CLI_ENTRY;
    return buildStdioStartupCommand({
      cliEntryPath: entry,
      workspaceRoot: dynamic ? undefined : currentRoot,
      defaultMode: "slim",
    });
  };

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? "/";
    let url: URL;
    try {
      url = new URL(rawUrl, `http://${req.headers.host ?? "127.0.0.1"}`);
    } catch {
      sendJson(res, 400, { error: "Invalid URL" });
      return;
    }

    const method = req.method ?? "GET";
    const pathname = url.pathname;

    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin)) {
      sendJson(res, 403, { error: "Origin not allowed" });
      return;
    }

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": origin ?? "*",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
        "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
      });
      res.end();
      return;
    }

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        service: "gemhud",
        version: "0.2.0",
        transport: "streamable-http",
        protocolModes: ["2026-07-28", "2025-11-25"],
        workspaceRoot: currentRoot,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (method === "GET" && pathname === "/.well-known/oauth-authorization-server") {
      sendJson(res, 404, {
        error: "oauth_not_configured",
        message:
          "GemHUD uses high-entropy secret path URLs (/mcp/<token>) over HTTPS Quick Tunnel without OAuth. For zero-tunnel desktop usage, prefer `gemhud mcp-stdio` in Gemini for Mac.",
      });
      return;
    }

    if (pathname === mcpPath) {
      if (method === "DELETE") {
        const sid = req.headers["mcp-session-id"];
        if (typeof sid === "string") sessions.delete(sid);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === "GET") {
        sendJson(
          res,
          405,
          { error: "Method Not Allowed: use POST for Streamable HTTP JSON-RPC requests." },
          { Allow: "POST, DELETE, OPTIONS" },
        );
        return;
      }

      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "POST, DELETE, OPTIONS" });
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readBody(req);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : "Payload too large" });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON." },
        });
        return;
      }

      const headerVersion =
        typeof req.headers["mcp-protocol-version"] === "string"
          ? req.headers["mcp-protocol-version"]
          : undefined;
      const incomingSessionId =
        typeof req.headers["mcp-session-id"] === "string"
          ? req.headers["mcp-session-id"]
          : undefined;

      const ctx = {
        engine: () => engine,
        source: "mcp_http" as const,
        defaultMode,
        headerProtocolVersion: headerVersion,
      };

      const extraHeaders: Record<string, string> = {};
      if (origin) {
        extraHeaders["Access-Control-Allow-Origin"] = origin;
        extraHeaders["Access-Control-Expose-Headers"] = "Mcp-Session-Id, MCP-Protocol-Version";
      }

      if (Array.isArray(parsed)) {
        const replies = [];
        let lastVersion = "2025-11-25";
        for (const item of parsed) {
          const { response, protocolVersion } = await handleMcpMessage(item, ctx);
          lastVersion = protocolVersion;
          if (response) replies.push(response);
        }
        extraHeaders["MCP-Protocol-Version"] = lastVersion;
        if (replies.length === 0) {
          res.writeHead(202, extraHeaders);
          res.end();
          return;
        }
        sendJson(res, 200, replies, extraHeaders);
        return;
      }

      const { response, protocolVersion } = await handleMcpMessage(parsed, ctx);
      extraHeaders["MCP-Protocol-Version"] = protocolVersion;

      const isInit =
        parsed &&
        typeof parsed === "object" &&
        (parsed as { method?: unknown }).method === "initialize";
      if (isInit && protocolVersion !== "2026-07-28") {
        const sid = incomingSessionId ?? crypto.randomUUID();
        sessions.set(sid, Date.now());
        extraHeaders["Mcp-Session-Id"] = sid;
      } else if (incomingSessionId && sessions.has(incomingSessionId)) {
        extraHeaders["Mcp-Session-Id"] = incomingSessionId;
      }

      if (!response) {
        res.writeHead(202, extraHeaders);
        res.end();
        return;
      }
      sendJson(res, 200, response, extraHeaders);
      return;
    }

    if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
      sendJson(res, 401, {
        error: "Unauthorized MCP endpoint. Use the full tokenized URL /mcp/<token>.",
      });
      return;
    }

    // Local Control Plane API for CLI & Phase 2 macOS Floating HUD
    const remote = req.socket.remoteAddress ?? "";
    const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    const isTunneled = Boolean(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]);
    if (pathname.startsWith("/api/")) {
      if (!isLoopback || isTunneled) {
        sendJson(res, 403, { error: "Local API is restricted to loopback access only." });
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        const gs = loadGlobalWorkspaceState();
        const cfBin = resolveCloudflaredBinary(currentRoot);
        sendJson(res, 200, {
          workspaceRoot: currentRoot,
          activeWorkspace: gs.activeWorkspace ?? currentRoot,
          recentWorkspaces: gs.recentWorkspaces.length > 0 ? gs.recentWorkspaces : [currentRoot],
          host,
          port,
          tasks: engine.listTasks(),
          metrics: engine.getMetrics(),
          snapshots: engine.listSnapshots(),
          stdioCommand: buildStdioCommand(true),
          stdioPinnedCommand: buildStdioCommand(false),
          cloudflaredAvailable: Boolean(cfBin),
          tunnel: tunnelInfo ?? (engine.getConfig().tunnel ? { ...engine.getConfig().tunnel!, healthy: false } : null),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, workspaceRoot: currentRoot })}\n\n`);
        sseClients.add(res);
        req.on("close", () => {
          sseClients.delete(res);
        });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/diff/")) {
        const txId = decodeURIComponent(pathname.slice("/api/diff/".length));
        try {
          const diff = engine.getDiff(txId);
          sendJson(res, 200, { txId, diff });
        } catch (err) {
          sendJson(res, 404, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/workspace") {
        try {
          const body = JSON.parse(await readBody(req)) as { path?: string };
          if (!body.path || typeof body.path !== "string") {
            sendJson(res, 400, { error: "path is required." });
            return;
          }
          const updated = setActiveWorkspace(body.path);
          attachEngine(updated.activeWorkspace!);
          lastGlobalStamp = safeFileStamp(getActiveWorkspaceFilePath());
          lastTasksStamp = safeFileStamp(engine.store.tasksPath);
          lastReportsStamp = safeReportsStamp(currentRoot);
          broadcast({
            type: "workspace_changed",
            timestamp: new Date().toISOString(),
            data: { workspaceRoot: currentRoot, recentWorkspaces: updated.recentWorkspaces },
          });
          sendJson(res, 200, updated);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/tunnel/start") {
        if (activeTunnel) {
          sendJson(res, 200, tunnelInfo);
          return;
        }
        try {
          const actualAddr = server.address();
          const actualPort = typeof actualAddr === "object" && actualAddr ? actualAddr.port : port;
          activeTunnel = await startCloudflaredQuickTunnel({
            workspaceRoot: currentRoot,
            localPort: actualPort,
            token,
          });
          const healthy = await probeHealthUrl(activeTunnel.publicUrl, 8000);
          tunnelInfo = {
            provider: activeTunnel.provider,
            publicUrl: activeTunnel.publicUrl,
            mcpUrl: activeTunnel.mcpUrl,
            startedAt: new Date().toISOString(),
            healthy,
          };
          broadcast({
            type: "tunnel_updated",
            timestamp: new Date().toISOString(),
            data: tunnelInfo,
          });
          sendJson(res, 200, tunnelInfo);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/tunnel/stop") {
        if (activeTunnel) {
          activeTunnel.stop();
          activeTunnel = null;
        }
        tunnelInfo = null;
        broadcast({
          type: "tunnel_updated",
          timestamp: new Date().toISOString(),
          data: null,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/dispatch") {
        try {
          const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
          const title = typeof body.title === "string" ? body.title : "";
          const prompt = typeof body.prompt === "string" ? body.prompt : "";
          if (!title || !prompt) {
            sendJson(res, 400, { error: "title and prompt are required." });
            return;
          }
          const task = engine.dispatchTask({
            title,
            prompt,
            mode: body.mode === "full" || body.mode === "slim" ? body.mode : undefined,
            risk: body.risk === "read" || body.risk === "write" || body.risk === "verify" ? body.risk : undefined,
            files: Array.isArray(body.files) ? (body.files as string[]) : undefined,
            keywords: Array.isArray(body.keywords) ? (body.keywords as string[]) : undefined,
            errorLog: typeof body.errorLog === "string" ? body.errorLog : undefined,
            acceptance: Array.isArray(body.acceptance) ? (body.acceptance as string[]) : undefined,
            verifyCommand: typeof body.verifyCommand === "string" ? body.verifyCommand : undefined,
          });
          sendJson(res, 201, task);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/rollback") {
        try {
          const body = JSON.parse(await readBody(req)) as { txId?: string };
          const result = engine.rollback(body.txId ?? "last");
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
    }

    sendJson(res, 404, { error: "Not found" });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const localMcpUrl = `http://${host}:${actualPort}/mcp/${token}`;

  return {
    server,
    host,
    port: actualPort,
    token,
    localMcpUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        clearInterval(syncTimer);
        if (activeTunnel) {
          activeTunnel.stop();
          activeTunnel = null;
        }
        engine.off("event", broadcast);
        for (const c of sseClients) {
          try {
            c.end();
          } catch {
            // ignore
          }
        }
        sseClients.clear();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
