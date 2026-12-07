import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WorkspaceService } from "../src/workspace/workspace-service.js";

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || "git command failed: " + args.join(" "));
}

test("git_diff omits sensitive tracked file contents and names", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-git-diff-"));
  try {
    git(directory, ["init"]);
    git(directory, ["config", "user.name", "GPT-Agent Test"]);
    git(directory, ["config", "user.email", "gpt-agent-test@example.invalid"]);

    await mkdir(path.join(directory, "config"), { recursive: true });
    await writeFile(path.join(directory, ".env"), "OPENAI_API_KEY=secret-before\n");
    await writeFile(path.join(directory, "config", "credentials.json"), JSON.stringify({ token: "secret-before" }) + "\n");
    await writeFile(path.join(directory, "safe.txt"), "safe-before\n");
    git(directory, ["add", "--", ".env", "config/credentials.json", "safe.txt"]);
    git(directory, ["commit", "-m", "baseline"]);

    await writeFile(path.join(directory, ".env"), "OPENAI_API_KEY=secret-after-DO-NOT-LEAK\n");
    await writeFile(path.join(directory, "config", "credentials.json"), JSON.stringify({ token: "secret-after-DO-NOT-LEAK" }) + "\n");
    await writeFile(path.join(directory, "safe.txt"), "safe-after-visible\n");

    const workspace = await WorkspaceService.create(directory, {
      readMaxBytes: 1024 * 1024,
      searchMaxFiles: 100,
      maxSearchBytes: 1024 * 1024,
      maxOutputBytes: 256 * 1024
    });
    const result = await workspace.gitDiff();

    assert.ok(result.diff.includes("safe-after-visible"));
    assert.ok(!result.diff.includes("secret-before"));
    assert.ok(!result.diff.includes("secret-after-DO-NOT-LEAK"));
    assert.deepEqual(result.files, ["safe.txt"]);
    assert.ok(!result.files.some((file) => file.toLowerCase().includes(".env")));
    assert.ok(!result.files.some((file) => file.toLowerCase().includes("credentials.json")));

    const storedSecret = await readFile(path.join(directory, ".env"), "utf8");
    assert.ok(storedSecret.includes("secret-after-DO-NOT-LEAK"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
