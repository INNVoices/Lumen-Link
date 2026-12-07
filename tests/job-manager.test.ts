import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { JobManager } from "../src/jobs/job-manager.js";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForTerminal(manager: JobManager, id: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = manager.status(id);
    if (["completed", "failed", "cancelled"].includes(String(status.state))) return status;
    await delay(25);
  }
  throw new Error("Job did not reach a terminal state");
}

test("job manager captures bounded output and a terminal status", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-job-"));
  try {
    const manager = new JobManager({
      maxConcurrentJobs: 1, maxQueuedJobs: 4, maxOutputBytes: 4_096,
      defaultTimeoutMs: 10_000, maxTimeoutMs: 10_000
    });
    const started = manager.start(process.execPath, ["-e", "process.stdout.write('job-ok')"], directory);
    const id = String(started.jobId);
    const status = await waitForTerminal(manager, id);
    assert.equal(status.state, "completed");
    const result = manager.result(id);
    assert.equal(result.stdout, "job-ok");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("job manager can cancel a running process", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-cancel-"));
  try {
    const manager = new JobManager({
      maxConcurrentJobs: 1, maxQueuedJobs: 4, maxOutputBytes: 4_096,
      defaultTimeoutMs: 10_000, maxTimeoutMs: 10_000
    });
    const started = manager.start(process.execPath, ["-e", "setInterval(() => {}, 1000)"], directory);
    const id = String(started.jobId);
    await delay(100);
    manager.cancel(id);
    const status = await waitForTerminal(manager, id);
    assert.equal(status.state, "cancelled");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
