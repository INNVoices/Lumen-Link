import { lstat } from "node:fs/promises";
import { ChangeSetManager } from "./change-set-manager.js";
import { WorkspaceService } from "./workspace-service.js";
import { normalizeRelativePath, isSensitivePath } from "../security/path-guard.js";
import { applyUnifiedPatchToText, parseMultiFilePatch } from "./patch-parser.js";

function pathKey(relativePath: string): string {
  const normalized = normalizeRelativePath(relativePath);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export class PatchPlanner {
  constructor(private readonly workspace: WorkspaceService, private readonly changes: ChangeSetManager) {}

  async prepare(patchText: string, expectedHashes: Record<string, string>): Promise<Awaited<ReturnType<ChangeSetManager["prepare"]>>> {
    const operations = parseMultiFilePatch(patchText, this.workspace.guard.root);
    const hashes = new Map<string, string>();
    for (const [target, hash] of Object.entries(expectedHashes)) {
      const key = pathKey(target);
      const previous = hashes.get(key);
      if (previous !== undefined && previous !== hash.toLowerCase()) throw new Error(`Conflicting expectedHashes for ${target}`);
      hashes.set(key, hash.toLowerCase());
    }
    const proposed: Array<{ path: string; content: string; expectedSha256?: string }> = [];
    const seen = new Set<string>();
    for (const operation of operations) {
      if (operation.operation === "delete") throw new Error("File deletion patches are disabled; remove files manually and review the Git diff");
      const relativePath = this.workspace.guard.relative(operation.path);
      if (isSensitivePath(relativePath)) throw new Error(`Sensitive path cannot be patched: ${relativePath}`);
      const key = pathKey(relativePath);
      if (seen.has(key)) throw new Error(`Duplicate patch target: ${relativePath}`);
      seen.add(key);
      const absolutePath = await this.workspace.guard.resolveWrite(relativePath);

      if (operation.operation === "create") {
        const existing = await lstat(absolutePath).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
        if (existing) throw new Error(`New file already exists: ${relativePath}`);
        if (hashes.has(key)) throw new Error(`Do not provide expectedHashes for a new file: ${relativePath}`);
        proposed.push({ path: relativePath, content: operation.content ?? applyUnifiedPatchToText("", operation.patch ?? "") });
        continue;
      }

      const current = await this.workspace.readFile(relativePath);
      const expected = hashes.get(key);
      if (expected !== current.sha256) {
        throw new Error(`Read ${relativePath} and pass its exact sha256 in expectedHashes before preparing this patch`);
      }
      proposed.push({
        path: relativePath,
        content: applyUnifiedPatchToText(current.content, operation.patch ?? ""),
        expectedSha256: current.sha256
      });
    }
    return await this.changes.prepare(proposed);
  }
}
