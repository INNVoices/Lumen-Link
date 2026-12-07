# L2UE5.8 and remote IDA bridge

This integration is intentionally separate from L2World game control.

## What the L2UE5.8 repository currently provides

The inspected `4ipolino23/L2UE5.8` main snapshot documents two different services:

1. **Agent Bridge** — task/work-queue coordination for agents. It is not a game-control API and GPT-Agent must not register tools there.
2. **Remote IDA MCP** — `ida_bridge_v2`, exposed through an SSH tunnel as Streamable HTTP at `http://127.0.0.1:28755/mcp`.

The existing DevPanel pipe is read-only telemetry. `FL2ClientKeyScenario` is a diagnostic input harness, not a production remote-control endpoint. GPT-Agent does not connect to either as a substitute for an actual client bridge.

## GPT-Agent upstream configuration

GPT-Agent can connect to the remote IDA MCP as an upstream Streamable HTTP server. The token is stored in the OS credential store, never in JSON or Git.

1. Follow the current L2UE5.8 [IDA-README](https://github.com/4ipolino23/L2UE5.8/blob/main/IDA-README.md) to establish the SSH tunnel and obtain an authorized token.
2. Store the token locally:

   ```powershell
   node dist/cli.js secret set l2ue5-ida-token
   ```

3. Copy `gpt-agent.config.ida.example.json` to `gpt-agent.ida.config.json`. Keep `readOnlyTools` and `writeTools` empty until the upstream tool catalog has been inspected. Add exact read-only tool names only after verifying their behavior.
4. Ensure the local Secure MCP Tunnel Runtime Key is stored in Windows Credential Manager. The helper below prompts for it once with hidden input when it is not already stored; it does not place the key in an environment variable or config file.
5. Start the remote-only profile and tunnel:

   ```powershell
   .\scripts\run-chatgpt-tunnel.ps1 -TunnelId "<ida-tunnel-id>" -AgentProfile l2ue5-ida-readonly -ConfigPath gpt-agent.ida.config.json
   ```

6. Call `upstream_list_tools` to inspect schemas and annotations. Unknown tools remain blocked.

## Important credential boundary

The current L2UE5.8 IDA onboarding instructions describe a token with `role: write`. GPT-Agent's `l2ue5-ida-readonly` profile refuses write tool allowlists and exposes only read-only upstream calls, but that local filter does **not** downgrade the token's server-side privileges.

Do not treat this as a true read-only credential. Before connecting a write-capable IDA token to any shared or unattended tunnel, obtain a dedicated per-agent credential or server-side read-only scope from the bridge owner. If that is unavailable, keep this upstream disconnected or use it only after an explicit owner-approved risk decision.

No IDA writes, database edits, remote configuration changes, or L2UE5.8 source changes are performed by GPT-Agent in this milestone.

## Explicit non-goals

- No local Agent Bridge or fallback queue.
- No access to the task-coordination MCP as a game-control surface.
- No DevPanel pipe control.
- No arbitrary L2World process selection.
- No remote keyboard/mouse injection or client control.
- No automatic IDA write operations.
