import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getGlobalDataDir,
  loadGlobalWorkspaceState,
  resolveEffectiveWorkspace,
  setActiveWorkspace,
} from "../src/core/globalState.js";

test("globalState switches active workspace and deduplicates recent list", () => {
  const prevXdg = process.env.XDG_DATA_HOME;
  const fakeXdg = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-xdg-"));
  const repoA = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-repoA-"));
  const repoB = fs.mkdtempSync(path.join(os.tmpdir(), "gemhud-repoB-"));

  try {
    process.env.XDG_DATA_HOME = fakeXdg;
    assert.equal(getGlobalDataDir("darwin"), path.join(fakeXdg, "gemhud"));

    setActiveWorkspace(repoA);
    assert.equal(resolveEffectiveWorkspace(), fs.realpathSync(repoA));

    setActiveWorkspace(repoB);
    assert.equal(resolveEffectiveWorkspace(), fs.realpathSync(repoB));

    // Switch back to A -> moves to front without duplicating
    setActiveWorkspace(repoA);
    const st = loadGlobalWorkspaceState();
    assert.equal(st.activeWorkspace, fs.realpathSync(repoA));
    assert.equal(st.recentWorkspaces.length, 2);
    assert.equal(st.recentWorkspaces[0], fs.realpathSync(repoA));
    assert.equal(st.recentWorkspaces[1], fs.realpathSync(repoB));

    // Explicit --root still overrides activeWorkspace
    assert.equal(resolveEffectiveWorkspace(repoB), path.resolve(repoB));
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    fs.rmSync(fakeXdg, { recursive: true, force: true });
    fs.rmSync(repoA, { recursive: true, force: true });
    fs.rmSync(repoB, { recursive: true, force: true });
  }
});
