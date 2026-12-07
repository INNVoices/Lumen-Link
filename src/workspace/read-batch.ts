import type { WorkspaceService } from "./workspace-service.js";
import type { GitService } from "./git-service.js";

export interface ReadCall { callId: string; name: string; arguments?: Record<string, unknown> | undefined; }
export type ReadHandler = (args: Record<string, unknown>) => Promise<unknown>;

/** Application-level batch, not JSON-RPC batching. Only an explicit read allowlist is callable. */
export async function batchRead(calls: ReadCall[], handlers: Record<string, ReadHandler>, maxResultChars = 10_000, concurrency = 4, deadlineMs = 20_000) {
  if (!calls.length || calls.length > 12) throw new Error("A read batch needs 1–12 operations");
  if (new Set(calls.map(c => c.callId)).size !== calls.length) throw new Error("callId must be unique within a batch");
  const output: Array<Record<string, unknown>> = new Array(calls.length);
  let cursor = 0;
  const deadline = Date.now() + Math.min(20_000, Math.max(1, deadlineMs));
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, concurrency), calls.length) }, async () => {
    while (cursor < calls.length) {
      const index = cursor++; const call = calls[index]!;
      try {
        if (!Object.hasOwn(handlers, call.name)) throw new Error(`Not an allowed batch read: ${call.name}`);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error("Batch deadline exceeded");
          const value = await Promise.race([handlers[call.name]!(call.arguments ?? {}), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Batch deadline exceeded")), remaining); })]);
          output[index] = { callId: call.callId, name: call.name, status: "ok", result: value };
        } finally { if (timer) clearTimeout(timer); }
      } catch (error) { output[index] = { callId: call.callId, name: call.name, status: "error", error: (error instanceof Error ? error.message : String(error)).slice(0,200) }; }
    }
  }));
  // Bound the final serialized envelope; preserve one explicit outcome per call.
  const limit = Math.min(11_000, Math.max(4_000, maxResultChars));
  for (let i = output.length - 1; JSON.stringify({ results: output, truncated: true, maxResultChars: limit }, null, 2).length > limit && i >= 0; i--) {
    const item = output[i]!;
    output[i] = item.status === "error" ? {callId:item.callId,status:"error",error:String(item.error).slice(0,60)} : {callId:item.callId,status:"truncated",retry:"Read separately with smaller limits"};
  }
  return { results: output, truncated: output.some(item => item.status === "truncated"), maxResultChars: limit };
}

export async function projectSnapshot(workspace: WorkspaceService, git: GitService, capabilities: unknown, aliases: string[], directory = ".") {
  const tasks = {
    git_status: () => workspace.gitStatus(), git_branches: () => git.overview(), git_log: () => workspace.gitLog(3),
    files: () => workspace.listFiles(directory, 50)
  };
  const batch = await batchRead(Object.keys(tasks).map(name=>({callId:name,name})),Object.fromEntries(Object.entries(tasks).map(([name,run])=>[name,async()=>run()])),8500);
  return { root: workspace.guard.root, capabilities, commandAliases: aliases, observedAt: new Date().toISOString(), atomic: false, remoteTrackingRefs: "local; fetch is never implicit", ...batch };
}
