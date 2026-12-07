import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

interface RpcMessage { id?: string | number | null; result?: Record<string, unknown>; error?: unknown; }
type MessageListener = (message: RpcMessage) => void;
const listenersByChild = new WeakMap<ChildProcessWithoutNullStreams, MessageListener[]>();

function dispatch(child: ChildProcessWithoutNullStreams, message: RpcMessage): void {
  for (const listener of [...(listenersByChild.get(child) ?? [])]) listener(message);
}

function waitForMessage(
  child: ChildProcessWithoutNullStreams,
  id: number,
  messages: RpcMessage[],
  timeoutMs = 12_000
): Promise<RpcMessage> {
  const existing = messages.find((message) => message.id === id);
  if (existing) return Promise.resolve(existing);
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.reject(new Error(`MCP process exited before response id=${id}`));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => cleanup(new Error(`Timed out waiting for MCP response id=${id}`)), timeoutMs);
    const onMessage: MessageListener = (message) => {
      if (message.id === id) cleanup(undefined, message);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup(new Error(`MCP process exited before response id=${id}: code=${code}, signal=${signal}`));
    };
    const listeners = listenersByChild.get(child) ?? [];
    listeners.push(onMessage);
    listenersByChild.set(child, listeners);
    const cleanup = (error?: Error, message?: RpcMessage) => {
      clearTimeout(timer);
      child.off("close", onExit);
      const index = listeners.indexOf(onMessage);
      if (index >= 0) listeners.splice(index, 1);
      if (error) reject(error);
      else resolve(message!);
    };
    child.once("close", onExit);
  });
}

async function stopMcp(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3_000);
    child.once("close", () => { clearTimeout(timer); resolve(); });
  });
}

async function startMcp(profile: string, root: string, configPath?: string): Promise<{
  child: ChildProcessWithoutNullStreams; messages: RpcMessage[]; tools: Array<Record<string, unknown>>;
}> {
  const entry = path.resolve("src/cli.ts");
  const args = ["--import", "tsx", entry, "--profile", profile, "--root", root];
  if (configPath) args.push("--config", configPath);
  const child = spawn(process.execPath, args, { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const messages: RpcMessage[] = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string | Buffer) => {
    buffer += chunk.toString();
    while (buffer.includes("\n")) {
      const index = buffer.indexOf("\n");
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line) as RpcMessage;
        messages.push(message);
        dispatch(child, message);
      } catch {
        messages.push({ error: `Non-JSON stdout: ${line}` });
      }
    }
  });

  try {
    child.stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: {
        protocolVersion: "2025-06-18", capabilities: {},
        clientInfo: { name: "gpt-agent-test", version: "1.0.0" }
      }
    }) + "\n");
    const initialized = await waitForMessage(child, 1, messages);
    assert.ok(initialized.result, JSON.stringify(initialized));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
    const listed = await waitForMessage(child, 2, messages);
    assert.ok(listed.result, JSON.stringify(listed));
    return { child, messages, tools: (listed.result.tools ?? []) as Array<Record<string, unknown>> };
  } catch (error) {
    await stopMcp(child);
    throw error;
  }
}

test("stdio MCP exposes read-only tools in the Pro profile", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-mcp-pro-"));
  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    const result = await startMcp("chatgpt-pro", directory);
    child = result.child;
    const names = result.tools.map((tool) => String(tool.name));
    assert.ok(names.includes("workspace_info"));
    assert.ok(names.includes("workspace_read_file"));
    assert.ok(names.includes("git_status"));
    for (const forbidden of ["workspace_create_directory", "prepare_changes", "prepare_patch", "apply_changes", "run_job", "job_cancel", "git_commit", "git_switch", "git_fetch", "git_pull", "git_push", "prepare_file_move"]) {
      assert.ok(!names.includes(forbidden), `Pro must not expose ${forbidden}`);
    }
    assert.ok(result.messages.every((message) => !message.error), "stdout must contain only JSON-RPC messages");
  } finally {
    if (child) await stopMcp(child);
    await rm(directory, { recursive: true, force: true });
  }
});

