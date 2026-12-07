import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ChangeSetManager } from "../src/workspace/change-set-manager.js";
import { WorkspaceGuard } from "../src/security/path-guard.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function createManager(root: string): Promise<ChangeSetManager> {
  return new ChangeSetManager(await WorkspaceGuard.create(root), {
    maxFileBytes: 256_000, maxTotalBytes: 512_000, maxFiles: 20, ttlMs: 60_000
  });
}

test("change set previews and applies a new file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-changes-"));
  try {
    const manager = await createManager(directory);
    const preview = await manager.prepare([{ path: "new.txt", content: "hello\n" }]);
    assert.match(String(preview.diff), /\+hello/);
    const receipt = await manager.apply(String(preview.changeSetId));
    assert.equal(receipt.applied, true);
    assert.equal(await readFile(path.join(directory, "new.txt"), "utf8"), "hello\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("existing files require a matching read hash and are rechecked at apply", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-stale-"));
  try {
    const file = path.join(directory, "note.txt");
    await writeFile(file, "original\n");
    const manager = await createManager(directory);
    await assert.rejects(() => manager.prepare([{ path: "note.txt", content: "changed\n" }]), /read .* first/i);
    const preview = await manager.prepare([{ path: "note.txt", content: "prepared\n", expectedSha256: hash("original\n") }]);
    await writeFile(file, "concurrent edit\n");
    await assert.rejects(() => manager.apply(String(preview.changeSetId)), /changed after preview/i);
    assert.equal(await readFile(file, "utf8"), "concurrent edit\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("change set replaces a file only when its original content still matches", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-replace-"));
  try {
    const file = path.join(directory, "note.txt");
    await writeFile(file, "old\n");
    const manager = await createManager(directory);
    const preview = await manager.prepare([{ path: "note.txt", content: "new\n", expectedSha256: hash("old\n") }]);
    await manager.apply(String(preview.changeSetId));
    assert.equal(await readFile(file, "utf8"), "new\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
