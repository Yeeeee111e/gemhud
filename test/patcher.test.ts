import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyAtomicPatch, PatchError, rollbackSnapshot } from "../src/core/patcher.js";

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-patcher-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("applies multi-file atomic patch, preserves CRLF, and rolls back cleanly", () => {
  withTempDir((root) => {
    const crlfOriginal = "line1\r\nexport const v = 1;\r\nline3\r\n";
    const deleteOriginal = "remove me\n";
    fs.writeFileSync(path.join(root, "win.ts"), crlfOriginal, "utf8");
    fs.writeFileSync(path.join(root, "old.txt"), deleteOriginal, "utf8");

    const manifest = applyAtomicPatch({
      workspaceRoot: root,
      operations: [
        {
          action: "modify",
          path: "win.ts",
          edits: [{ target: "line1\nexport const v = 1;", replacement: "line1\nexport const v = 2;" }],
        },
        {
          action: "create",
          path: "nested/new.ts",
          content: "export const created = true;\n",
        },
        {
          action: "delete",
          path: "old.txt",
        },
      ],
    });

    // Verify CRLF preserved even though edit anchor used LF
    assert.equal(
      fs.readFileSync(path.join(root, "win.ts"), "utf8"),
      "line1\r\nexport const v = 2;\r\nline3\r\n",
    );
    assert.equal(
      fs.readFileSync(path.join(root, "nested/new.ts"), "utf8"),
      "export const created = true;\n",
    );
    assert.equal(fs.existsSync(path.join(root, "old.txt")), false);

    // Verify trailing newline does not inflate added line count (+1/-0, not +2/-0)
    const createEntry = manifest.entries.find((e) => e.relPath === "nested/new.ts");
    assert.equal(createEntry?.added, 1);
    assert.equal(createEntry?.removed, 0);

    // Exact rollback
    const rb = rollbackSnapshot(root, manifest.txId);
    assert.equal(rb.manifest.txId, manifest.txId);
    assert.equal(fs.readFileSync(path.join(root, "win.ts"), "utf8"), crlfOriginal);
    assert.equal(fs.readFileSync(path.join(root, "old.txt"), "utf8"), deleteOriginal);
    assert.equal(fs.existsSync(path.join(root, "nested/new.ts")), false);

    // Cannot rollback twice
    assert.throws(
      () => rollbackSnapshot(root, manifest.txId),
      (err: unknown) => err instanceof PatchError && err.code === "ALREADY_ROLLED_BACK",
    );
  });
});

test("rejects partial failure before touching any file on disk", () => {
  withTempDir((root) => {
    fs.writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n", "utf8");
    assert.throws(
      () =>
        applyAtomicPatch({
          workspaceRoot: root,
          operations: [
            {
              action: "modify",
              path: "a.ts",
              edits: [{ target: "a = 1", replacement: "a = 99" }],
            },
            {
              action: "modify",
              path: "missing.ts",
              edits: [{ target: "x", replacement: "y" }],
            },
          ],
        }),
      (err: unknown) => err instanceof PatchError && err.code === "FILE_NOT_FOUND",
    );

    // First file must be untouched!
    assert.equal(fs.readFileSync(path.join(root, "a.ts"), "utf8"), "export const a = 1;\n");
  });
});

test("rejects duplicate paths and ambiguous anchors", () => {
  withTempDir((root) => {
    fs.writeFileSync(path.join(root, "dup.txt"), "foo\nfoo\n", "utf8");
    assert.throws(
      () =>
        applyAtomicPatch({
          workspaceRoot: root,
          operations: [
            { action: "modify", path: "dup.txt", content: "1\n" },
            { action: "modify", path: "./dup.txt", content: "2\n" },
          ],
        }),
      (err: unknown) => err instanceof PatchError && err.code === "DUPLICATE_PATH",
    );

    assert.throws(
      () =>
        applyAtomicPatch({
          workspaceRoot: root,
          operations: [
            { action: "modify", path: "dup.txt", edits: [{ target: "foo", replacement: "bar" }] },
          ],
        }),
      (err: unknown) => err instanceof PatchError && err.code === "ANCHOR_AMBIGUOUS",
    );
  });
});
