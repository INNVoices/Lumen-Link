import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

const SENSITIVE_SEGMENTS = new Set([".git", ".ssh", ".aws", ".azure", ".gcloud", ".gnupg", ".kube"]);
const SENSITIVE_NAMES = [
  /^\.env(?:\..*)?$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.git-credentials$/i,
  /^credentials\.json$/i, /^secrets?(?:\..*)?$/i, /^id_(?:rsa|ed25519|ecdsa|dsa)$/i
];
const SENSITIVE_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".keystore"]);
const RESERVED_WINDOWS_NAME = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]?|LPT[1-9¹²³]?)(?:\..*)?$/i;
export const IGNORED_DIRECTORIES = new Set([
  ".git", "node_modules", "Binaries", "Intermediate", "Saved", "DerivedDataCache",
  ".vs", ".idea", "dist", "build", "coverage", ".next", ".turbo", ".venv",
  "venv", "__pycache__", "target", "Temp", "Logs"
]);

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
function validateSegment(segment: string): void {
  if (!segment || segment === "." || segment === "..") return;
  if (segment.includes(":")) throw new Error("Alternate data streams are not allowed");
  if (/[\u0000-\u001f<>:"|?*]/.test(segment)) throw new Error("Path contains a character that is not safe across Windows and POSIX filesystems");
  if (/[ .]$/.test(segment)) throw new Error("Path segments ending in dots or spaces are not allowed");
  if (RESERVED_WINDOWS_NAME.test(segment)) throw new Error("Reserved Windows device names are not allowed");
}

export function normalizeRelativePath(value: string, allowRoot = false): string {
  if (typeof value !== "string" || value.includes("\0")) throw new Error("Path contains a null byte or is not a string");
  if (path.isAbsolute(value) || /^[a-z]:/i.test(value) || value.startsWith("\\\\") || value.startsWith("//")) {
    throw new Error("Absolute paths, drive-qualified paths and UNC paths are not allowed");
  }
  const normalized = value.replace(/\\/g, "/");
  const rawSegments = normalized.split("/");
  if (rawSegments.some((segment) => segment === "..")) throw new Error("Path traversal is not allowed");
  const segments = rawSegments.filter((segment) => segment && segment !== ".");
  for (const segment of segments) validateSegment(segment);
  if (!allowRoot && segments.length === 0) throw new Error("A relative file path is required");
  return segments.join(path.sep);
}

export function isSensitivePath(relativePath: string): boolean {
  const segments = relativePath.replace(/\\/g, "/").split("/").filter(Boolean);
  for (const segment of segments) {
    if (SENSITIVE_SEGMENTS.has(segment.toLowerCase())) return true;
    if (SENSITIVE_NAMES.some((pattern) => pattern.test(segment))) return true;
    if (SENSITIVE_EXTENSIONS.has(path.extname(segment.toLowerCase()))) return true;
  }
  return false;
}

export class WorkspaceGuard {
  private constructor(readonly root: string) {}
  static async create(rootPath: string): Promise<WorkspaceGuard> {
    const root = await realpath(path.resolve(rootPath));
    const rootInfo = await stat(root);
    if (!rootInfo.isDirectory()) throw new Error("Configured workspace root is not a directory");
    return new WorkspaceGuard(root);
  }
  private candidate(relativePath: string, allowRoot = false): string {
    const relative = normalizeRelativePath(relativePath, allowRoot);
    const candidate = path.resolve(this.root, relative);
    if (!isInside(this.root, candidate)) throw new Error("Path escapes the configured workspace");
    const canonicalRelative = path.relative(this.root, candidate);
    if (isSensitivePath(canonicalRelative)) throw new Error("Access to sensitive paths is blocked");
    return candidate;
  }
  private assertCanonicalSafe(canonical: string): void {
    if (!isInside(this.root, canonical)) throw new Error("Path escapes the configured workspace");
    if (isSensitivePath(path.relative(this.root, canonical))) throw new Error("Access to sensitive paths through links is blocked");
  }
  async resolveDirectory(relativePath = "."): Promise<string> {
    const candidate = this.candidate(relativePath, true);
    const canonical = await realpath(candidate);
    if (!isInside(this.root, canonical)) throw new Error("Directory symlink escapes the configured workspace");
    this.assertCanonicalSafe(canonical);
    if (!(await stat(canonical)).isDirectory()) throw new Error("Requested path is not a directory");
    return canonical;
  }
  async resolveRead(relativePath: string): Promise<string> {
    const candidate = this.candidate(relativePath);
    const canonical = await realpath(candidate);
    if (!isInside(this.root, canonical)) throw new Error("File symlink escapes the configured workspace");
    this.assertCanonicalSafe(canonical);
    const info = await lstat(candidate);
    if (info.isSymbolicLink()) throw new Error("Reading through symbolic links is disabled");
    if (!info.isFile()) throw new Error("Only regular text files can be read");
    if (info.nlink > 1) throw new Error("Hard-linked files are not read through GPT-Agent");
    return canonical;
  }
  /** Canonical nearest existing ancestor of a write target; missing folders below it are created only on apply. */
  private async existingAncestor(directory: string): Promise<string> {
    for (let current = directory; ; current = path.dirname(current)) {
      try {
        const canonical = await realpath(current);
        if (!isInside(this.root, canonical)) throw new Error("Parent directory escapes the configured workspace");
        this.assertCanonicalSafe(canonical);
        if (!(await stat(canonical)).isDirectory()) throw new Error("A parent of the target path is not a directory");
        return canonical;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !isInside(this.root, path.dirname(current)) || current === this.root) throw error;
      }
    }
  }
  async resolveWrite(relativePath: string): Promise<string> {
    const candidate = this.candidate(relativePath);
    await this.existingAncestor(path.dirname(candidate));
    try {
      const info = await lstat(candidate);
      if (info.isSymbolicLink()) throw new Error("Writing through symbolic links is disabled");
      if (!info.isFile()) throw new Error("Only regular files can be replaced");
      if (info.nlink > 1) throw new Error("Hard-linked files cannot be replaced");
      const canonical = await realpath(candidate);
      this.assertCanonicalSafe(canonical);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return candidate;
  }
  /** Creates missing parent folders of a validated write target one level at a time, re-checking each new level. */
  async ensureParent(relativePath: string): Promise<void> {
    const candidate = this.candidate(relativePath);
    const missing: string[] = [];
    for (let current = path.dirname(candidate); isInside(this.root, current) && current !== this.root; current = path.dirname(current)) {
      try { await lstat(current); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; missing.unshift(current); }
    }
    for (const directory of missing) {
      await this.existingAncestor(path.dirname(directory));
      await mkdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
      await this.existingAncestor(directory);
    }
  }
  relative(absolutePath: string): string {
    if (!isInside(this.root, absolutePath)) throw new Error("Path escapes the configured workspace");
    return path.relative(this.root, absolutePath).split(path.sep).join("/");
  }
}
