import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, stat, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { WorkspaceGuard, IGNORED_DIRECTORIES, isSensitivePath, normalizeRelativePath } from "../security/path-guard.js";
import { minimalEnvironment, runProcess } from "../process/run-process.js";
import { DEFAULT_COMMIT_AUTHOR } from "../config.js";

export interface WorkspaceFile { path: string; size: number; modifiedAt: string; }
export interface SearchMatch { path: string; line: number; snippet: string; }
export interface WorkspaceServiceOptions { readMaxBytes: number; searchMaxFiles: number; maxSearchBytes: number; maxOutputBytes: number; commitAuthorName?: string; }
function sha256(value: Buffer): string { return createHash("sha256").update(value).digest("hex"); }

export class WorkspaceService {
  private constructor(readonly guard: WorkspaceGuard, private readonly options: WorkspaceServiceOptions) {}
  static async create(root: string, options: WorkspaceServiceOptions): Promise<WorkspaceService> {
    return new WorkspaceService(await WorkspaceGuard.create(root), options);
  }

  async listFiles(pathPrefix = ".", limit = 500): Promise<{ root: string; files: WorkspaceFile[]; truncated: boolean }> {
    const start = await this.guard.resolveDirectory(pathPrefix);
    const files: WorkspaceFile[] = [];
    const max = Math.max(1, Math.min(2_000, limit));
    let truncated = false;
    const visit = async (directory: string, depth: number): Promise<void> => {
      if (depth > 32 || truncated) return;
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (truncated) return;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (IGNORED_DIRECTORIES.has(entry.name) || isSensitivePath(this.guard.relative(path.join(directory, entry.name)))) continue;
          await visit(path.join(directory, entry.name), depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const absolute = path.join(directory, entry.name);
        const relative = this.guard.relative(absolute);
        if (isSensitivePath(relative)) continue;
        const info = await stat(absolute);
        files.push({ path: relative, size: info.size, modifiedAt: info.mtime.toISOString() });
        if (files.length >= max) { truncated = true; return; }
      }
    };
    await visit(start, 0);
    return { root: this.guard.root, files, truncated };
  }

