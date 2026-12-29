import type { GemhudQueueEngine } from "../core/queue.js";
import type { HandshakeSource, TaskMode } from "../core/types.js";
import { executeGemhudTool, GEMHUD_MCP_TOOLS } from "./tools.js";

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
] as const;

export const DEFAULT_LEGACY_PROTOCOL_VERSION = "2025-11-25";

export const SERVER_INFO = {
  name: "gemhud",
  version: "0.1.0",
};

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpDispatchContext {
  engine: GemhudQueueEngine | (() => GemhudQueueEngine);
  source: HandshakeSource;
  defaultMode?: TaskMode;
  headerProtocolVersion?: string;
}

function negotiateVersion(
  reqParams?: Record<string, unknown>,
  headerVersion?: string,
): string {
  const meta = reqParams?._meta as Record<string, unknown> | undefined;
  const metaVersion =
    typeof meta?.["io.modelcontextprotocol/protocolVersion"] === "string"
      ? (meta["io.modelcontextprotocol/protocolVersion"] as string)
      : undefined;
  const requested =
    metaVersion ??
    (typeof reqParams?.protocolVersion === "string"
      ? (reqParams.protocolVersion as string)
      : undefined) ??
    headerVersion;

  if (requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_LEGACY_PROTOCOL_VERSION;
}

/**
 * Dual-mode MCP JSON-RPC handler:
 * - Supports stateless 2026-07-28 requests (no initialize handshake required).
 * - Supports legacy 2025-03-26 ~ 2025-11-25 initialize handshake cleanly.
 * Returns null for JSON-RPC notifications (no `id` field).
 */
export async function handleMcpMessage(
  msg: unknown,
  ctx: McpDispatchContext,
): Promise<{ response: JsonRpcResponse | null; protocolVersion: string }> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return {
      protocolVersion: DEFAULT_LEGACY_PROTOCOL_VERSION,
      response: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request object." },
      },
    };
  }

  const req = msg as JsonRpcRequest;
  const hasId = Object.prototype.hasOwnProperty.call(req, "id");
  const id = hasId ? (req.id ?? null) : null;
  const version = negotiateVersion(req.params, ctx.headerProtocolVersion);

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return {
      protocolVersion: version,
      response: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Expected jsonrpc='2.0' and string method." },
      },
    };
  }

  // Notifications carry no `id` and expect no JSON-RPC reply
  if (!hasId || req.method.startsWith("notifications/")) {
    return { protocolVersion: version, response: null };
  }

  switch (req.method) {
    case "initialize": {
      return {
        protocolVersion: version,
        response: {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: version,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
            instructions:
              "GemHUD Two-Step Folded Protocol: use claim_task_bundle once to pull pending work (in slim mode, read files directly from Connected folders), and submit_task_bundle once to apply atomic patches with rollback snapshots and emit a <= 3 KiB report.",
          },
        },
      };
    }

    case "ping": {
      return {
        protocolVersion: version,
        response: { jsonrpc: "2.0", id, result: {} },
      };
    }

    case "tools/list": {
      return {
        protocolVersion: version,
        response: {
          jsonrpc: "2.0",
          id,
          result: {
            tools: GEMHUD_MCP_TOOLS,
          },
        },
      };
    }

    case "tools/call": {
      const toolName =
        typeof req.params?.name === "string" ? (req.params.name as string) : "";
      const toolArgs =
        req.params?.arguments && typeof req.params.arguments === "object" && !Array.isArray(req.params.arguments)
          ? (req.params.arguments as Record<string, unknown>)
          : {};
      if (!toolName) {
        return {
          protocolVersion: version,
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "tools/call requires params.name." },
          },
        };
      }
      const resolvedEngine = typeof ctx.engine === "function" ? ctx.engine() : ctx.engine;
      const result = await executeGemhudTool({
        engine: resolvedEngine,
        name: toolName,
        args: toolArgs,
        source: ctx.source,
        defaultMode: ctx.defaultMode,
      });
      return {
        protocolVersion: version,
        response: {
          jsonrpc: "2.0",
          id,
          result,
        },
      };
    }

    case "resources/list": {
      return {
        protocolVersion: version,
        response: { jsonrpc: "2.0", id, result: { resources: [] } },
      };
    }

    case "prompts/list": {
      return {
        protocolVersion: version,
        response: { jsonrpc: "2.0", id, result: { prompts: [] } },
      };
    }

    default: {
      return {
        protocolVersion: version,
        response: {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        },
      };
    }
  }
}
