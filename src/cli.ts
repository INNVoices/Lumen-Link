import { stdin, stdout, stderr } from "node:process";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { ChangeSetManager } from "./workspace/change-set-manager.js";
import { JobManager } from "./jobs/job-manager.js";
import { createMcpServer } from "./mcp/server.js";
import { SecretStore } from "./secrets/keyring.js";
import { PatchPlanner } from "./workspace/patch-planner.js";
import { WorkspaceService } from "./workspace/workspace-service.js";
import { McpUpstreamRegistry } from "./upstreams/mcp-registry.js";

for (const key of ["CONTROL_PLANE_API_KEY", "OPENAI_API_KEY", "OPENAI_ADMIN_KEY"]) delete process.env[key];

const HELP = `GPT-Agent — local MCP tools for ordinary ChatGPT conversations and Lumen

Usage:
  gpt-agent --profile chatgpt-business --root <project-path> [--config <file>]
  gpt-agent --profile chatgpt-pro --root <project-path> [--config <file>]
  gpt-agent --profile l2ue5-ida-readonly [--config <file>]
  gpt-agent --profile lumen-readonly --root <project-path> [--config <file>]
  gpt-agent --profile lumen-write --root <project-path> [--config <file>]
  gpt-agent secret set <name>
  gpt-agent secret delete <name>

Profiles:
  chatgpt-business   Workspace reads, preview/apply writes and optional allowlisted jobs.
  chatgpt-pro        Read/fetch only. No write or command tools are registered.
  l2ue5-ida-readonly No local workspace or shell. Only configured read-only remote MCP tools.
  lumen-readonly     Read-only workspace profile for a future Lumen MCP integration.
  lumen-write        Write/command profile for Lumen; enable only after Lumen approval/budget gates are wired.

The MCP protocol uses stdin/stdout. Diagnostics are written to stderr only.
`;

async function readSecretHidden(prompt: string): Promise<string> {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") throw new Error("Secret entry requires an interactive terminal");
  return await new Promise<string>((resolve, reject) => {
    let value = "";
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") { cleanup(); reject(new Error("Secret entry cancelled")); return; }
        if (char === "\r" || char === "\n") { cleanup(); stdout.write("\n"); resolve(value); return; }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " " && char !== "\u007f") value += char;
      }
    };
    const cleanup = () => { stdin.off("data", onData); stdin.setRawMode(false); stdin.pause(); };
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function runSecretCommand(args: string[]): Promise<void> {
  const [, action, name] = args;
  if (!action || !name) throw new Error("Use: gpt-agent secret set <name> or gpt-agent secret delete <name>");
  const store = new SecretStore();
  if (action === "set") {
    const value = await readSecretHidden(`Enter secret '${name}' (input hidden): `);
    store.set(name, value);
    stdout.write(`Stored '${name}' in the operating-system credential store.\n`);
  } else if (action === "delete") {
    store.delete(name);
    stdout.write(`Deleted '${name}' from the operating-system credential store.\n`);
  } else throw new Error("Supported secret actions are set and delete");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "secret") { await runSecretCommand(args); return; }
  if (args.includes("--help") || args.includes("-h")) { stdout.write(HELP); return; }

  const config = loadConfig(args);
  const workspace = config.workspaceRoot
    ? await WorkspaceService.create(config.workspaceRoot, {
        readMaxBytes: config.readMaxBytes, searchMaxFiles: config.searchMaxFiles,
        maxSearchBytes: config.maxSearchBytes, maxOutputBytes: config.maxOutputBytes,
        commitAuthorName: config.commitAuthorName
      })
    : undefined;
  const changes = workspace && (config.profile === "chatgpt-business" || config.profile === "lumen-write")
    ? new ChangeSetManager(workspace.guard, {
        maxFileBytes: config.readMaxBytes, maxTotalBytes: config.readMaxBytes * 4,
        maxFiles: 50, ttlMs: 15 * 60 * 1_000
      })
    : undefined;
  const patches = workspace && changes ? new PatchPlanner(workspace, changes) : undefined;
  const jobs = new JobManager({
    maxConcurrentJobs: config.maxConcurrentJobs, maxQueuedJobs: config.maxQueuedJobs,
    maxOutputBytes: config.maxOutputBytes, defaultTimeoutMs: config.maxCommandMs,
    maxTimeoutMs: config.maxCommandMs
  });
  const secrets = new SecretStore();
  const upstreams = new McpUpstreamRegistry(config.upstreams, secrets);
  const dependencies = {
    config,
    ...(workspace ? { workspace } : {}),
    ...(changes ? { changes } : {}),
    ...(patches ? { patches } : {}),
    jobs, upstreams
  };
  const handle = serveStdio(() => createMcpServer(dependencies));
  const shutdown = () => { jobs.close(); void upstreams.closeAll(); void handle.close(); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  stderr.write(`GPT-Agent MCP server ready · profile=${config.profile}${workspace ? ` · root=${workspace.guard.root}` : ""}\n`);
}

main().catch((error) => {
  stderr.write(`GPT-Agent: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