  async readFile(relativePath: string, startLine = 1, maxLines = 0): Promise<{
    path: string; sha256: string; size: number; content: string; startLine: number; endLine: number;
  }> {
    const absolute = await this.guard.resolveRead(relativePath);
    const info = await stat(absolute);
    if (info.size > this.options.readMaxBytes) throw new Error(`File is ${info.size} bytes; limit is ${this.options.readMaxBytes} bytes`);
    const buffer = await readFile(absolute);
    if (buffer.includes(0)) throw new Error("Binary files are not returned to the model");
    let fullContent: string;
    try { fullContent = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer); }
    catch { throw new Error("File is not valid UTF-8 text and cannot be returned to the model"); }
    const lines = fullContent.split(/\r?\n/);
    const from = Math.max(1, startLine);
    const to = maxLines > 0 ? Math.min(lines.length, from + maxLines - 1) : lines.length;
    return {
      path: this.guard.relative(absolute), sha256: sha256(buffer), size: info.size,
      content: from === 1 && maxLines === 0 ? fullContent : lines.slice(from - 1, to).join("\n"), startLine: from, endLine: to
    };
  }

  async search(query: string, pathPrefix = ".", maxResults = 100): Promise<{
    matches: SearchMatch[]; filesScanned: number; bytesScanned: number; truncated: boolean;
  }> {
    if (!query.trim()) throw new Error("Search query cannot be empty");
    const listing = await this.listFiles(pathPrefix, this.options.searchMaxFiles);
    const matches: SearchMatch[] = [];
    let filesScanned = 0;
    let bytesScanned = 0;
    let truncated = listing.truncated;
    const needle = query.toLocaleLowerCase();
    const resultLimit = Math.max(1, Math.min(500, maxResults));
    for (const file of listing.files) {
      if (file.size > this.options.readMaxBytes) continue;
      if (bytesScanned + file.size > this.options.maxSearchBytes) { truncated = true; break; }
      bytesScanned += file.size;
      let content: string;
      try { content = (await this.readFile(file.path)).content; }
      catch { continue; }
      filesScanned += 1;
      const lines = content.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        if (line.toLocaleLowerCase().includes(needle)) {
          matches.push({ path: file.path, line: index + 1, snippet: line.trim().slice(0, 500) });
          if (matches.length >= resultLimit) return { matches, filesScanned, bytesScanned, truncated: true };
        }
      }
    }
    return { matches, filesScanned, bytesScanned, truncated };
  }

  async createDirectory(relativePath: string): Promise<{ path: string }> {
    const normalized = normalizeRelativePath(relativePath);
    let relative = "";
    for (const segment of normalized.split(path.sep)) {
      relative = relative ? path.join(relative, segment) : segment;
      try { await this.guard.resolveDirectory(relative); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const candidate = await this.guard.resolveWrite(relative);
        await mkdir(candidate);
      }
    }
    const resolved = await this.guard.resolveDirectory(relativePath);
    return { path: this.guard.relative(resolved) };
  }

  async writeFile(relativePath: string, content: string, expectedSha256?: string): Promise<{ path: string; sha256: string; bytes: number }> {
    const absolute = await this.guard.resolveWrite(relativePath);
    const existing = await lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (existing?.isFile()) {
      if (!expectedSha256) throw new Error("expectedSha256 is required when replacing an existing file");
      const currentHash = sha256(await readFile(absolute));
      if (currentHash !== expectedSha256.toLowerCase()) throw new Error("File changed since it was read; refusing to overwrite stale content");
    } else if (existing) throw new Error("Target exists and is not a regular file");
    else if (expectedSha256) throw new Error("Target does not exist; omit expectedSha256 when creating a new file");

    const buffer = Buffer.from(content, "utf8");
    if (buffer.byteLength > this.options.readMaxBytes * 2) throw new Error("New file exceeds the configured write size limit");
    if (!existing) await this.guard.ensureParent(relativePath);
    const temporary = path.join(path.dirname(absolute), `.gpt-agent-${randomUUID()}.tmp`);
    await writeFile(temporary, buffer, { flag: "wx", mode: 0o600 });
    try { await rename(temporary, absolute); }
    catch (error) { await unlink(temporary).catch(() => undefined); throw error; }
    return { path: this.guard.relative(absolute), sha256: sha256(buffer), bytes: buffer.byteLength };
  }

  async gitStatus(): Promise<string> {
    const result = await runProcess("git", ["status", "--short", "--branch"], {
      cwd: this.guard.root, timeoutMs: 15_000, maxOutputBytes: this.options.maxOutputBytes
    });
    if (result.exitCode !== 0) throw new Error(result.stderr || "git status failed");
    return result.stdout;
  }

  async gitDiff(): Promise<{ diff: string; files: string[]; truncated: boolean }> {
    // Enumerate changed paths first, then diff only paths that pass the same
    // sensitive-path policy as workspace reads. A single repository-wide diff
    // would otherwise disclose .env/private-key contents in hunks.
    const head = await runProcess("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: this.guard.root, timeoutMs: 15_000, maxOutputBytes: 4096
    });
    let base = "HEAD";
    if (head.exitCode !== 0) {
      const emptyTree = await runProcess("git", ["hash-object", "-t", "tree", "--stdin"], {
        cwd: this.guard.root, timeoutMs: 15_000, maxOutputBytes: 4096, input: ""
      });
      if (emptyTree.exitCode !== 0) throw new Error(emptyTree.stderr || "Not a Git repository");
      base = emptyTree.stdout.trim();
    }
    const names = await runProcess("git", [
      "--literal-pathspecs", "-c", "core.quotePath=false",
      "diff", "--name-only", "-z", "--no-ext-diff", "--no-textconv", base, "--"
    ], {
      cwd: this.guard.root, timeoutMs: 15_000, maxOutputBytes: 65_536
    });
    if (names.exitCode !== 0) throw new Error(names.stderr || "git diff name list failed");

    const candidates = names.stdout.split("\0").filter(Boolean);
    const safePaths: string[] = [];
    for (const candidate of candidates) {
      try {
        const normalized = normalizeRelativePath(candidate);
        if (!isSensitivePath(normalized)) safePaths.push(normalized.split(path.sep).join("/"));
      } catch {
        // Skip paths that cannot be represented safely by the cross-platform guard.
      }
    }

    const visiblePaths = safePaths.slice(0, 100);
    const chunks: string[] = [];
    const diffedPaths: string[] = [];
    let bytes = 0;
    let truncated = names.truncated || safePaths.length > visiblePaths.length;

    for (const relativePath of visiblePaths) {
      const remaining = this.options.maxOutputBytes - bytes;
      if (remaining <= 0) { truncated = true; break; }
      const result = await runProcess("git", [
        "--literal-pathspecs", "-c", "diff.external=",
        "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=3",
        base, "--", relativePath
      ], {
        cwd: this.guard.root, timeoutMs: 20_000, maxOutputBytes: remaining
      });
      if (result.exitCode !== 0) throw new Error(result.stderr || `git diff failed for ${relativePath}`);
      diffedPaths.push(relativePath);
      if (result.stdout) {
        chunks.push(result.stdout);
        bytes += Buffer.byteLength(result.stdout, "utf8");
      }
      if (result.truncated) { truncated = true; break; }
    }

    return { diff: chunks.join(""), files: diffedPaths, truncated };
  }

  async gitLog(limit = 20): Promise<string> {
    const bounded = Math.max(1, Math.min(50, Math.floor(limit)));
    const result = await runProcess("git", ["log", "-n", String(bounded), "--no-color", "--format=%H%x09%aI%x09%s"], {
      cwd: this.guard.root, timeoutMs: 15_000, maxOutputBytes: this.options.maxOutputBytes
    });
    if (result.exitCode !== 0) throw new Error(result.stderr || "git log failed");
    return result.stdout;
  }

  async gitShow(commit: string): Promise<string> {
    if (!/^[a-f0-9]{7,40}$/i.test(commit)) throw new Error("Commit must be an exact hexadecimal SHA");
    const result = await runProcess("git", [
      "show", "--format=fuller", "--stat", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", commit
    ], { cwd: this.guard.root, timeoutMs: 20_000, maxOutputBytes: this.options.maxOutputBytes });
    if (result.exitCode !== 0) throw new Error(result.stderr || "git show failed");
    return result.stdout;
  }

  async gitCommit(message: string, relativePaths: string[]): Promise<string> {
    if (!message.trim()) throw new Error("Commit message cannot be empty");
    if (relativePaths.length === 0) throw new Error("At least one explicit path is required");
    const paths: string[] = [];
    for (const relativePath of relativePaths) {
      const absolute = await this.guard.resolveWrite(relativePath);
      paths.push(this.guard.relative(absolute));
    }
    const add = await runProcess("git", ["--literal-pathspecs", "add", "--", ...paths], {
      cwd: this.guard.root, timeoutMs: 30_000, maxOutputBytes: this.options.maxOutputBytes
    });
    if (add.exitCode !== 0) throw new Error(add.stderr || "git add failed");
    // The agent signs its own commits; the e-mail stays the one configured in Git.
    const name = this.options.commitAuthorName ?? DEFAULT_COMMIT_AUTHOR;
    const commit = await runProcess("git", ["--literal-pathspecs", "commit", "--only", "-m", message, "--", ...paths], {
      cwd: this.guard.root, timeoutMs: 60_000, maxOutputBytes: this.options.maxOutputBytes,
      env: { ...minimalEnvironment(), GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name }
    });
    if (commit.exitCode !== 0) throw new Error(commit.stderr || commit.stdout || "git commit failed");
    return commit.stdout;
  }
}
