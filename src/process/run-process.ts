import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import crossSpawn from "cross-spawn";
import path from "node:path";

export interface ProcessOptions {
  cwd: string; timeoutMs: number; maxOutputBytes: number;
  input?: string; signal?: AbortSignal; env?: NodeJS.ProcessEnv;
}
export interface ProcessResult {
  exitCode: number | null; stdout: string; stderr: string; durationMs: number;
  timedOut: boolean; aborted: boolean; truncated: boolean; error?: string;
}

/**
 * Non-secret variables Windows build tools rely on (MSBuild/vswhere read ProgramData, UBT and PowerShell read
 * processor, OS and module paths). Names that look like credentials are never passed, whatever their prefix.
 */
export const BUILD_ENVIRONMENT = [
  "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "USERPROFILE",
  "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES",
  "PROGRAMFILES(X86)", "PROGRAMW6432", "PROGRAMDATA", "ALLUSERSPROFILE", "PUBLIC",
  "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432", "COMSPEC", "OS",
  "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "PROCESSOR_LEVEL", "PROCESSOR_REVISION",
  "USERNAME", "USERDOMAIN", "COMPUTERNAME", "PSMODULEPATH", "DRIVERDATA",
  "VCTOOLSINSTALLDIR", "VSINSTALLDIR", "WINDOWSSDKDIR", "INCLUDE", "LIB", "LIBPATH"
];
const BUILD_PREFIXES = ["UE-", "UE_", "DOTNET_", "MSBUILD", "NUGET_", "VS1", "VCPKG_"];
const SECRET_NAME = /TOKEN|SECRET|PASSW|PWD|KEY|CREDENTIAL|AUTH|COOKIE|SESSION/i;

export function minimalEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowed = new Set(BUILD_ENVIRONMENT);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const name = key.toUpperCase();
    if (allowed.has(name) || (BUILD_PREFIXES.some((prefix) => name.startsWith(prefix)) && !SECRET_NAME.test(name))) env[key] = value;
  }
  return env;
}

export function redactOutput(value: string): string {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED TOKEN]")
    .replace(/\b(password|passwd|token|secret|api[_-]?key)\s*[:=]\s*([^\s"'\x60]+)/gi, "$1=[REDACTED]");
}

async function killProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    const code = await new Promise<number | null>((resolve) => {
      const killer = nodeSpawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
        shell: false, windowsHide: true, stdio: "ignore", env: minimalEnvironment()
      });
      killer.once("error", () => resolve(null));
      killer.once("close", (exitCode) => resolve(exitCode));
    });
    if (code !== 0) { try { child.kill("SIGKILL"); } catch { /* Process already exited. */ } }
    return;
  }
  try { process.kill(-child.pid, "SIGKILL"); }
  catch { try { child.kill("SIGKILL"); } catch { /* Process already exited. */ } }
}

export async function runProcess(program: string, args: string[], options: ProcessOptions): Promise<ProcessResult> {
  const startedAt = Date.now();
  return await new Promise((resolve) => {
    // Long builds put the errors at the end: keep the beginning (shared budget, arrival order) and the latest
    // bytes of each stream. Total kept bytes never exceed maxOutputBytes.
    const budget = Math.max(1, options.maxOutputBytes);
    const stdoutBytes: Buffer[] = [];
    const stderrBytes: Buffer[] = [];
    const tailLimit = Math.floor(budget * 3 / 8);
    const tails = new Map<Buffer[], { chunks: Buffer[]; size: number; dropped: number }>([
      [stdoutBytes, { chunks: [], size: 0, dropped: 0 }], [stderrBytes, { chunks: [], size: 0, dropped: 0 }]
    ]);
    let remaining = budget - 2 * tailLimit;
    let timedOut = false;
    let aborted = false;
    let truncated = false;
    let settled = false;
    let processError: string | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    const child = crossSpawn(program, args, {
      cwd: options.cwd, env: options.env ?? minimalEnvironment(), shell: false,
      windowsHide: true, detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });

    const append = (target: Buffer[], chunk: Buffer): void => {
      const head = chunk.subarray(0, Math.max(0, remaining));
      if (head.length) { target.push(head); remaining -= head.length; }
      const rest = chunk.subarray(head.length);
      if (!rest.length) return;
      const tail = tails.get(target)!;
      if (tailLimit <= 0) { tail.dropped += rest.length; truncated = true; return; }
      tail.chunks.push(rest); tail.size += rest.length;
      while (tail.size > tailLimit) {
        const first = tail.chunks[0]!, extra = tail.size - tailLimit;
        if (first.length <= extra) { tail.chunks.shift(); tail.size -= first.length; tail.dropped += first.length; }
        else { tail.chunks[0] = first.subarray(extra); tail.size -= extra; tail.dropped += extra; }
        truncated = true;
      }
    };
    const text = (target: Buffer[]): string => {
      const tail = tails.get(target)!;
      const start = Buffer.concat(target).toString("utf8");
      if (!tail.chunks.length) return start;
      let end = Buffer.concat(tail.chunks).toString("utf8");
      if (!tail.dropped) return start + end;
      // Resume at a line start so the kept tail is readable (a cut UTF-8 sequence is dropped with it).
      const newline = end.indexOf("\n");
      if (newline >= 0 && newline < 4096) end = end.slice(newline + 1);
      return `${start}\n… [пропущено ${tail.dropped} байт середины вывода; ниже последние строки] …\n${end}`;
    };

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode,
        stdout: redactOutput(text(stdoutBytes)),
        stderr: redactOutput(text(stderrBytes)),
        durationMs: Date.now() - startedAt, timedOut, aborted, truncated,
        ...(processError ? { error: redactOutput(processError) } : {})
      });
    };

    const terminate = (): void => {
      if (settled || killTimer) return;
      if (process.platform === "win32") {
        void killProcessTree(child);
        killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* Process already exited. */ } }, 3_000);
      } else {
        try { if (child.pid) process.kill(-child.pid, "SIGTERM"); else child.kill("SIGTERM"); }
        catch { try { child.kill("SIGTERM"); } catch { /* Process already exited. */ } }
        killTimer = setTimeout(() => { void killProcessTree(child); }, 1_500);
      }
      killTimer.unref();
    };

    const onAbort = (): void => { aborted = true; terminate(); };
    const timeout = setTimeout(() => { timedOut = true; terminate(); }, Math.max(1, options.timeoutMs));
    timeout.unref();

    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    child.stdout?.on("data", (chunk: Buffer) => append(stdoutBytes, Buffer.from(chunk)));
    child.stderr?.on("data", (chunk: Buffer) => append(stderrBytes, Buffer.from(chunk)));
    child.on("error", (error) => { processError = error.message; finish(null); });
    child.on("close", (code) => finish(code));
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}