test("stdio MCP exposes the configured write surface in the Business profile", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-mcp-business-"));
  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    const configPath = path.join(directory, "config.json");
    await writeFile(configPath, JSON.stringify({
      workspaceRoot: directory,
      commandAllowlist: { node: process.execPath },
      allowGitCommit: true, allowGitNetwork: true
    }));
    const result = await startMcp("chatgpt-business", directory, configPath);
    child = result.child;
    const names = result.tools.map((tool) => String(tool.name));
    for (const required of ["prepare_changes", "prepare_patch", "apply_changes", "run_job", "job_status", "job_result", "job_cancel", "git_commit", "git_switch", "git_fetch", "git_pull", "git_push", "prepare_file_move"]) {
      assert.ok(names.includes(required), `Business should expose ${required}`);
    }
    assert.ok(result.messages.every((message) => !message.error), "stdout must contain only JSON-RPC messages");
  } finally {
    if (child) await stopMcp(child);
    await rm(directory, { recursive: true, force: true });
  }
});

test("Business MCP performs read, preview, apply and a command job end to end", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-mcp-flow-"));
  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    const configPath = path.join(directory, "config.json");
    await writeFile(configPath, JSON.stringify({ commandAllowlist: { node: process.execPath } }));
    const result = await startMcp("chatgpt-business", directory, configPath);
    child = result.child;
    let id = 10;
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const requestId = id++;
      child!.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name, arguments: args } }) + "\n");
      const response = await waitForMessage(child!, requestId, result.messages);
      assert.ok(!response.error, JSON.stringify(response));
      assert.ok(!response.result?.isError, JSON.stringify(response));
      const content = response.result!.content as Array<{ text: string }>;
      return JSON.parse(content[0]!.text) as Record<string, unknown>;
    };
    const info = await call("workspace_info");
    assert.equal(info.profile, "chatgpt-business");
    assert.deepEqual(info.commandAliases, ["node"]);
    await call("workspace_create_directory", { path: "nested/example" });
    const preview = await call("prepare_changes", { changes: [{ path: "nested/example/note.txt", content: "before\n" }] });
    assert.equal((await call("apply_changes", { changeSetId: preview.changeSetId })).applied, true);
    const file = await call("workspace_read_file", { path: "nested/example/note.txt" });
    const update = await call("prepare_changes", { changes: [{ path: "nested/example/note.txt", content: "after\n", expectedSha256: file.sha256 }] });
    await call("apply_changes", { changeSetId: update.changeSetId });
    assert.equal((await call("workspace_read_file", { path: "nested/example/note.txt" })).content, "after\n");
    const combined = await call("batch_read", { calls: [
      {callId:"read",name:"workspace_read_file",arguments:{path:"nested/example/note.txt"}},
      {callId:"missing",name:"workspace_read_file",arguments:{path:"missing-file.txt"}},
      {callId:"write",name:"git_push",arguments:{}}
    ]});
    assert.deepEqual((combined.results as Array<{status:string}>).map(item=>item.status),["ok","error","error"]);
    const snapshot = await call("project_snapshot", {path:"nested"});
    assert.equal(snapshot.root,await realpath(directory),"root is reported in canonical form (8.3 temp names expand)");
    const moveFile = await call("workspace_read_file", { path: "nested/example/note.txt" });
    const move = await call("prepare_file_move", { source: "nested/example/note.txt", destination: "nested/example/moved.txt", expectedSha256: moveFile.sha256 });
    await call("apply_changes", { changeSetId: move.changeSetId });
    const moved = await call("workspace_read_file", { path: "nested/example/moved.txt" });
    const deletion = await call("prepare_changes", { changes: [{ path: "nested/example/moved.txt", content: null, expectedSha256: moved.sha256 }] });
    await call("apply_changes", { changeSetId: deletion.changeSetId });
    const job = await call("run_job", { program: "node", args: ["-e", "console.log('smoke-ok')"] });
    let status = await call("job_status", { jobId: job.jobId });
    for (let attempt = 0; ["queued", "running"].includes(String(status.state)) && attempt < 50; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      status = await call("job_status", { jobId: job.jobId });
    }
    assert.equal(status.state, "completed");
    assert.equal(status.exitCode, 0);
    assert.match(String((await call("job_result", { jobId: job.jobId })).stdout), /smoke-ok/);
    // Tool errors must remain model-readable and must not perform the write.
    const requestId = id++;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: "workspace_create_directory", arguments: { path: ".git/forbidden" } } }) + "\n");
    assert.equal((await waitForMessage(child, requestId, result.messages)).result?.isError, true);
  } finally {
    if (child) await stopMcp(child);
    await rm(directory, { recursive: true, force: true });
  }
});
