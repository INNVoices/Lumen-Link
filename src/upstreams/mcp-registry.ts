import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { minimalEnvironment } from "../process/run-process.js";
import type { UpstreamConfig } from "../config.js";
import { SecretStore } from "../secrets/keyring.js";

export type ToolSafety = "read" | "write" | "blocked";
interface Connection { client: Client; ready: Promise<Client>; connected: boolean; stderr: () => string; }
type Arguments = Record<string, unknown>;

function registrationAcknowledged(result: any, args: Arguments): boolean {
  if (result.isError || typeof args.agent_id !== "string") return false;
  try {
    const value = JSON.parse(result.content?.[0]?.text);
    return value?.ok !== false && (value?.registered === args.agent_id || (value?.registered === true && value.agent_id === args.agent_id));
  } catch { return false; }
}

function registrationRequired(result: any): boolean {
  return result.isError === true && result.content?.length === 1 && result.content[0].type === "text" &&
    result.content[0].text.trim() === "Call register_agent before using coordination tools";
}

export class McpUpstreamRegistry {
  private readonly connections = new Map<string, Connection>();
  // Each executor owns one project and its owner-configured bridge identity. Never persist registration across executors.
  private registration: { client: Client; args: Arguments } | undefined;
  private bridgeWrites: Promise<void> = Promise.resolve();
  constructor(private readonly configs: UpstreamConfig[], private readonly secrets: SecretStore) {}

  names(): string[] { return this.configs.map((config) => config.name); }
  isConnected(name: string): boolean { return this.connections.get(name)?.connected === true; }
  async status(): Promise<Array<{ name: string; transport: string; connected: boolean }>> {
    return this.configs.map((config) => ({ name: config.name, transport: config.transport, connected: this.isConnected(config.name), ...(this.connections.get(config.name)?.stderr().trim() ? { lastStderr: this.connections.get(config.name)!.stderr().trim().slice(-500) } : {}) }));
  }
  async listTools(name: string): Promise<any[]> {
    const client = await this.getClient(name);
    const response = await client.listTools();
    return response.tools ?? [];
  }
  classify(name: string, tool: any): ToolSafety {
    const config = this.requireConfig(name);
    const toolName = String(tool.name ?? "");
    const annotations = tool.annotations ?? {};
    const isExplicitWrite = config.writeTools?.includes(toolName) ?? false;
    if (annotations.destructiveHint === true) return isExplicitWrite ? "write" : "blocked";
    if (annotations.readOnlyHint === true) return "read";
    if (annotations.readOnlyHint === false) return isExplicitWrite ? "write" : "blocked";
    if (config.readOnlyTools.includes(toolName)) return "read";
    if (isExplicitWrite) return "write";
    return "blocked";
  }
  async callTool(name: string, toolName: string, args: Arguments, safety?: "read" | "write"): Promise<any> {
    const client = await this.getClient(name);
    // Classify and dispatch on the same connection even when SSH drops between calls.
    const tools = safety ? (await client.listTools()).tools ?? [] : [];
    if (safety) {
      const target = tools.find(tool => tool.name === toolName);
      if (!target) throw new Error(`Tool '${toolName}' is not exposed by upstream '${name}'`);
      if (this.classify(name, target) !== safety) throw new Error(safety === "read" ? "Upstream tool is not classified as read-only" : "Upstream tool is not explicitly allowlisted for writes");
    }
    const invoke = () => client.callTool({ name: toolName, arguments: args });
    if (name !== "agent_bridge" || safety !== "write") return invoke();

    // Registration is session-wide. Order writes so two in-flight calls cannot restore conflicting registrations.
    const operation = this.bridgeWrites.then(async () => {
      if (this.connections.get(name)?.client !== client) throw new Error("Agent Bridge connection closed before dispatch");
      if (toolName === "register_agent" || toolName === "unregister_agent") {
        this.registration = undefined;
        const result = await invoke();
        if (toolName === "register_agent" && registrationAcknowledged(result, args) && this.connections.get(name)?.client === client) {
          this.registration = { client, args: structuredClone(args) };
        }
        return result;
      }
      const saved = this.registration;
      if (!saved) return invoke();
      const restore = async () => {
        const register = tools.find(tool => tool.name === "register_agent");
        if (!register || this.classify(name, register) !== "write") throw new Error("Agent Bridge registration is no longer allowed");
        const result = await client.callTool({ name: "register_agent", arguments: saved.args });
        if (!registrationAcknowledged(result, saved.args)) throw new Error("Agent Bridge did not confirm registration. The requested operation was not dispatched.");
        saved.client = client;
      };
      const freshConnection = saved.client !== client;
      if (freshConnection) await restore();
      const result = await invoke();
      // This exact Bridge rejection is issued before the coordination handler starts. Transport exceptions,
      // timeouts, other tool errors and a second refusal are returned without replaying a write.
      if (!freshConnection && registrationRequired(result)) {
        await restore();
        return invoke();
      }
      return result;
    });
    this.bridgeWrites = operation.then(() => {}, () => {});
    return operation;
  }
  async closeAll(): Promise<void> {
    const connections = [...this.connections.values()];
    this.connections.clear();
    this.registration = undefined;
    await Promise.allSettled(connections.map(({ client }) => client.close()));
  }
  private requireConfig(name: string): UpstreamConfig {
    const config = this.configs.find((item) => item.name === name);
    if (!config) throw new Error(`Unknown upstream MCP server: ${name}`);
    return config;
  }
  private async getClient(name: string): Promise<Client> {
    const existing = this.connections.get(name);
    if (existing) return existing.ready;
    const config = this.requireConfig(name);
    const headers: Record<string, string> = {};
    if (config.tokenKey) {
      const token = this.secrets.get(config.tokenKey);
      if (!token) throw new Error(`Missing OS keyring secret '${config.tokenKey}' for upstream '${name}'`);
      headers.Authorization = `Bearer ${token}`;
    }
    const client = new Client({ name: `gpt-agent-${config.name}`, version: "0.1.0" });
    let stderrTail = "";
    let transport: StreamableHTTPClientTransport | StdioClientTransport;
    if (config.transport === "stdio") {
      // Fixed owner-configured process (e.g. OpenSSH to a remote MCP); minimal environment, no shell.
      const env = Object.fromEntries(Object.entries(minimalEnvironment()).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      const stdio = new StdioClientTransport({ command: config.command!, args: config.args ?? [], env, stderr: "pipe" });
      stdio.stderr?.on("data", (chunk: Buffer) => { stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000); });
      transport = stdio;
    } else {
      transport = new StreamableHTTPClientTransport(new URL(config.url!), {
        requestInit: { headers }, redirectPolicy: "same-origin"
      });
    }
    const entry: Connection = { client, connected: false, stderr: () => stderrTail, ready: Promise.resolve().then(async () => {
      try {
        if (this.connections.get(name) !== entry) throw new Error("Connection closed before initialization");
        await client.connect(transport);
        if (this.connections.get(name) !== entry) throw new Error("Connection closed during initialization");
        entry.connected = true;
        return client;
      } catch (error) {
        if (this.connections.get(name) === entry) this.connections.delete(name);
        await client.close().catch(() => undefined);
        const detail = stderrTail.trim() ? ` (${stderrTail.trim().split(/\r?\n/).slice(-3).join(" | ")})` : "";
        throw new Error(`Could not connect to upstream '${name}': ${error instanceof Error ? error.message : String(error)}${detail}`);
      }
    }) };
    client.onclose = () => { if (this.connections.get(name) === entry) this.connections.delete(name); };
    this.connections.set(name, entry);
    return entry.ready;
  }
}
