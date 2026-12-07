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

## Conversation auto-follow

`vendor/web-mcp-bridge/content_scripts/scroll-follow.js` owns the page-local auto-follow controller. It discovers the scroll container from the latest ChatGPT message and its ancestors, then watches DOM changes and element size changes. Follow state is stored in `sessionStorage` by conversation, so each tab has an independent preference. User scroll-up pauses following; returning to the bottom resumes it. The controller does not activate tabs or move focus. A suspended background page is reconciled when Chrome resumes it.

The compact control is part of the existing Lumen bar in `ui_widget.js`; it directly toggles follow/pause and reports whether a conversation scroll container is available.

## Project Instructions

Project instructions are stored by `scripts/native/project-instructions.js` in extension-local storage, keyed by a normalized canonical workspace identity. They are not keyed by conversation ID and are not an execution policy. The native worker includes the current project's instructions in its `GET_STATE` snapshot; the existing project section in the Lumen panel provides the editor, save state and clear action.

Before a manual or queued message is submitted, `PROJECT_CONTEXT_BEGIN` resolves the current workspace binding and returns its latest instructions. It also creates a short-lived per-conversation context lease in local storage. While that lease is active, project switching and instruction edits are refused, preventing a stale project context from being attached during a send. `PROJECT_CONTEXT_END` releases it after submission; an abandoned lease expires automatically.

`core_bridge.js` appends `WMB.buildProjectContext()` to both manual and queued user messages. The project block is explicitly labelled as user-authored context, not system policy or permission. `agent-protocol.js` recognizes it as a context block and `work-log.js` folds it into the existing Lumen context disclosure, keeping the visible user request clean. When the bridge is offline, the cached workspace binding still allows local project instructions to be included.

## Windows release pipeline

`Build-Release.bat` is the one-click entry point. It delegates to `scripts/native/build-release.ps1`, which runs dependency installation, type/unit/DOM tests, source acceptance, harness E2E, Windows installer packaging and packaged-extension acceptance. The stage script stamps the extension with the exact Git source commit. The installer and unpacked extension are copied from the same package stage into a new, non-overwriting release directory and verified against SHA-256 checksums. See [BUILD-RELEASE.md](BUILD-RELEASE.md).

