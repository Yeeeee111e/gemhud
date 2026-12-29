import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkLexicalContainment, resolveSafePath, SandboxError } from "../src/core/sandbox.js";

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-sandbox-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("blocks traversal, sensitive files, and symlink escapes", () => {
  withTempDir((root) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret");
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "escape-link.txt"));
      fs.symlinkSync(path.join(outside, "nonexistent.txt"), path.join(root, "dangling-link.txt"));

      assert.throws(() => resolveSafePath(root, "../etc/passwd"), SandboxError);
      assert.throws(() => resolveSafePath(root, path.join(outside, "secret.txt")), SandboxError);
      assert.throws(() => resolveSafePath(root, "src/\0bad.ts"), SandboxError);
      assert.throws(() => resolveSafePath(root, ".env"), SandboxError);
      assert.throws(() => resolveSafePath(root, ".env.production"), SandboxError);
      assert.throws(() => resolveSafePath(root, ".git/config"), SandboxError);
      assert.throws(() => resolveSafePath(root, ".gemhud/config.json"), SandboxError);
      assert.throws(() => resolveSafePath(root, "certs/server.key"), SandboxError);
      assert.throws(() => resolveSafePath(root, "escape-link.txt"), (err: unknown) => {
        return err instanceof SandboxError && err.code === "SYMLINK_ESCAPE";
      });
      assert.throws(() => resolveSafePath(root, "dangling-link.txt"), (err: unknown) => {
        return err instanceof SandboxError && err.code === "SYMLINK_ESCAPE";
      });

      const ok = resolveSafePath(root, "src/index.ts");
      assert.equal(ok.relPosix, "src/index.ts");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("enforces Windows drive-letter, case-insensitive, UNC, and reserved name rules", () => {
  const winRoot = "C:\\Users\\Dev\\MyRepo";

  const ok = checkLexicalContainment(winRoot, "c:\\users\\dev\\myrepo\\src\\app.ts", "win32");
  assert.equal(ok.relPosix, "src/app.ts");

  const okSlash = checkLexicalContainment(winRoot, "src/utils\\math.ts", "win32");
  assert.equal(okSlash.relPosix, "src/utils/math.ts");

  assert.throws(
    () => checkLexicalContainment(winRoot, "D:\\Other\\file.ts", "win32"),
    (err: unknown) => err instanceof SandboxError && err.code === "OUTSIDE_ROOT",
  );
  assert.throws(
    () => checkLexicalContainment(winRoot, "..\\secret.txt", "win32"),
    (err: unknown) => err instanceof SandboxError && err.code === "OUTSIDE_ROOT",
  );
  assert.throws(
    () => checkLexicalContainment(winRoot, "\\\\server\\share\\file.ts", "win32"),
    (err: unknown) => err instanceof SandboxError && err.code === "OUTSIDE_ROOT",
  );
  assert.throws(
    () => checkLexicalContainment(winRoot, "src/CON.txt", "win32"),
    (err: unknown) => err instanceof SandboxError && err.code === "RESERVED_NAME",
  );
  assert.throws(
    () => checkLexicalContainment(winRoot, "src/NUL", "win32"),
    (err: unknown) => err instanceof SandboxError && err.code === "RESERVED_NAME",
  );
  assert.throws(
    () => checkLexicalContainment("/tmp/repo", "C:\\Windows\\System32\\cmd.exe", "darwin"),
    (err: unknown) => err instanceof SandboxError && err.code === "OUTSIDE_ROOT",
  );
});
