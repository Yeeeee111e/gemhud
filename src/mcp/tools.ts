import type { GemhudQueueEngine } from "../core/queue.js";
import type { HandshakeSource, PatchOperation, TaskMode } from "../core/types.js";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

export const GEMHUD_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "claim_task_bundle",
    description:
      "Claim 1 or more pending GemHUD tasks in a single call (Two-Step Folded Protocol). " +
      "In 'slim' mode (default for Gemini Desktop + Connected folders), returns concise task tickets and target file paths so you read files directly from your connected folder without bloating context. " +
      "In 'full' mode (for Gemini Web / remote HTTP), returns pre-packed directory tree, file snippets, and keyword hits in one shot.",
    inputSchema: {
      type: "object",
      properties: {
        task_ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional specific task IDs to claim. Omit to pull the next pending tasks in batch.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          default: 5,
          description: "Maximum number of pending tasks to claim in one bundle (default 5).",
        },
        mode: {
          type: "string",
          enum: ["slim", "full"],
          description:
            "Override packing mode: 'slim' for local Connected folders, 'full' for pre-packed remote context.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: "Claim Task Bundle",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "submit_task_bundle",
    description:
      "Submit completion for 1 or more claimed GemHUD tasks in a single call (Two-Step Folded Protocol). " +
      "Optionally applies a multi-file atomic patch (validated inside workspace sandbox with automatic rollback snapshot before writing), runs an allowlisted verification command, and returns a <= 3 KiB compact JSON briefing to wake up the primary IDE.",
    inputSchema: {
      type: "object",
      required: ["task_ids", "summary"],
      properties: {
        task_ids: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "Task IDs being completed by this submission.",
        },
        bundle_id: {
          type: "string",
          description: "Optional bundleId returned by claim_task_bundle.",
        },
        summary: {
          type: "string",
          description: "Concise summary of completed changes and any caveats.",
        },
        patches: {
          type: "array",
          description:
            "Optional atomic multi-file patch batch. Leave empty if files were already edited directly via Connected folders.",
          items: {
            type: "object",
            required: ["action", "path"],
            properties: {
              action: { type: "string", enum: ["create", "modify", "delete"] },
              path: {
                type: "string",
                description: "Path relative to workspace root (must stay inside sandbox).",
              },
              content: {
                type: "string",
                description: "Full content for create or full replacement for modify.",
              },
              overwrite: {
                type: "boolean",
                description: "Allow overwriting an existing file on create (default false).",
              },
              edits: {
                type: "array",
                description: "Exact anchor replacements for modify (mutually exclusive with content). CRLF/LF safe.",
                items: {
                  type: "object",
                  required: ["target", "replacement"],
                  properties: {
                    target: { type: "string" },
                    replacement: { type: "string" },
                    replaceAll: { type: "boolean" },
                  },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
        run_verify: {
          type: "boolean",
          default: false,
          description: "Run the task's allowlisted verification command after patching.",
        },
        verify_command: {
          type: "string",
          description: "Optional explicit allowlisted verification command (requires run_verify=true).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: "Submit Task Bundle",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
];

export interface ToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export async function executeGemhudTool(options: {
  engine: GemhudQueueEngine;
  name: string;
  args: Record<string, unknown>;
  source: HandshakeSource;
  defaultMode?: TaskMode;
}): Promise<ToolCallResult> {
  const { engine, name, args, source, defaultMode } = options;

  try {
    if (name === "claim_task_bundle") {
      const taskIds = Array.isArray(args.task_ids)
        ? args.task_ids.filter((x): x is string => typeof x === "string")
        : undefined;
      const limit = typeof args.limit === "number" ? args.limit : 5;
      const mode: TaskMode | undefined =
        args.mode === "slim" || args.mode === "full" ? args.mode : defaultMode;

      const bundle = engine.claimTaskBundle({ taskIds, limit, mode, source });
      return {
        content: [{ type: "text", text: JSON.stringify(bundle, null, 2) }],
      };
    }

    if (name === "submit_task_bundle") {
      const taskIds = Array.isArray(args.task_ids)
        ? args.task_ids.filter((x): x is string => typeof x === "string")
        : [];
      const summary = typeof args.summary === "string" ? args.summary : "";
      const bundleId = typeof args.bundle_id === "string" ? args.bundle_id : undefined;
      const patches = Array.isArray(args.patches)
        ? (args.patches as PatchOperation[])
        : undefined;
      const runVerify = Boolean(args.run_verify);
      const verifyCommand =
        typeof args.verify_command === "string" ? args.verify_command : undefined;

      const res = await engine.submitTaskBundle({
        taskIds,
        bundleId,
        summary,
        patches,
        runVerify,
        verifyCommand,
        source,
      });

      return {
        content: [{ type: "text", text: res.reportJson }],
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown GemHUD tool: ${name}` }],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ error: message, tool: name }),
        },
      ],
    };
  }
}
