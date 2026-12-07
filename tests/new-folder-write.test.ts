import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { WorkspaceGuard } from "../src/security/path-guard.js";
import { ChangeSetManager } from "../src/workspace/change-set-manager.js";

test("a new file in folders that do not exist yet is previewed, then created with its folders on apply", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "lumen-nf-"));
  try {
    const guard = await WorkspaceGuard.create(root);
    const changes = new ChangeSetManager(guard, { maxFiles: 10, maxFileBytes: 100_000, maxTotalBytes: 200_000, ttlMs: 60_000 });
    const preview = await changes.prepare([{ path: "notes/deep/agent.txt", content: "hello\n" }]) as { changeSetId: string };
    await assert.rejects(readFile(path.join(root, "notes")), /ENOENT/, "preview must not touch the disk");
    await changes.apply(preview.changeSetId);
    assert.equal(await readFile(path.join(root, "notes", "deep", "agent.txt"), "utf8"), "hello\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("missing folders are still refused under sensitive names, outside the root and through a link that leaves the root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "lumen-nf-"));
  const outside = await mkdtemp(path.join(tmpdir(), "lumen-out-"));
  try {
    const guard = await WorkspaceGuard.create(root);
    await assert.rejects(guard.resolveWrite(".git/new/x.txt"), /sensitive/);
    await assert.rejects(guard.resolveWrite("../escape/x.txt"), /escape|outside|traversal/i);
    await writeFile(path.join(root, "file.txt"), "x");
    await assert.rejects(guard.resolveWrite("file.txt/sub/x.txt"), /not a directory/);
    let linked = true;
    try { await symlink(outside, path.join(root, "link"), "junction"); } catch { linked = false; }
    if (linked) await assert.rejects(guard.resolveWrite("link/new/x.txt"), /escapes/);
    await mkdir(path.join(root, "ok"));
    assert.equal(await guard.resolveWrite("ok/a/b.txt"), path.join(await guard.root, "ok", "a", "b.txt"));
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});
