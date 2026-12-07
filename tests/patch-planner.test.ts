import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ChangeSetManager } from "../src/workspace/change-set-manager.js";
import { PatchPlanner } from "../src/workspace/patch-planner.js";
import { WorkspaceService } from "../src/workspace/workspace-service.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function setup(root: string) {
  const workspace = await WorkspaceService.create(root, {
    readMaxBytes: 256_000, searchMaxFiles: 100, maxSearchBytes: 1_000_000, maxOutputBytes: 8_192
  });
  const changes = new ChangeSetManager(workspace.guard, {
    maxFileBytes: 256_000, maxTotalBytes: 512_000, maxFiles: 20, ttlMs: 60_000
  });
  return { workspace, changes, planner: new PatchPlanner(workspace, changes) };
}

test("Codex-style patch is previewed then applied with a read hash", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-patch-"));
  try {
    const file = path.join(directory, "hello.txt");
    await writeFile(file, "before\n");
    const { changes, planner } = await setup(directory);
    const patch = "*** Begin Patch\n*** Update File: hello.txt\n@@\n-before\n+after\n*** End Patch";
    const preview = await planner.prepare(patch, { "hello.txt": hash("before\n") });
    assert.match(String(preview.diff), /\+after/);
    await changes.apply(String(preview.changeSetId));
    assert.equal(await readFile(file, "utf8"), "after\n");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("unified diff updates a file and verifies hunk context", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-unified-patch-"));
  try {
    const file = path.join(directory, "hello.txt");
    await writeFile(file, "first\nsecond\n");
    const { changes, planner } = await setup(directory);
    const patch = "--- a/hello.txt\n+++ b/hello.txt\n@@ -1,1 +1,1 @@\n-first\n+one\n";
    const preview = await planner.prepare(patch, { "hello.txt": hash("first\nsecond\n") });
    await changes.apply(String(preview.changeSetId));
    assert.equal(await readFile(file, "utf8"), "one\nsecond\n");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("unified diff can create a file and insert at the start", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-unified-create-"));
  try {
    const { changes, planner } = await setup(directory);
    const patch = "--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+first\n+second\n";
    const preview = await planner.prepare(patch, {});
    await changes.apply(String(preview.changeSetId));
    assert.equal(await readFile(path.join(directory, "new.txt"), "utf8"), "first\nsecond");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("patch planner blocks deletion, stale context and paths outside the workspace", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-patch-guard-"));
  try {
    const { planner } = await setup(directory);
    await assert.rejects(() => planner.prepare("*** Begin Patch\n*** Delete File: file.txt\n*** End Patch", {}), /deletion patches are disabled/);
    await assert.rejects(() => planner.prepare("*** Begin Patch\n*** Add File: ../outside.txt\n+bad\n*** End Patch", {}), /Path traversal|escapes the configured workspace/);
    await writeFile(path.join(directory, "actual.txt"), "actual\n");
    await assert.rejects(() => planner.prepare(
      "*** Begin Patch\n*** Update File: actual.txt\n@@\n-wrong\n+new\n*** End Patch",
      { "actual.txt": hash("actual\n") }
    ), /context was not found|context does not match/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("nested patch targets accept the read path and Windows hash keys", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-patch-keys-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "docs"));
  const file = path.join(directory, "docs", "note.txt");
  const before = "first\r\nsecond\r\n";
  await writeFile(file, before);
  const { workspace, planner, changes } = await setup(directory);
  const read = await workspace.readFile("docs/note.txt");
  const patch = "*** Begin Patch\n*** Update File: docs/note.txt\n@@\n-first\n+new\n*** End Patch";
  const windowsKey = "docs\\note.txt";
  await assert.rejects(planner.prepare(patch, { [windowsKey]: hash("stale") }), /exact sha256/);
  await assert.rejects(planner.prepare(patch, { [read.path]: read.sha256, [windowsKey]: hash("stale") }), /conflicting/i);
  await assert.rejects(planner.prepare("*** Add File: docs/new.txt\n+new", { "docs\\new.txt": read.sha256 }), /new file/);
  for (const key of [read.path, windowsKey]) {
    const preview = await planner.prepare(patch, { [key]: read.sha256 });
    await changes.apply(String(preview.changeSetId));
    assert.equal(await readFile(file, "utf8"), "new\r\nsecond\r\n");
    await writeFile(file, before);
  }
});

test("unified patch content can contain patch markers and trailing blanks", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-patch-text-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { planner, changes } = await setup(directory);
  const file = path.join(directory, "note.txt");
  await writeFile(file, "before\n");
  const patch = "--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-before\n+example: *** Begin Patch  \n";
  const preview = await planner.prepare(patch, { "note.txt": hash("before\n") });
  await changes.apply(String(preview.changeSetId));
  assert.equal(await readFile(file, "utf8"), "example: *** Begin Patch  \n");
});
