import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { minimalEnvironment } from "../process/run-process.js";
import type { UpstreamConfig } from "../config.js";
import { SecretStore } from "../secrets/keyring.js";

export type ToolSafety = "read" | "write" | "blocked";
interface Connection { client: Client; transport: StreamableHTTPClientTransport | StdioClientTransport; stderr: () => string; }

export class McpUpstreamRegistry {
  private readonly connections = new Map<string, Connection>();
  constructor(private readonly configs: UpstreamConfig[], private readonly secrets: SecretStore) {}

  names(): string[] { return this.configs.map((config) => config.name); }
  isConnected(name: string): boolean { return this.connections.has(name); }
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
  async callTool(name: string, toolName: string, args: Record<string, unknown>): Promise<any> {
    const client = await this.getClient(name);
    return await client.callTool({ name: toolName, arguments: args });
  }
  async closeAll(): Promise<void> {
    const connections = [...this.connections.values()];
    this.connections.clear();
    await Promise.allSettled(connections.map(({ client }) => client.close()));
  }
  private requireConfig(name: string): UpstreamConfig {
    const config = this.configs.find((item) => item.name === name);
    if (!config) throw new Error(`Unknown upstream MCP server: ${name}`);
    return config;
  }
  private async getClient(name: string): Promise<Client> {
    const existing = this.connections.get(name);
    if (existing) return existing.client;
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
    const entry: Connection = { client, transport, stderr: () => stderrTail };
    // A dropped connection (network, remote restart, ssh exit) is reopened on the next call, never reused.
    client.onclose = () => { if (this.connections.get(name) === entry) this.connections.delete(name); };
    try {
      await client.connect(transport);
      this.connections.set(name, entry);
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      const detail = stderrTail.trim() ? ` (${stderrTail.trim().split(/\r?\n/).slice(-3).join(" | ")})` : "";
      throw new Error(`Could not connect to upstream '${name}': ${error instanceof Error ? error.message : String(error)}${detail}`);
    }
  }
}
