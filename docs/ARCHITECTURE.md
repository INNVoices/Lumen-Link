# Architecture

## Core idea

GPT-Agent is a **local MCP tool server**, not an agent model runtime.

```text
Ordinary ChatGPT conversation
  └─ ChatGPT model: planning, reasoning, tool selection, final answer
      └─ Custom MCP app in the user's ChatGPT workspace
          └─ OpenAI Secure MCP Tunnel (outbound connection from the PC)
              └─ tunnel-client
                  └─ stdio MCP process: GPT-Agent
                      ├─ Workspace Guard + Workspace Service
                      ├─ Patch Planner + ChangeSet Manager
                      ├─ Bounded Job Manager
                      └─ Upstream MCP Registry
                          └─ optional remote IDA MCP over the existing SSH tunnel
```

No Responses API model loop is required for the primary workflow. No ChatGPT cookies, browser sessions, internal tokens or subscription credentials are extracted. The model remains in the ChatGPT product.

## Why MCP

MCP gives the same tool contract to the current ChatGPT app and to future local integrations. GPT-Agent exposes stdio MCP because the official OpenAI tunnel client can connect a local stdio server to ChatGPT. Upstream MCP connections use Streamable HTTP.

The MCP server uses the official TypeScript SDK. The server is intentionally narrow: it exposes workspace, Git, patch, job and explicitly allowlisted upstream tools. It does not implement a second conversation history or model orchestration loop.

## Profiles and capability gates

The process profile is fixed at startup. The tool registry is built from that profile, so disallowed tools do not exist in the MCP tool list.

- `chatgpt-business`: workspace read, patch preparation/application, allowlisted jobs; Git commit is separately opt-in.
- `chatgpt-pro`: workspace read and Git inspection only.
- `l2ue5-ida-readonly`: no local workspace, no shell, no file writes; only explicitly configured upstream read tools.
- `lumen-readonly`: read-only workspace surface for future Lumen integration.
- `lumen-write`: write-capable workspace surface for Lumen, to be enabled only after Lumen's own approval and budget gates are connected.

The workspace root is fixed for the lifetime of a process. Use one tunnel profile per workspace rather than switching a shared process between unrelated projects.

## Change workflow

Two editing paths are available:

1. `prepare_patch`: accepts Codex-style `*** Begin Patch` operations or unified diffs. Existing files require SHA-256 values previously returned by `workspace_read_file`. New files are allowed. Delete and rename operations are refused.
2. `prepare_changes`: accepts complete UTF-8 file contents. Existing files require the original SHA-256; new files omit it.

Both create an in-memory change set and return a diff preview. `apply_changes` is a separate write tool. It rechecks every original hash before touching disk, uses atomic replacement for each file, and attempts rollback if a later file fails. A change set expires after 15 minutes.

## Command workflow

Commands are invoked by alias, not arbitrary executable path. The operator configures the alias-to-executable map. The model supplies an argument array, optional workspace-relative working directory and timeout.

- No shell command string or shell metacharacter interpretation.
- Windows `.cmd` wrappers are started through the cross-spawn compatibility layer with argument escaping.
- Process time, concurrency and output are bounded.
- Environment passed to child jobs is allowlisted; API keys and the tunnel runtime key are not inherited.
- Jobs expose status/result/cancel handles.
- No generic `git push`, deployment, release or destructive cleanup tool exists.

This still does not sandbox the behavior of an explicitly allowed executable. For example, `npm` may run lifecycle scripts. The operator must choose command aliases carefully and keep ChatGPT confirmation enabled for command execution.

## Upstream MCP

The registry connects only to configured Streamable HTTP servers. URLs must use HTTPS, except HTTP loopback. Credentials are retrieved from the OS credential store and sent as bearer headers; they never appear in config files or tool output.

Tool classification:

1. `readOnlyHint: true` is read.
2. `readOnlyHint: false` is blocked unless the exact tool is in the upstream's explicit write allowlist.
3. Tools without an annotation are blocked unless exact names are explicitly listed in `readOnlyTools` or `writeTools`.

The L2UE5.8 profile refuses write allowlists. It is not a substitute for a server-side read-only IDA credential.

## Lumen boundary

Lumen can later launch GPT-Agent as a local stdio MCP server. Lumen remains responsible for its own provider, session, account, budget, permissions, approval, transcript and event systems. GPT-Agent does not modify or replace those systems.

See [Lumen integration](CLIENTS.md).

## Deliberately out of scope

- Another chat UI or a model runtime.
- ChatGPT subscription OAuth/SIWC.
- Claude or Codex provider adapters.
- Browser automation and general computer-use control.
- Multi-agent delegation and subagent orchestration in the first milestone.
- L2World client control through the unrelated L2UE5.8 task-coordination Agent Bridge.
- Automatic remote IDA writes.
