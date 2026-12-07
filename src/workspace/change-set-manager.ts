import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import { WorkspaceGuard, isSensitivePath } from "../security/path-guard.js";

interface ProposedChange { path: string; content: string | null; expectedSha256?: string; }
interface StagedChange {
  path: string; absolutePath: string; existsBefore: boolean; oldContent: string;
  oldSha256: string | null; oldMode: number; newContent: string | null; newSha256: string | null; patch: string;
}
interface ChangeSet { id: string; createdAt: number; expiresAt: number; changes: StagedChange[]; }
export interface ChangeSetOptions { maxFileBytes: number; maxTotalBytes: number; maxFiles: number; ttlMs: number; }

function sha256(value: Buffer | string): string { return createHash("sha256").update(value).digest("hex"); }
function decodeText(buffer: Buffer, relativePath: string): string {
  if (buffer.includes(0)) throw new Error(`Binary file is not eligible for a text change: ${relativePath}`);
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer); }
  catch { throw new Error(`File is not valid UTF-8 text: ${relativePath}`); }
}
async function atomicWrite(filePath: string, content: string, mode: number): Promise<void> {
  const temporary = path.join(path.dirname(filePath), `.gpt-agent-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: mode & 0o777 });
    await rename(temporary, filePath);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

export class ChangeSetManager {
  private readonly sets = new Map<string, ChangeSet>();
  private mutationTail: Promise<void> = Promise.resolve();
  constructor(private readonly guard: WorkspaceGuard, private readonly options: ChangeSetOptions) {}

  async prepare(input: ProposedChange[]): Promise<Record<string, unknown>> {
    this.prune();
    if (!Array.isArray(input) || input.length < 1 || input.length > this.options.maxFiles) {
      throw new Error(`A change set must contain between 1 and ${this.options.maxFiles} files`);
    }
    const seen = new Set<string>();
    const changes: StagedChange[] = [];
    let totalBytes = 0;
    let totalDiffBytes = 0;

    for (const proposal of input) {
      if (!proposal || typeof proposal.path !== "string" || (typeof proposal.content !== "string" && proposal.content !== null)) throw new Error("Each change requires a path and UTF-8 text content");
      const absolutePath = await this.guard.resolveWrite(proposal.path);
      const relativePath = this.guard.relative(absolutePath);
      if (isSensitivePath(relativePath)) throw new Error("Sensitive paths cannot be changed");
      const key = process.platform === "win32" ? relativePath.toLowerCase() : relativePath;
      if (seen.has(key)) throw new Error(`Duplicate path in change set: ${relativePath}`);
      seen.add(key);

      const newBuffer = Buffer.from(proposal.content ?? "", "utf8");
      if (newBuffer.includes(0)) throw new Error("Text changes cannot contain null bytes");
      if (newBuffer.byteLength > this.options.maxFileBytes) throw new Error(`New file exceeds size limit: ${relativePath}`);
      totalBytes += newBuffer.byteLength;
      if (totalBytes > this.options.maxTotalBytes) throw new Error("Change set exceeds the total content size limit");

      const existing = await lstat(absolutePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      let oldContent = "";
      let oldSha256: string | null = null;
      let oldMode = 0o600;
      if (existing) {
        if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink > 1) throw new Error(`Only regular, non-symlink, non-hard-linked files can be replaced: ${relativePath}`);
        if (!proposal.expectedSha256 || !/^[a-f0-9]{64}$/i.test(proposal.expectedSha256)) throw new Error(`Read ${relativePath} first and pass its returned sha256 as expectedSha256`);
        if (existing.size > this.options.maxFileBytes) throw new Error(`Existing file exceeds size limit: ${relativePath}`);
        const oldBuffer = await readFile(absolutePath);
        oldContent = decodeText(oldBuffer, relativePath);
        oldSha256 = sha256(oldBuffer);
        oldMode = existing.mode;
        if (oldSha256 !== proposal.expectedSha256.toLowerCase()) throw new Error(`File changed since it was read: ${relativePath}. Read it again before preparing a new change set.`);
      } else if (proposal.expectedSha256) throw new Error(`File does not exist, so expectedSha256 must be omitted: ${relativePath}`);

      if (proposal.content === null && !existing) throw new Error(`Cannot delete a missing file: ${relativePath}`);
      const patch = createTwoFilesPatch(existing ? relativePath : "/dev/null", proposal.content === null ? "/dev/null" : relativePath, oldContent, proposal.content ?? "", "before", "after", {
        context: 3, maxEditLength: 20_000, timeout: 1_500
      });
      if (!patch) throw new Error(`Could not produce a bounded diff for ${relativePath}; split this change into smaller files`);
      totalDiffBytes += Buffer.byteLength(patch);
      if (totalDiffBytes > 120_000) throw new Error("Change set diff exceeds 120 KB; split it into smaller change sets");
      changes.push({
        path: relativePath, absolutePath, existsBefore: Boolean(existing), oldContent,
        oldSha256, oldMode, newContent: proposal.content, newSha256: proposal.content === null ? null : sha256(newBuffer), patch
      });
    }

    const id = randomUUID();
    const now = Date.now();
    const changeSet = { id, createdAt: now, expiresAt: now + this.options.ttlMs, changes };
    if (this.sets.size >= 32) this.sets.delete(this.sets.keys().next().value!);
    this.sets.set(id, changeSet);
    return {
      changeSetId: id,
      expiresAt: new Date(changeSet.expiresAt).toISOString(),
      files: changes.map((change) => ({
        path: change.path, operation: change.newContent === null ? "delete" : change.existsBefore ? "replace" : "create",
        beforeSha256: change.oldSha256, afterSha256: change.newSha256
      })),
      diff: changes.map((change) => change.patch).join("\n")
    };
  }

  async apply(id: string): Promise<Record<string, unknown>> {
    return this.withMutationLock(async () => {
      this.prune();
      const changeSet = this.sets.get(id);
      if (!changeSet) throw new Error("Change set was not found or has expired; prepare it again");
      for (const change of changeSet.changes) await this.assertExpectedState(change);
      const applied: StagedChange[] = [];
      try {
        for (const change of changeSet.changes) {
          await this.assertExpectedState(change);
          if (change.newContent === null) await unlink(change.absolutePath);
          else {
            if (!change.existsBefore) await this.guard.ensureParent(change.path);
            await atomicWrite(change.absolutePath, change.newContent, change.oldMode);
          }
          applied.push(change);
        }
      } catch (error) {
        const rollbackErrors: string[] = [];
        for (const change of applied.reverse()) {
          try {
            await this.guard.resolveWrite(change.path);
            const current = await readFile(change.absolutePath).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
            if ((current === null ? null : sha256(current)) !== change.newSha256) {
              rollbackErrors.push(`${change.path}: changed after apply; not overwritten during rollback`);
              continue;
            }
            if (change.existsBefore) await atomicWrite(change.absolutePath, change.oldContent, change.oldMode);
            else await unlink(change.absolutePath);
          } catch (rollbackError) {
            rollbackErrors.push(`${change.path}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
          }
        }
        const detail = rollbackErrors.length ? ` Rollback needs attention: ${rollbackErrors.join("; ")}` : " Previously applied files were rolled back.";
        throw new Error(`Change set apply failed: ${error instanceof Error ? error.message : String(error)}.${detail}`);
      }
      this.sets.delete(id);
      return {
        applied: true, changeSetId: id,
        files: changeSet.changes.map((change) => ({ path: change.path, sha256: change.newSha256 })),
        note: "Each file replacement was atomic. The multi-file change set was preflighted and rolled back on a reported failure."
      };
    });
  }

  private async assertExpectedState(change: StagedChange): Promise<void> {
    const currentPath = await this.guard.resolveWrite(change.path);
    const current = await lstat(currentPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!change.existsBefore) {
      if (current) throw new Error(`New file now exists; refusing to overwrite: ${change.path}`);
      return;
    }
    if (!current || !current.isFile() || current.isSymbolicLink()) throw new Error(`Original file disappeared or changed type: ${change.path}`);
    const bytes = await readFile(currentPath);
    if (sha256(bytes) !== change.oldSha256) throw new Error(`File changed after preview; prepare a new change set: ${change.path}`);
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, changeSet] of this.sets) if (changeSet.expiresAt <= now) this.sets.delete(id);
  }

  private async withMutationLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.mutationTail;
    let release!: () => void;
    this.mutationTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await work(); }
    finally { release(); }
  }
}
