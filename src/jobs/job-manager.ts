import { randomUUID } from "node:crypto";
import path from "node:path";
import { runProcess, type ProcessResult } from "../process/run-process.js";

export type JobState = "queued" | "running" | "completed" | "failed" | "cancelled";
interface JobRecord {
  id: string; program: string; args: string[]; cwd: string; state: JobState;
  createdAt: string; startedAt?: string; finishedAt?: string; timeoutMs: number;
  controller: AbortController; cancelRequested: boolean; result?: ProcessResult;
}
export interface JobManagerOptions {
  maxConcurrentJobs: number; maxQueuedJobs: number; maxOutputBytes: number;
  defaultTimeoutMs: number; maxTimeoutMs: number;
}

export class JobManager {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly queue: string[] = [];
  private running = 0;

  constructor(private readonly options: JobManagerOptions) {}

  start(program: string, args: string[], cwd: string, timeoutMs?: number): Record<string, unknown> {
    this.prune();
    if (this.queue.length >= this.options.maxQueuedJobs) throw new Error("Command queue is full");
    const id = randomUUID();
    const record: JobRecord = {
      id, program, args, cwd, state: "queued", createdAt: new Date().toISOString(),
      timeoutMs: Math.min(Math.max(1_000, timeoutMs ?? this.options.defaultTimeoutMs), this.options.maxTimeoutMs),
      controller: new AbortController(), cancelRequested: false
    };
    this.jobs.set(id, record);
    this.queue.push(id);
    this.pump();
    return this.snapshot(record);
  }

  status(id: string): Record<string, unknown> { return this.snapshot(this.requireJob(id)); }

  result(id: string): Record<string, unknown> {
    const job = this.requireJob(id);
    if (!job.result) return { ...this.snapshot(job), available: job.state === "cancelled", stdout: "", stderr: "", error: job.state === "cancelled" ? "Cancelled before execution" : null };
    return {
      ...this.snapshot(job), available: true, stdout: job.result.stdout, stderr: job.result.stderr,
      truncated: job.result.truncated, timedOut: job.result.timedOut, error: job.result.error ?? null
    };
  }

  async wait(id: string, waitMs = 3_000): Promise<Record<string, unknown>> {
    this.requireJob(id);
    const end = Date.now() + Math.min(30_000, Math.max(0, waitMs));
    while (["queued", "running"].includes(String(this.status(id).state)) && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(1, end - Date.now()))));
    }
    return this.result(id);
  }

  cancel(id: string): Record<string, unknown> {
    const job = this.requireJob(id);
    if (job.state === "queued") {
      const index = this.queue.indexOf(id);
      if (index >= 0) this.queue.splice(index, 1);
      job.state = "cancelled"; job.finishedAt = new Date().toISOString(); job.cancelRequested = true;
    } else if (job.state === "running") {
      job.cancelRequested = true; job.controller.abort();
    }
    this.pump();
    return this.snapshot(job);
  }

  close(): void {
    for (const job of this.jobs.values()) {
      if (job.state === "running") { job.cancelRequested = true; job.controller.abort(); }
      if (job.state === "queued") { job.state = "cancelled"; job.finishedAt = new Date().toISOString(); }
    }
    this.queue.length = 0;
  }

  private pump(): void {
    while (this.running < this.options.maxConcurrentJobs && this.queue.length > 0) {
      const id = this.queue.shift();
      if (!id) continue;
      const job = this.jobs.get(id);
      if (!job || job.state !== "queued") continue;
      this.running += 1; job.state = "running"; job.startedAt = new Date().toISOString();
      void this.execute(job);
    }
  }

  private async execute(job: JobRecord): Promise<void> {
    try {
      job.result = await runProcess(job.program, job.args, {
        cwd: job.cwd, timeoutMs: job.timeoutMs, maxOutputBytes: this.options.maxOutputBytes,
        signal: job.controller.signal
      });
      if (job.cancelRequested || job.result.aborted) job.state = "cancelled";
      else if (job.result.exitCode === 0 && !job.result.timedOut) job.state = "completed";
      else job.state = "failed";
    } catch (error) {
      job.state = job.cancelRequested ? "cancelled" : "failed";
      job.result = {
        exitCode: null, stdout: "", stderr: "", durationMs: 0, timedOut: false,
        aborted: job.cancelRequested, truncated: false,
        error: error instanceof Error ? error.message : String(error)
      };
    } finally {
      job.finishedAt = new Date().toISOString();
      this.running = Math.max(0, this.running - 1);
      this.pump();
    }
  }

  private requireJob(id: string): JobRecord {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown job id: ${id}`);
    return job;
  }

  private snapshot(job: JobRecord): Record<string, unknown> {
    return {
      jobId: job.id, program: path.basename(job.program), state: job.state,
      createdAt: job.createdAt, startedAt: job.startedAt ?? null, finishedAt: job.finishedAt ?? null,
      exitCode: job.result?.exitCode ?? null, durationMs: job.result?.durationMs ?? null
    };
  }

  private prune(): void {
    const cutoff = Date.now() - 2 * 60 * 60 * 1_000;
    for (const [id, job] of this.jobs) if (job.finishedAt && Date.parse(job.finishedAt) < cutoff) this.jobs.delete(id);
  }
}
