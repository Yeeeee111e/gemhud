import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildStdioStartupCommand } from "../src/core/config.js";
import { GemhudQueueEngine } from "../src/core/queue.js";
import { MAX_COMPACT_REPORT_BYTES } from "../src/core/report.js";
import { startHttpMcpServer } from "../src/mcp/server.js";

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-mcp-"));
  return fn(dir).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test("mcp-stdio works via non-interactive /bin/sh -c with slim ticket mode and <= 3KiB report", async () => {
  await withTempDir(async (root) => {
    fs.writeFileSync(path.join(root, "hello.ts"), "export const greet = 'hi';\n", "utf8");
    const engine = new GemhudQueueEngine(root);
    const task = engine.dispatchTask({
      title: "Update greeting",
      prompt: "Change hi to hello gemhud",
      files: ["hello.ts"],
      mode: "slim",
      risk: "write",
    });

    const cliEntry = path.resolve(process.cwd(), "dist/cli/index.js");
    const startupCmd = buildStdioStartupCommand({
      nodePath: process.execPath,
      cliEntryPath: cliEntry,
      workspaceRoot: root,
      defaultMode: "slim",
    });

    // Simulate Gemini for Mac launching via `/bin/sh -c "<cmd>"` with minimal PATH (no ~/.zshrc)
    const child = spawn("/bin/sh", ["-c", startupCmd], {
      env: { PATH: "/usr/bin:/bin", HOME: os.homedir() },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const replies: Array<Record<string, unknown>> = [];
    let buf = "";
    let stderrBuf = "";
    const waiters: Array<{ resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }> = [];
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      while (waiters.length > 0) {
        waiters.shift()?.reject(new Error(`mcp-stdio exited unexpectedly (code=${code}): ${stderrBuf}`));
      }
    });
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      while (buf.includes("\n")) {
        const idx = buf.indexOf("\n");
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          const waiter = waiters.shift();
          if (waiter) {
            waiter.resolve(parsed);
          } else {
            replies.push(parsed);
          }
        }
      }
    });

    const nextReply = () =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        if (replies.length > 0) {
          resolve(replies.shift()!);
          return;
        }
        waiters.push({ resolve, reject });
      });

    const sendLine = (obj: unknown) => {
      child.stdin.write(JSON.stringify(obj) + "\n");
    };
    const sendContentLength = (obj: unknown) => {
      const body = Buffer.from(JSON.stringify(obj), "utf8");
      child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      child.stdin.write(body);
    };

    try {
      // 1. Initialize handshake (newline-delimited)
      sendLine({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      });
      const r1 = await nextReply();
      assert.equal(r1.id, 1);

      // 2. tools/list via LSP Content-Length framing
      sendContentLength({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const r2 = await nextReply();
      const tools = ((r2.result as { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> }).tools);
      assert.equal(tools.length, 2);
      assert.equal(tools.find((t) => t.name === "claim_task_bundle")?.annotations.readOnlyHint, true);

      // 3. claim_task_bundle (slim ticket mode: NO prepacked dump!)
      sendLine({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "claim_task_bundle", arguments: { task_ids: [task.id] } },
      });
      const r3 = await nextReply();
      const claimText = (r3.result as { content: Array<{ text: string }> }).content[0]!.text;
      const bundle = JSON.parse(claimText) as { bundleId: string; mode: string; tasks: Array<{ ticketPath: string; prepacked?: unknown }> };
      assert.equal(bundle.mode, "slim");
      assert.equal(bundle.tasks[0]?.ticketPath, `.gemhud/tasks/${task.id}.md`);
      assert.equal(bundle.tasks[0]?.prepacked, undefined);

      // 4. submit_task_bundle with huge summary -> MUST stay <= 3 KiB
      sendLine({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "submit_task_bundle",
          arguments: {
            task_ids: [task.id],
            bundle_id: bundle.bundleId,
            summary: "Done! ".repeat(800),
            patches: [
              {
                action: "modify",
                path: "hello.ts",
                edits: [{ target: "hi", replacement: "hello gemhud" }],
              },
            ],
          },
        },
      });
      const r4 = await nextReply();
      const reportText = (r4.result as { content: Array<{ text: string }> }).content[0]!.text;
      assert.ok(Buffer.byteLength(reportText, "utf8") <= MAX_COMPACT_REPORT_BYTES);
      assert.equal(
        fs.readFileSync(path.join(root, "hello.ts"), "utf8"),
        "export const greet = 'hello gemhud';\n",
      );
    } finally {
      child.stdin.end();
      await new Promise((r) => child.once("exit", r));
    }
  });
});

