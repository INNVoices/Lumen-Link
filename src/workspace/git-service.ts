import { runProcess, minimalEnvironment } from "../process/run-process.js";
import type { WorkspaceService } from "./workspace-service.js";

/** Typed Git surface. Remote URLs, refspecs and arbitrary Git switches never come from the model. */
export class GitService {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly controller = new AbortController();
  constructor(private readonly workspace: WorkspaceService, private readonly maxOutputBytes: number) {}
  close(): void { this.controller.abort(); }
  private async run(args: string[], timeoutMs = 30_000): Promise<string> {
    const result = await runProcess("git", ["--literal-pathspecs", "-c", "color.ui=false", "-c", "core.pager=cat", ...args], {
      cwd: this.workspace.guard.root, timeoutMs, maxOutputBytes: this.maxOutputBytes,
      env: { ...minimalEnvironment(), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }, signal: this.controller.signal
    });
    if (result.exitCode !== 0 || result.timedOut || result.aborted) throw new Error(result.stderr || result.stdout || result.error || "Git command failed or timed out");
    if (result.truncated) throw new Error("Git output exceeds the limit; use a smaller scope");
    return (result.stdout + result.stderr).trim();
  }
  private mutate<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.tail.then(work); this.tail = operation.catch(() => undefined); return operation;
  }
  private async remote(name: string): Promise<void> {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) throw new Error("Use a configured remote name, not a URL or options");
    const names = (await this.run(["remote"])).split(/\r?\n/);
    if (!names.includes(name)) throw new Error(`Remote '${name}' is not configured in this repository`);
  }
  private async branch(name: string): Promise<void> {
    if (!name || name.startsWith("-") || name.startsWith("refs/") || name.includes("@{") || name.length > 200) throw new Error("Use a local branch name");
    await this.run(["check-ref-format", "--branch", name]);
  }
  private async currentBranch(): Promise<string> { return this.run(["symbolic-ref", "--quiet", "--short", "HEAD"]); }
  private async clean(): Promise<void> {
    if ((await this.run(["status", "--porcelain=v1", "--untracked-files=normal"])).trim()) throw new Error("Working tree/index is not clean. Commit the intended changes first; no automatic stash or reset is performed.");
  }
  async overview(): Promise<{ branch: string; branches: string[]; remotes: string[] }> {
    return {
      branch: await this.currentBranch().catch(() => "(detached HEAD)"),
      branches: (await this.run(["branch", "--format=%(refname:short)"])).split(/\r?\n/).filter(Boolean),
      remotes: (await this.run(["remote"])).split(/\r?\n/).filter(Boolean)
    };
  }
  switchBranch(name: string, create = false): Promise<string> {
    return this.mutate(async () => { await this.branch(name); await this.clean(); return this.run(["switch", ...(create ? ["-c"] : []), name]); });
  }
  fetch(remote = "origin"): Promise<string> {
    return this.mutate(async () => { await this.remote(remote); return this.run(["fetch", "--no-recurse-submodules", "--no-tags", remote], 90_000); });
  }
  pull(remote = "origin", branch?: string): Promise<string> {
    return this.mutate(async () => {
      await this.remote(remote); const current = await this.currentBranch(); const selected = branch ?? current;
      await this.branch(selected); if (selected !== current) throw new Error("Pull must target the current branch");
      await this.clean();
      return this.run(["-c", "pull.autostash=false", "-c", "merge.autostash=false", "pull", "--ff-only", "--no-rebase", "--no-autostash", "--no-recurse-submodules", remote, selected], 90_000);
    });
  }
  push(remote = "origin", branch?: string, setUpstream = false): Promise<string> {
    return this.mutate(async () => {
      await this.remote(remote); const current = await this.currentBranch(); const selected = branch ?? current;
      await this.branch(selected); if (selected !== current) throw new Error("Push must target the current branch");
      return this.run(["-c", "push.followTags=false", "push", "--porcelain", "--no-force", "--no-follow-tags", "--recurse-submodules=no", ...(setUpstream ? ["--set-upstream"] : []), remote, `HEAD:refs/heads/${selected}`], 90_000);
    });
  }
}
