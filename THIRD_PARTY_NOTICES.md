# Third-party notices

## Adapted patch parser

A small portion of the patch parsing/text-application logic in `src/workspace/patch-parser.ts` is adapted from:

- Project: [ChatGPT Local Coder](https://github.com/archiveproject/chatgpt-local-coder)
- Upstream file: `src/lib/patch.ts`
- Upstream license: MIT ([LICENSE](https://github.com/archiveproject/chatgpt-local-coder/blob/main/LICENSE))
- Upstream snapshot inspected: 2026-11-23

GPT-Agent's adaptation is limited to in-memory patch parsing and text transformation. The upstream file I/O, unrestricted path resolution and direct multi-file write routine are not included. GPT-Agent routes all proposed content through its own workspace guard, SHA-256 checks, preview and apply lifecycle.

The upstream MIT copyright notice and license remain applicable to the adapted portion; consult the linked upstream LICENSE for the exact notice distributed by the project.

## Protocol and runtime dependencies

The following packages are installed from their official package registries and retain their own licenses:

- `@modelcontextprotocol/client` and `@modelcontextprotocol/server`: Model Context Protocol TypeScript SDK, Apache-2.0.
- `cross-spawn`: MIT.
- `diff`: BSD-3-Clause.
- `zod`: MIT.
- `@napi-rs/keyring`: MIT.
- TypeScript, tsx, Node.js type definitions and transitive dependencies retain their respective upstream licenses.

## OpenAI Secure MCP Tunnel

The official `tunnel-client` binary is downloaded separately from [OpenAI's release page](https://github.com/openai/tunnel-client/releases). It is not vendored or committed in this repository. Review the license and checksum manifest attached to the exact release before installation.

## Research-only projects

These projects informed architecture comparison but their source code is not vendored:

- [OpenChatX](https://github.com/WealthyV/openchatx-mcp) — MIT.
- [AgentPorter](https://github.com/lennon-li/AgentPorter) — no license file found in the inspected snapshot; no code copied.
- [Local Coding Agent](https://github.com/LongNgn204/local-coding-agent) — AGPL; no code copied.
- [PickleShell](https://github.com/pickleshell/pickleshell) — MIT; no code copied.
- [CodexBridge](https://github.com/naplesblue/codexbridge) — MIT; no code copied.

## Web MCP Bridge

Vendored under `vendor/web-mcp-bridge` from https://github.com/AstraxOf/web-mcp-bridge,
version 1.8.0, commit 416ad4e50c0c689601291fd0a27438832bfe22f8.
Distributed under the upstream MIT OR Apache-2.0 choice with LICENSE, LICENSE-MIT
and NOTICE retained. GPT-Agent modifications are listed in vendor/UPSTREAM.md.
The upstream installer and OS login auto-start mechanism are not included.
Python websockets 17.1 retains its own BSD license and is installed separately.
