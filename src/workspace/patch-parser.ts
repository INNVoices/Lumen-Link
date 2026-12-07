/**
 * Codex-style and unified patch parsing adapted from ChatGPT Local Coder.
 * Upstream: https://github.com/archiveproject/chatgpt-local-coder
 * License: MIT; attribution and license text are in THIRD_PARTY_NOTICES.md.
 */
function normalizeEol(text: string): string { return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n"); }
interface ParsedHunk {
  oldStart?: number;
  oldCount?: number;
  lines: Array<{ type: "context" | "remove" | "add"; text: string }>;
}

function parseHunks(patchText: string): ParsedHunk[] {
  const rawLines = normalizeEol(patchText.trim()).split("\n");
  const hunks: ParsedHunk[] = [];
  let index = 0;
  while (index < rawLines.length) {
    const line = rawLines[index] ?? "";
    if (!/^@@(?:\s|$)/.test(line)) { index += 1; continue; }
    const match = line.match(/^@@\s*-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    const hunk: ParsedHunk = {
      ...(match ? { oldStart: Number(match[1]), oldCount: match[2] === undefined ? 1 : Number(match[2]) } : {}),
      lines: []
    };
    index += 1;
    for (; index < rawLines.length; index += 1) {
      const patchLine = rawLines[index] ?? "";
      if (/^@@(?:\s|$)/.test(patchLine)) break;
      if (patchLine === "\\ No newline at end of file") continue;
      if (patchLine.startsWith(" ")) hunk.lines.push({ type: "context", text: patchLine.slice(1) });
      else if (patchLine.startsWith("-")) hunk.lines.push({ type: "remove", text: patchLine.slice(1) });
      else if (patchLine.startsWith("+")) hunk.lines.push({ type: "add", text: patchLine.slice(1) });
      else if (patchLine.length === 0) hunk.lines.push({ type: "context", text: "" });
    }
    if (hunk.lines.length > 0) hunks.push(hunk);
  }
  if (hunks.length === 0) throw new Error("No valid patch hunks found. Use @@ header with +/- lines.");
  return hunks;
}

function hunkPattern(hunk: ParsedHunk): string[] {
  return hunk.lines.filter((line) => line.type === "context" || line.type === "remove").map((line) => line.text);
}
function hunkReplacement(hunk: ParsedHunk): string[] {
  return hunk.lines.filter((line) => line.type === "context" || line.type === "add").map((line) => line.text);
}
function findPattern(lines: string[], pattern: string[], start: number): number {
  if (pattern.length === 0) return start;
  outer: for (let index = start; index <= lines.length - pattern.length; index += 1) {
    for (let offset = 0; offset < pattern.length; offset += 1) if (lines[index + offset] !== pattern[offset]) continue outer;
    return index;
  }
  return -1;
}

export function applyUnifiedPatchToText(original: string, patchText: string): string {
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const output = normalizeEol(original).split("\n");
  const hunks = parseHunks(patchText);
  let delta = 0;
  let searchFrom = 0;
  for (const hunk of hunks) {
    const pattern = hunkPattern(hunk);
    const replacement = hunkReplacement(hunk);
    if (hunk.oldStart !== undefined && hunk.oldCount !== undefined) {
      const target = (hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1) + delta;
      if (target < 0 || target > output.length || target + pattern.length > output.length) {
        throw new Error("Patch hunk line range is outside the file");
      }
      for (let offset = 0; offset < pattern.length; offset += 1) {
        if (output[target + offset] !== pattern[offset]) {
          throw new Error(`Patch context does not match at line ${target + offset + 1}`);
        }
      }
      output.splice(target, pattern.length, ...replacement);
      delta += replacement.length - pattern.length;
    } else {
      const target = findPattern(output, pattern, searchFrom);
      if (target < 0) throw new Error("Patch context was not found in the current file");
      output.splice(target, pattern.length, ...replacement);
      searchFrom = target + replacement.length;
    }
  }
  const result = output.join("\n");
  return eol === "\r\n" ? result.replace(/\n/g, "\r\n") : result;
}

export interface PatchOperation {
  path: string; operation: "create" | "update" | "delete"; patch?: string; content?: string;
}
function resolvePatchPath(input: string, baseDir: string): string {
  const cleaned = input.split("\t")[0]?.trim().replace(/^['"]|['"]$/g, "") ?? "";
  if (!cleaned || cleaned === "/dev/null") return cleaned;
  if (cleaned.startsWith("/") || /^[a-z]:[\\/]/i.test(cleaned)) return cleaned;
  return baseDir.replace(/[\\/]$/, "") + "/" + cleaned;
}
function parseHeaderPath(line: string): string {
  return line.replace(/^---\s+|^\+\+\+\s+/, "").split("\t")[0]?.trim() ?? "";
}
function stripGitPrefix(value: string): string { return value.replace(/^[ab]\//, ""); }

export function parseMultiFilePatch(patchText: string, baseDir: string): PatchOperation[] {
  const normalized = normalizeEol(patchText.trim());
  const operations: PatchOperation[] = [];
  if (!normalized) throw new Error("Patch cannot be empty");

  if (normalized.includes("*** Begin Patch") || normalized.includes("*** Update File:") || normalized.includes("*** Add File:") || normalized.includes("*** Delete File:")) {
    const lines = normalized.split("\n");
    let current: PatchOperation | null = null;
    const chunk: string[] = [];
    const flush = () => {
      if (!current) return;
      if (current.operation === "create") current.content = chunk.filter((line) => line.startsWith("+")).map((line) => line.slice(1)).join("\n");
      else if (current.operation === "update") current.patch = chunk.join("\n");
      operations.push(current);
      current = null;
      chunk.length = 0;
    };
    for (const line of lines) {
      if (line.startsWith("*** Update File:")) {
        flush(); current = { path: resolvePatchPath(line.slice(16).trim(), baseDir), operation: "update" };
      } else if (line.startsWith("*** Add File:")) {
        flush(); current = { path: resolvePatchPath(line.slice(13).trim(), baseDir), operation: "create" };
      } else if (line.startsWith("*** Delete File:")) {
        flush(); operations.push({ path: resolvePatchPath(line.slice(16).trim(), baseDir), operation: "delete" });
      } else if (line.startsWith("*** End Patch") || line.startsWith("*** Begin Patch")) continue;
      else if (current) chunk.push(line);
    }
    flush();
    return operations;
  }

  const blocks = normalized.split(/\n(?=---\s)/);
  for (const block of blocks) {
    const lines = block.trim().split("\n");
    if (!lines[0]?.startsWith("---") || !lines[1]?.startsWith("+++")) continue;
    const oldPath = stripGitPrefix(parseHeaderPath(lines[0]));
    const newPath = stripGitPrefix(parseHeaderPath(lines[1]));
    const operation = oldPath === "/dev/null" ? "create" : newPath === "/dev/null" ? "delete" : "update";
    if (operation === "update" && oldPath !== newPath) throw new Error("Rename patches are disabled");
    const target = operation === "delete" ? oldPath : newPath;
    const hunkText = lines.slice(2).join("\n");
    operations.push({
      path: resolvePatchPath(target, baseDir), operation, patch: hunkText,
      ...(operation === "create" ? { content: hunkText.split("\n").filter((line) => line.startsWith("+")).map((line) => line.slice(1)).join("\n") } : {})
    });
  }
  if (operations.length === 0) throw new Error("No file operations found in patch");
  return operations;
}
