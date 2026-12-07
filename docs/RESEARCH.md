# Research and donor selection

Research snapshot: 2026-11-23.

## Decision

Use **OpenChatX** as the strongest architecture reference for an ordinary-ChatGPT local MCP agent, and use selected ideas from **ChatGPT Local Coder** for the patch format. Do not fork either project wholesale.

The target is narrower than a full desktop agent product: ChatGPT remains the UI/model, GPT-Agent provides a small local execution plane, Lumen can later launch it through stdio MCP, and the L2UE5.8 remote IDA bridge is an optional upstream.

## Candidate comparison

| Project | License / platform | Relevant strengths | Decision |
|---|---|---|---|
| [OpenChatX](https://github.com/WealthyV/openchatx-mcp) | MIT; Windows/macOS; active TypeScript MCP app | Ordinary ChatGPT + official Secure MCP Tunnel, project-scoped tools, file editing, shell/jobs, Git, Skills, external MCP, local dashboard, approval controls | Best architecture donor. Do not import its separate model/provider/subagent stack or SIWC auth path. |
| [ChatGPT Local Coder](https://github.com/archiveproject/chatgpt-local-coder) | MIT; Node/TypeScript; PowerShell scripts | ChatGPT custom MCP, file tools, persistent shell, Git snapshots, patch parser, tool profiles | Useful narrow donor. Its full-disk/command permissions are too broad for direct reuse; the patch parser is adapted and wrapped by GPT-Agent's workspace/hash guards. |
| [AgentPorter](https://github.com/lennon-li/AgentPorter) | No license found; Linux-oriented | Workspace registry, action-risk model, approval queue, isolated command execution, delegation | Architecture reference only. No source copied. No license and platform mismatch. |
| [Local Coding Agent](https://github.com/LongNgn204/local-coding-agent) | AGPL; Windows/C# | Local desktop control and coding-agent workflow | Not reused. AGPL is not suitable for copying into this project without accepting its obligations. |
| [PickleShell](https://github.com/pickleshell/pickleshell) | MIT | Multi-service local orchestrator and process/tool integration | Secondary reference; more service/provider orchestration than required for the first milestone. |
| [CodexBridge](https://github.com/naplesblue/codexbridge) | MIT | ChatGPT Developer Mode bridge, MCP and local tool forwarding | Historical reference. The official Secure MCP Tunnel is the preferred current transport. |
| [OpenAI Secure MCP Tunnel](https://github.com/openai/tunnel-client) | Official OpenAI project | Local stdio MCP to a managed HTTPS tunnel, Windows x64 release | Use as transport, not as model runtime. |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Apache-2.0 | Official TypeScript MCP server/client implementations | Use as protocol implementation. |

## What we learned from the strongest donor

OpenChatX demonstrates the correct product split:

- ChatGPT is still the model and conversation.
- A local MCP process owns filesystem/Git/process capabilities.
- A secure tunnel connects the local process to a ChatGPT custom app.
- Projects and tool permissions are explicit.
- A local dashboard can later provide independent runtime approvals and diagnostics.

OpenChatX also contains a separate provider/subagent system and ChatGPT account-auth code. Those are out of scope. GPT-Agent does not copy its SIWC path or create a second model runtime.

ChatGPT Local Coder has a useful Codex-style patch parser. GPT-Agent adapts that parser but adds strict workspace-root resolution, sensitive-path rejection, mandatory read hashes, preview-before-apply and deletion refusal. The original full-disk and unrestricted command behavior is not adopted.

## Lumen compatibility

Lumen already has a provider MCP configuration/service boundary. GPT-Agent's stdio MCP surface is intentionally independent of Lumen internals. Lumen can later launch it with a fixed config/profile and route events through its own canonical chat runtime.

No Lumen source files are modified here.

## L2UE5.8 compatibility

The L2UE5.8 repository documents `ida_bridge_v2` as a separate Streamable HTTP MCP endpoint behind SSH. Its Agent Bridge is task coordination, not a game-control API. GPT-Agent's upstream registry can connect to the IDA MCP but defaults to exact read-only allowlists and does not connect to the task queue or DevPanel control paths.

## Licensing notes

- ChatGPT Local Coder's MIT-licensed patch parser is the only upstream source portion adapted into GPT-Agent. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
- OpenChatX is MIT but is used as a design reference only; no OpenChatX source files are vendored.
- AgentPorter had no license file in the inspected snapshot; no source is copied.
- Local Coding Agent is AGPL; no source is copied.
- OpenAI's Sign in with ChatGPT DevKit has a Noncommercial License and is not used.
