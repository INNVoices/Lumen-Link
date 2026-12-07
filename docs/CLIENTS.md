# Lumen integration contract

GPT-Agent is designed so Lumen can consume its local tool surface without embedding another model or chat runtime.

## Current integration shape

- GPT-Agent exposes a standard MCP stdio server.
- Lumen can launch that server as a local MCP process through its existing MCP provider/runtime infrastructure.
- GPT-Agent owns only the workspace tools, patch/change-set lifecycle, bounded command jobs and configured upstream MCP connections.
- Lumen remains the source of truth for provider/account ownership, conversation sessions, token budgets, permissions, event sequencing, transcript rendering and UI.

No Lumen files are changed by this repository.

## Recommended Lumen adapter

1. Register GPT-Agent as a named local MCP server for a specific workspace.
2. Pass an explicit workspace config path and profile at process launch; do not accept workspace roots from tool arguments.
3. Pin the process to one Lumen project/workspace and one permission profile.
4. Forward tool activity and structured results through Lumen's existing normalized MCP/tool event path.
5. Use Lumen's own approval UI for write tools; start with `lumen-readonly`.
6. Enable `lumen-write` only after Lumen maps its own approval and budget gates to these local write actions.
7. Reuse Lumen's account/session/budget ownership; do not create a second identity system inside GPT-Agent.

Example stdio launch (illustrative; use absolute paths for the actual machine):

```json
{
  "command": "node",
  "args": [
    "C:/Tools/GPT-Agent/dist/cli.js",
    "--profile",
    "lumen-readonly",
    "--config",
    "C:/Tools/GPT-Agent/gpt-agent.config.json"
  ]
}
```

## Existing Lumen seams inspected

Lumen main already contains provider-specific MCP configuration and a shared MCP service. GPT-Agent's stdio MCP surface is intentionally independent of Lumen internals. The integration should use the existing MCP boundary, not create another chat or fork Lumen's provider runtime.

## Acceptance

- Lumen can start and stop GPT-Agent without orphaned child processes.
- Each chat/project is pinned to an explicit workspace and profile.
- MCP tool calls appear in the normal Lumen transcript with correct session ownership.
- Write tools are not available until Lumen approval/budget gates are connected.
- A malicious tool argument cannot select a different workspace root.
- A cancelled chat stops its owned command jobs.