test("pure-file handshake wakes waitForTask without MCP submit", async () => {
  await withTempDir(async (root) => {
    const engine = new GemhudQueueEngine(root);
    const task = engine.dispatchTask({
      title: "Pure file handshake test",
      prompt: "Write report directly",
      mode: "slim",
    });

    const waitPromise = engine.waitForTask(task.id, 5000, 100);
    setTimeout(() => {
      const reportAbs = path.join(root, task.reportPath);
      fs.writeFileSync(
        reportAbs,
        JSON.stringify({
          v: 1,
          id: task.id,
          status: "verified",
          source: "file_handshake",
          summary: "Edited directly via Connected folder",
          filesChanged: [],
          tokensSavedEst: 420,
          timestamp: new Date().toISOString(),
        }),
        "utf8",
      );
    }, 150);

    const done = await waitPromise;
    assert.equal(done.status, "verified");
    assert.equal(done.submittedBy, "file_handshake");
    assert.equal(done.compactReport?.summary, "Edited directly via Connected folder");
  });
});

test("Streamable HTTP supports stateless 2026-07-28, stateful 2025-11-25, and security guards", async () => {
  await withTempDir(async (root) => {
    fs.writeFileSync(path.join(root, "app.ts"), "export const magicNeedle = 42;\n", "utf8");
    const engine = new GemhudQueueEngine(root);
    const task = engine.dispatchTask({
      title: "Full pack test",
      prompt: "Inspect magicNeedle",
      files: ["app.ts"],
      keywords: ["magicNeedle"],
      mode: "full",
    });

    const server = await startHttpMcpServer({
      workspaceRoot: root,
      port: 0,
      defaultMode: "full",
    });

    try {
      // 1. /health ok
      const h = await fetch(`http://${server.host}:${server.port}/health`);
      assert.equal(h.status, 200);

      // 2. Unauthorized /mcp blocked
      const unauth = await fetch(`http://${server.host}:${server.port}/mcp/wrong`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(unauth.status, 401);

      // 3. Evil Origin blocked
      const badOrigin = await fetch(server.localMcpUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(badOrigin.status, 403);

      // 4. Stateless 2026-07-28 call (NO initialize!)
      const stateless = await fetch(server.localMcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2026-07-28",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
            name: "claim_task_bundle",
            arguments: { task_ids: [task.id] },
          },
        }),
      });
      assert.equal(stateless.status, 200);
      assert.equal(stateless.headers.get("mcp-session-id"), null);
      const stBody = (await stateless.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const claimed = JSON.parse(stBody.result.content[0]!.text) as {
        tasks: Array<{ prepacked?: { files: Array<{ path: string }>; matches: Array<{ path: string }> } }>;
      };
      assert.equal(claimed.tasks[0]?.prepacked?.files[0]?.path, "app.ts");
      assert.equal(claimed.tasks[0]?.prepacked?.matches[0]?.path, "app.ts");

      // 5. Legacy 2025-11-25 initialize issues Mcp-Session-Id
      const legacyInit = await fetch(server.localMcpUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-11-25" },
        }),
      });
      assert.equal(legacyInit.status, 200);
      const sid = legacyInit.headers.get("mcp-session-id");
      assert.ok(sid && sid.length > 8);

      // 6. Local /api/state works on loopback, rejects forwarded headers
      const apiOk = await fetch(`http://${server.host}:${server.port}/api/state`);
      assert.equal(apiOk.status, 200);
      const apiBlocked = await fetch(`http://${server.host}:${server.port}/api/state`, {
        headers: { "X-Forwarded-For": "1.2.3.4" },
      });
      assert.equal(apiBlocked.status, 403);
    } finally {
      await server.close();
    }
  });
});
