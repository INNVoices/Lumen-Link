import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeRelativePath, WorkspaceGuard } from "../src/security/path-guard.js";

test("workspace guard allows safe files and blocks traversal and sensitive paths", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-guard-"));
  try {
    await writeFile(path.join(directory, "readme.txt"), "safe");
    const guard = await WorkspaceGuard.create(directory);
    assert.equal(await guard.resolveRead("readme.txt"), path.join(await realpath(directory), "readme.txt"));
    await assert.rejects(() => guard.resolveRead("../outside.txt"), /traversal|Absolute/);
    await assert.rejects(() => guard.resolveWrite(".env"), /sensitive/i);
    await assert.rejects(() => guard.resolveRead(".ssh/id_ed25519"), /sensitive/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("path normalizer blocks Windows-specific escape and device syntax", () => {
  assert.throws(() => normalizeRelativePath("C:\\Windows\\win.ini"), /Absolute|drive/i);
  assert.throws(() => normalizeRelativePath("folder\\..\\secret.txt"), /traversal/i);
  assert.throws(() => normalizeRelativePath("report.txt:stream"), /alternate data streams/i);
  assert.throws(() => normalizeRelativePath("CON"), /reserved windows device names/i);
  assert.equal(normalizeRelativePath("src\\main.ts"), path.join("src", "main.ts"));
});

test("workspace guard rejects symlinks that escape the configured root", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-link-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-outside-"));
  try {
    await writeFile(path.join(outside, "secret.txt"), "outside");
    const link = path.join(directory, "escape.txt");
    try { await symlink(path.join(outside, "secret.txt"), link, "file"); }
    catch { t.skip("The current Windows environment does not permit creating a test symlink"); return; }
    const guard = await WorkspaceGuard.create(directory);
    await assert.rejects(() => guard.resolveRead("escape.txt"), /escapes the configured workspace/);
    await assert.rejects(() => guard.resolveWrite("escape.txt"), /symbolic links/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("directory aliases cannot expose sensitive contents or accept writes", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-sensitive-alias-"));
  try {
    const hidden = path.join(directory, ".git");
    await mkdir(hidden);
    await writeFile(path.join(hidden, "config"), "private repository config");
    await symlink(hidden, path.join(directory, "alias"), process.platform === "win32" ? "junction" : "dir");
    const guard = await WorkspaceGuard.create(directory);
    await assert.rejects(() => guard.resolveDirectory("alias"), /sensitive/i);
    await assert.rejects(() => guard.resolveRead("alias/config"), /sensitive/i);
    await assert.rejects(() => guard.resolveWrite("alias/new-file"), /sensitive/i);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
