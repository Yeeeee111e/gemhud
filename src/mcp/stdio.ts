import { resolveEffectiveWorkspace } from "../core/globalState.js";
import { GemhudQueueEngine } from "../core/queue.js";
import type { TaskMode } from "../core/types.js";
import { handleMcpMessage } from "./protocol.js";

export interface StdioServerOptions {
  /** Explicit pinned workspace root. Omit to follow active-workspace.json dynamically! */
  workspaceRoot?: string;
  defaultMode?: TaskMode;
}

/**
 * Zero-tunnel Local Custom MCP stdio transport for Gemini for Mac Task mode.
 * - Accepts standard newline-delimited JSON-RPC AND LSP-style Content-Length frames.
 * - Emits STRICTLY newline-delimited JSON-RPC on stdout; diagnostics go to stderr only.
 * - When `workspaceRoot` is omitted, dynamically follows ~/.local/share/gemhud/active-workspace.json
 *   on every tool call so users can switch repos without re-adding the connector.
 */
export function startStdioMcpServer(options: StdioServerOptions): void {
  const defaultMode: TaskMode = options.defaultMode ?? "slim";
  const pinnedRoot = options.workspaceRoot;

  const getEngine = () => {
    const effectiveRoot = resolveEffectiveWorkspace(pinnedRoot);
    return new GemhudQueueEngine(effectiveRoot);
  };

  let buffer = Buffer.alloc(0);
  let queue: Promise<void> = Promise.resolve();

  const writeResponse = (obj: unknown) => {
    process.stdout.write(JSON.stringify(obj) + "\n");
  };

  const dispatchParsed = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeResponse({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON." },
        });
        return;
      }

      if (Array.isArray(parsed)) {
        const replies = [];
        for (const item of parsed) {
          const { response } = await handleMcpMessage(item, {
            engine: getEngine,
            source: "mcp_stdio",
            defaultMode,
          });
          if (response) replies.push(response);
        }
        if (replies.length > 0) writeResponse(replies);
        return;
      }

      const { response } = await handleMcpMessage(parsed, {
        engine: getEngine,
        source: "mcp_stdio",
        defaultMode,
      });
      if (response) writeResponse(response);
    });
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      let start = 0;
      while (start < buffer.length && (buffer[start] === 0x0d || buffer[start] === 0x0a)) {
        start++;
      }
      if (start > 0) {
        buffer = buffer.subarray(start);
        if (buffer.length === 0) break;
      }

      const headPreview = buffer.subarray(0, Math.min(32, buffer.length)).toString("ascii");
      if (/^Content-Length:/i.test(headPreview)) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        const sepLen = headerEnd >= 0 ? 4 : -1;
        const altEnd = headerEnd < 0 ? buffer.indexOf("\n\n") : -1;
        const endIdx = headerEnd >= 0 ? headerEnd : altEnd;
        const usedSep = headerEnd >= 0 ? sepLen : 2;
        if (endIdx < 0) break;

        const headerStr = buffer.subarray(0, endIdx).toString("ascii");
        const match = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(endIdx + usedSep);
          continue;
        }
        const length = Number(match[1]);
        const totalNeeded = endIdx + usedSep + length;
        if (buffer.length < totalNeeded) break;

        const body = buffer.subarray(endIdx + usedSep, totalNeeded).toString("utf8");
        buffer = buffer.subarray(totalNeeded);
        dispatchParsed(body);
        continue;
      }

      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx < 0) break;
      const line = buffer.subarray(0, nlIdx).toString("utf8");
      buffer = buffer.subarray(nlIdx + 1);
      dispatchParsed(line);
    }
  };

  process.stdin.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    drainBuffer();
  });

  process.stdin.on("end", () => {
    if (buffer.length > 0) {
      const tail = buffer.toString("utf8").trim();
      buffer = Buffer.alloc(0);
      if (tail) dispatchParsed(tail);
    }
    void queue.then(() => process.exit(0));
  });

  const modeLabel = pinnedRoot ? `pinned=${pinnedRoot}` : "dynamic=active-workspace.json";
  process.stderr.write(`[gemhud] mcp-stdio ready (${modeLabel}, mode=${defaultMode})\n`);
}
