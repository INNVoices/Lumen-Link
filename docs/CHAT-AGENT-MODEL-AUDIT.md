# Chat assistant vs. agent: independent audit for Lumen Link

**Date:** 2026-12-07  
**Repository snapshot audited:** `main` at `66dd4e6f51c060b8dbd43879735cf57785930c85`  
**Scope:** source-level review of Lumen Link plus public product documentation and selected GitHub discussions. No runtime code was changed.  
**Important evidence boundary:** the reported result that only 1 of 14 cards changed game code is an owner-provided observation. The repository does not contain the underlying 14-card execution dataset, so this audit does not independently validate that count or infer a percentage from it.

## Executive conclusion

Claude's thesis identifies a real distinction, but describes it too absolutely.

**The difference is not that one model can act and another can only chat. The difference is the harness that owns the work loop.** A model can reason, request tools and revise its approach in either interface. An agent harness adds persistent task state, tool execution, iteration policy, checkpoints, permission handling, progress events and an explicit stopping rule.

Lumen Link already implements more of an agent loop than a normal turn-by-turn chat integration:

- tool results are automatically sent back into the same ChatGPT conversation;
- the result includes a continuation reminder;
- the model can issue another tool call and repeat the cycle without the user typing between tool calls;
- long-running commands are waited on locally, without making the model poll;
- operations and results survive extension worker/page reloads sufficiently to prevent silent duplicate execution and recover delivery.

The material gap is **task-level control**. Lumen knows that a conversation is busy or idle and that individual tool calls have run. It does not own a durable definition of what a particular Agent Bridge card means by done, nor does it have a reliable explicit signal that distinguishes “I am finished” from “I am stopping early; continue the same task.” When the model emits ordinary final prose, the conversation is marked idle and Lumen does not autonomously ask the model to continue.

Therefore the right direction is not to build Codex or Claude Code again. It is to add a small task harness around the working chat/tool loop: a card contract, a durable checkpoint, and a bounded explicit continuation/completion protocol.

## 1. What the products actually differ on

| Dimension | Agent-oriented products | ChatGPT + Lumen Link | Assessment |
|---|---|---|---|
| Work loop | The harness repeatedly calls the model, executes tools and feeds results back until a stopping condition. | Lumen automatically feeds tool results back into ChatGPT, which can call another tool. It does not control what happens after the model returns final prose. | Difference is real, but not “chat cannot loop.” |
| Definition of done | Usually attached to a task prompt, repository instructions, tests and agent workflow. | Prompt says to work to a verifiable result, but there is no structured per-card acceptance contract enforced by Lumen. | Confirmed gap. |
| Test/fix/retest | First-class expected behavior in coding-agent workflows. | All required primitives exist: edit, run_job, job_wait, output and Git. The model must decide to repeat the cycle. | Mostly orchestration/prompt gap, not missing execution capability. |
| Persistent state | Sessions, worktrees, repository files, instructions and/or agent-managed state. | Conversation binding, operation store, outbox and user message queue persist. Workspace and Git persist. No first-class durable task checkpoint exists. | Claude's claim is partly true, not absolute. |
| Ability to edit | File and shell tools are part of the coding-agent environment, subject to permissions/sandbox. | Lumen exposes prepare/apply changes and configured command aliases. Write and command calls can be approval-gated. | Capable, but permission friction and unclear task contract can discourage edits. |
| Long-running work | Harness manages tool calls, events, continuation and session lifecycle. | Local wait can run for up to six hours for supported jobs; results are pushed back into chat. Lumen cannot continue model reasoning after a final answer or after the chat host stops. | Local execution is strong; model orchestration remains host-bound. |
| Parallel work | Some agent products support multiple sessions, worktrees or delegated agents. | Multiple chats/projects and native requests can coexist; model-emitted Lumen calls are deliberately processed serially. | Do not confuse transport concurrency with task orchestration. |

## 2. Source audit: what Lumen already does

### 2.1 The tool-result loop is already automatic

The current flow is:

1. ChatGPT receives Lumen's injected protocol instructions.
2. The model emits a final `lumen` code block containing one `mcp_call`.
3. The ChatGPT adapter detects the block and derives a stable operation ID.
4. The content script checks the conversation context, server/tool and permission.
5. The operation store atomically claims the operation so a reload or second tab cannot run it twice.
6. The call travels through the extension worker, Native Messaging, the per-project native executor and the local or upstream MCP server.
7. The result is stored in the outbox before it is returned to the page.
8. Lumen delivers the result as a new user-side message, with a delivery receipt and a reminder to continue the original task.
9. ChatGPT receives that message and can reason again, emit another tool call, or finish.

Relevant implementation:
- [agent-protocol.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/content_scripts/agent-protocol.js)
- [core_bridge.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/content_scripts/core_bridge.js)
- [operation-store.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/background/operation-store.js)
- [delivery-outbox.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/background/delivery-outbox.js)

The protocol already says: work to a verifiable result; read before editing; pass hashes; preview changes; apply separately; fix errors rather than merely report them; and continue after actual tool results. This is a useful baseline. It is not a task-state machine.

### 2.2 The model is intentionally told to emit one tool call at a time

The injected prompt explicitly says:
- one JSON object in one `lumen` block;
- the block must be the last part of the assistant message;
- do not emit multiple calls simultaneously;
- stop and wait for Lumen's result.

The content script then serializes detected calls with a promise chain. This is intentional for ordered side effects and result delivery.

**Consequence:** even if a model/runtime supports multiple parallel function calls, this custom protocol deliberately suppresses that pattern. Independent local reads should be combined in `batch_read`; sequential or write operations remain separate. This is a conservative reliability choice, not necessarily a defect.

### 2.3 Long commands already have a local wait loop

This is an important correction to the idea that the model must poll or that a chat turn cannot accommodate long work.

`vendor/web-mcp-bridge/background/job-wait.js` defines:
- `UNTIL_DONE_MS = 6 hours`;
- local wait steps of up to 30 seconds;
- automatic follow-up calls to `job_wait`, `terminal_wait` or `ssh_wait`;
- a `waitMode:"return"` escape hatch for watchers and servers that do not finish.

The model is not repeatedly asked to poll. Lumen waits locally and sends the final result back to ChatGPT. Tests verify a command that needs 40 local wait steps is launched only once.

Relevant files:
- [job-wait.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/background/job-wait.js)
- [long-work.test.mjs](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/tests/long-work.test.mjs)

This is already agent-like execution orchestration. It should not be rewritten.

### 2.4 State is partly durable already, but task state is missing

Durable local state includes:
- operation records and their lifecycle in `chrome.storage.local`;
- result outbox and delivery state;
- per-conversation task state (`running/idle`) and user-authored queued messages;
- project binding in the native component's `conversations.json`;
- repository files, diffs and commits on disk.

What is not represented as a first-class durable record:
- the card's acceptance criteria;
- the agent's current phase (research, implementation, verification, handback);
- what has been changed and verified for this card;
- the next concrete action;
- why the model stopped;
- whether the task is complete, blocked, or awaiting owner-only runtime acceptance.

The native command Job Manager and job-owner map are process-local. A running process is not silently replayed after a native-host restart; operation recovery marks the outcome unknown and asks for verification. That is the safe behavior, but it means long-running execution state is not a durable resumable task session.

Relevant files:
- [conversation-store.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/background/conversation-store.js)
- [operation-store.js](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/vendor/web-mcp-bridge/background/operation-store.js)
- [native-agent.mjs](https://github.com/INNVoices/Lumen-Link/blob/66dd4e6f51c060b8dbd43879735cf57785930c85/scripts/native/native-agent.mjs)

### 2.5 A queue exists, but it is not an autonomous continuation controller

The conversation queue stores user-authored messages sent while a Lumen task is running. It sends the next queued message only after generation, operations, undelivered results and the composer are clear. A failed or uncertain send pauses the queue.

That is useful and robust, but it is not the same as “continue the current card until its acceptance criteria are met.” It does not generate the next instruction from the current task checkpoint.

Also, when an assistant response finishes, `onDone` marks the conversation task idle, drains pending results and pumps the user queue. It does not inspect a card's acceptance criteria or automatically resume an incomplete card.

### 2.6 The harness already protects long work and output size

- `run_job` starts an allowlisted executable with argument arrays, no arbitrary shell command string.
- Process time, output and concurrency are bounded.
- Output keeps the beginning and the tail so build errors near the end are not lost.
- `batch_read` and `project_snapshot` reduce model round trips for independent reads.
- The operation store keeps a compact summary while the full result is in the outbox/chat.
- Project isolation and stable operation IDs prevent a second tab or reload from repeating an accepted side effect.

This is not a missing-capability problem. The biggest gap is deciding what to do next and when the task is truly finished.

## 3. Claude's six claims: confirmation and nuance

| Claude thesis | What the sources/code confirm | Nuance / counterargument | Conclusion for Lumen |
|---|---|---|---|
| 1. Agent loops; chat stops after each turn. | Claude Code explicitly documents gather → act → verify and repeats; OpenAI Agents SDK documents a runner loop that calls the model, executes tools and continues until a real stop; Copilot Autopilot explicitly iterates without user input. | Lumen already auto-sends tool results and can trigger another ChatGPT turn. It stops only when the model emits a final answer, the host is unavailable, or a safety/transport condition stops progress. | Add a task-aware continuation signal, not a second model runtime. |
| 2. Agent completion means a passing test/change; chat completion means an answer. | Agent harnesses provide task execution and review surfaces. Lumen's prompt says “verifiable result,” but there is no structured acceptance gate. | Tests are not always the right completion criterion: research, documentation, static audits and offline-only fixes may be valid deliverables. Some game/GPU/runtime acceptance belongs to the owner. | Every card needs a type and evidence contract. Do not require a code diff for research/verification tasks. |
| 3. Agent repeats test → error → fix → test. | Claude Code and Copilot Autopilot document iterative repair; OpenAI's function-calling/Agents documentation describes continuing after tool results. | Lumen can already run tests and return results, including long waits. The missing part is the model/harness deciding to repair and repeat rather than stop with a report. | Make “red test → fix or explicit blocker → rerun” an explicit workflow rule and checkpoint it. |
| 4. Agent state is on disk; chat state is in transcript. | Claude Code stores session history locally and supports resume; Codex Cloud preserves task workspace/session state; Codex workflows use repository files and optional `AGENTS.md`. | Lumen has durable operation/outbox/queue/project state and the actual working tree. What is missing is a durable per-card work checkpoint. | Add a small task ledger/checkpoint, not a new conversation database. |
| 5. Agent edits cheaply; chat avoids changes. | Coding-agent harnesses expose editing, command execution, permissions and sandbox/checkpoint controls. | Lumen has write tools, hash-checked previews, apply and allowlisted command execution. `apply_changes` and `run_job` are marked as destructive/approval-sensitive; actual friction depends on the active server permission settings. There is no source-level blanket ban on edits. | Inspect permission mode and make the task contract explicit. Keep approval boundaries; do not make all writes unconditional. |
| 6. Agent works for hours; chat has turn/timeout limits. | Codex/Claude agent environments manage sessions, command timeouts, resumption and context compaction. | Lumen already waits locally for supported jobs up to six hours, but it cannot make the ChatGPT model reason in the background after a final response or after the host stops. | Separate long command execution (already solved) from long reasoning continuation (still missing). |

## 4. The real reasons a card can end as “localized, runtime unchanged”

The repository supports these possible causes. It does not prove which cause dominated the owner's 14-card sample.

1. **No machine-readable definition of done.** The model sees task text and a broad instruction to reach a verifiable result. Lumen does not require evidence such as changed paths, test result, or an explicit owner-acceptance handback before a task is called complete.
2. **Final prose is a terminal state.** The model can write a plausible diagnosis and stop. Lumen sees a completed assistant turn, marks the conversation idle, and does not know the card remains incomplete.
3. **One call per assistant message.** This increases model/tool cycles for workflows with many independent operations. It does not explain failure to edit by itself, and the local `batch_read` already reduces read cycles.
4. **Approval friction may interrupt writes.** The MCP permission setting can require approval for write/command calls. If the active server is in ask mode, repeated approvals can encourage conservative behavior. The exact live setting was not available in this repository audit.
5. **Task type and runtime acceptance are conflated.** A card may require a live game, GPU, D3D12 or owner-only validation. The model should still implement and provide offline evidence where possible, then hand back for runtime acceptance. It should not fabricate a pass, but it also should not classify every missing live check as “cannot implement.”
6. **No first-class resume checkpoint.** If the chat ends, context is compacted, or the model stops early, the next run has to reconstruct the card's progress from the transcript and repository.

The one-call-at-a-time protocol, approval model and safe preview/apply flow are intentional guardrails. They should be adjusted only where a measured task workflow demonstrates friction.

## 5. Recommended target design

The smallest useful design is a **Task Session** layered over the current chat loop.

### 5.1 Card contract

When a card is claimed, persist a compact contract:
- task ID and project/workspace identity;
- task kind: implementation, research, documentation, verification, or mixed;
- goal and explicit acceptance criteria;
- allowed scope and constraints (for example offline fixtures only, no game launch/cook);
- required evidence (diff, test command/output, analysis artifact, or owner runtime check);
- handback type: complete, awaiting owner acceptance, or blocked.

The contract must distinguish:
- **complete:** all criteria assigned to the agent are satisfied;
- **awaiting owner acceptance:** implementation/offline evidence is ready, but a live GPU/game check belongs to the owner;
- **blocked:** a real dependency or permission is missing, with a specific reason and next action.

Do not force a runtime code diff for research-only or verification-only cards.

### 5.2 Durable checkpoint

Persist a small checkpoint outside the conversation transcript, keyed by project + task ID:
- current phase;
- plan in short bullets;
- changed paths/commit or diff reference;
- checks run and their exit codes/results;
- unresolved failures;
- next concrete action;
- last progress fingerprint and update time.

Prefer the native app-data store already used for conversation bindings, or a bounded task-state file there. Do not dump full command output or duplicate the whole transcript. Keep full artifacts in the workspace/Git and bounded summaries in the checkpoint.

On a new turn, chat restart or explicit resume, inject the checkpoint into the current conversation and verify the project/task identity before acting. A new task must never inherit another card's checkpoint.

### 5.3 Explicit continuation/completion protocol

Do not blindly re-prompt after every final answer. Add a small machine-readable task-control result, conceptually:
- `task_continue`: task is not complete; include checkpoint and next action;
- `task_complete`: acceptance criteria assigned to the agent are met; include evidence;
- `task_blocked`: progress cannot safely continue; include exact blocker and handback;
- optionally `task_awaiting_owner`: agent work is done, owner-only runtime acceptance remains.

If the assistant finishes with `task_continue`, Lumen may automatically send one bounded continuation prompt using the saved checkpoint. If it reports complete/blocked/awaiting-owner, stop. The control result should be visible in the work log and persisted before sending the next model turn.

This is a continuation controller, not an attempt to run a second LLM or impersonate Codex. The model remains ChatGPT; Lumen decides whether the next turn is permitted and supplies durable state.

### 5.4 Guardrails against runaway loops

- Maximum automatic continuation count per card (start conservatively, e.g. 3–5; configurable).
- Maximum wall-clock time per task session.
- Detect no progress: unchanged checkpoint fingerprint, same failing test/output, or repeated identical tool call without new evidence.
- Stop on permission denial, project mismatch, uncertain write outcome, unknown delivery, or host shutdown.
- User can interrupt at any time.
- Do not automatically retry writes after an unknown outcome.
- If the limit is reached, persist the checkpoint and return a clear handback, not a fake “done.”

### 5.5 Test/fix/retest without a new framework

Keep `run_job` and the existing job wait system. Add a small set of project-specific validation recipes only where they materially simplify repeated tasks:
- one command alias or recipe for a known offline test/fixture suite;
- compact PASS/FAIL, exit code, duration and first/last relevant error lines;
- optional full log artifact path for deeper inspection.

Do not add a generic build orchestrator or auto-run expensive Unreal builds/cooks. For the L2UE5.8 workflow, preserve the owner's offline-fixture/no-game-launch constraints and make live GPU/game checks explicit owner acceptance items.

### 5.6 Better tool batching, but keep the current safety model

Use the separate batching audit for transport/performance improvements. For this task-loop work:
- retain `batch_read` for independent reads;
- consider one bounded read-only upstream batch for Agent Bridge;
- do not parallelize dependent writes or the model's whole conversation;
- keep one result per operation, stable operation IDs and outbox receipts.

## 6. Prioritized implementation plan

| Priority | Change | Why | Risk |
|---|---|---|---|
| P1 | Card contract + explicit completion/handback states | Stops “diagnosed = done” ambiguity and separates owner-only acceptance. | Low–medium |
| P1 | Durable per-card checkpoint | Prevents transcript reconstruction after stop/restart and makes next action explicit. | Medium |
| P1 | Bounded `task_continue / complete / blocked` protocol | Addresses the main gap: the model can stop early without Lumen knowing. | Medium |
| P2 | Compact validation recipes for common offline checks | Makes test/fix/retest cheap and gives the model readable evidence. | Low |
| P2 | Progress metrics per card | Measures whether the changes improve actual implementation rate and reduce wasted turns. | Low |
| P3 | Parallel model calls / broader concurrency | Only after measuring; current serial protocol protects side effects and ordering. | Medium–high |

### What not to do

- Do not build a second LLM runtime or call an external model API just to keep the loop alive.
- Do not rewrite MCP, Native Messaging, the operation store, outbox or Job Manager.
- Do not automatically continue after every natural-language final answer without a task-control signal.
- Do not mark a card done because a command ran; require evidence and the card's acceptance criteria.
- Do not force code changes on research or documentation tasks.
- Do not make all writes, Git network operations or shell-like commands silently permissive.
- Do not run game launches/cooks or GPU acceptance automatically when the task's constraints prohibit them.
- Do not use more parallelism as a substitute for a missing completion contract.

## 7. Acceptance plan for the first implementation

Use synthetic/offline fixtures and the existing browser harness first.

1. **Tool loop:** model emits a tool call → result is delivered → model emits another tool call → task continues without user input.
2. **Early final:** model returns `task_continue` with an incomplete checkpoint → Lumen sends exactly one continuation prompt.
3. **Complete:** model returns `task_complete` with required evidence → no continuation is sent.
4. **Blocked:** model returns `task_blocked` → checkpoint persists, no automatic retry, clear handback.
5. **Owner acceptance:** offline implementation complete but GPU/game check outstanding → task becomes awaiting-owner, not failed and not falsely complete.
6. **No progress:** repeated checkpoint fingerprint or repeated failing test → automatic continuation stops at the configured cap.
7. **Restart:** browser extension/native host restart during a task → no duplicate write or command; operation outcome is reconciled; checkpoint resumes only after checking the actual workspace.
8. **Isolation:** two chats/projects with different task IDs never share checkpoints or continuation messages.
9. **User interruption:** explicit stop cancels future continuation; already accepted operations retain their actual outcome.
10. **Regression:** existing queue/outbox, delivery receipt, job-wait, project isolation and full synthetic ChatGPT task-cycle tests remain green.

Measure on a small representative set of real cards after synthetic acceptance:
- model turns per card;
- tool calls per card;
- number of write/apply operations;
- tests/build checks and reruns;
- changed paths/commits;
- final state (complete / awaiting owner / blocked / incomplete);
- reason for stopping;
- repeated reads or repeated failures.

The owner's 14-card observation should become a baseline dataset only after the actual cards and outcomes are recorded. Do not infer success from a larger number of tool calls; the target is more cards reaching their defined acceptance state with evidence.

## 8. External research and references

### OpenAI

- [Agents API overview](https://developers.openai.com/api/docs/guides/agents): distinguishes a managed Codex harness, an Agents SDK where the application owns the loop, and direct Responses API control.
- [Running agents](https://developers.openai.com/api/docs/guides/agents/running-agents): documents the application-level loop—call model, execute tool calls, continue, and stop at a real stopping point.
- [Function calling](https://developers.openai.com/api/docs/guides/function-calling): explicitly supports zero, one or multiple tool calls; the application executes them and sends outputs back to the model. Parallel function calling is supported on eligible models.
- [Codex Cloud](https://help.openai.com/en/articles/20001545-using-codex-cloud): tasks run in isolated workspaces; users can continue the same task and review its changes/test results. Cloud task state and the local ChatGPT browser transcript are different runtime concepts.
- [Codex long-horizon tasks](https://developers.openai.com/blog/run-long-horizon-tasks-with-codex): describes plan → edit → run tests → observe → repair → update state → repeat, with durable repository/worktree state and a harness.
- [Custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt): confirms that ChatGPT can use tools exposed by custom MCP servers. MCP connectivity itself does not define a long-running task controller.

### Anthropic

- [How Claude Code works](https://code.claude.com/docs/en/how-claude-code-works): documents the gather/action/verify loop, tool use, session history on disk, resume/fork, project instructions, context compaction and checkpoints.
- [Steering Claude Code](https://claude.com/resources/articles/steering-claude-code-skills-hooks-rules-subagents-and-more): distinguishes persistent instructions, rules, skills, hooks and subagents, including when each enters context.
- [Claude Code best practices](https://www.anthropic.com/research/claude-code-best-practices): describes permissions/allowlists and repository instructions such as `CLAUDE.md`.
- [Claude Code cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web): documents resumable cloud sessions and time/rate limits. This is a managed agent environment, not simply a chat tab with MCP.
- [Claude Code issue #14472](https://github.com/anthropics/claude-code/issues/14472): user-reported resume failure when an oversized session cannot be loaded to compact. This is anecdotal issue evidence, not proof that all sessions behave this way.

### GitHub

- [Copilot Autopilot](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/autopilot): explicitly supports multiple steps of writing, testing and iteration without asking the user after each step; still subject to permissions and task clarity.
- [Copilot research, plan and iterate](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/research-plan-iterate): describes repository research, planning, iterative code changes and PR creation.
- [Copilot agent sessions](https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions): documents interactive, plan and autopilot modes, and local/cloud environments.
- [GitHub Actions concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency): useful for offloading deterministic checks, but CI is not a replacement for the model's task-level reasoning loop.
- [OpenAI Codex issue #43864](https://github.com/openai/codex/issues/43864): an open user report describing premature finalization in a Codex task. This is a reminder that agent harnesses reduce but do not eliminate premature stopping.

### Model Context Protocol

- [MCP tools specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/tools.mdx): tools are model-controlled capabilities; the spec recommends clear tool visibility and human ability to deny actions. It does not prescribe a long-running agent loop.
- [MCP client best practices](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/docs/2026-07-28/develop/clients/client-best-practices.mdx): recommends progressive tool discovery, host-side caching of tool definitions and refreshing on `list_changed`.
- [SEP-2549: TTL for list results](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/seps/2549-TTL-for-list-results.mdx): finalized proposal for cache hints on list/read results.
- [TypeScript MCP client 2.4.0 changelog](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/client/CHANGELOG.md): the SDK supports response caching when positive `ttlMs` hints are available; absent hints default to zero. Lumen Link pins 2.4.0, so repeated `listTools()` calls need to be evaluated against the actual upstream protocol/cache hints rather than assumed to always hit the wire.
- [TypeScript SDK issue #2612](https://github.com/modelcontextprotocol/typescript-sdk/issues/2612): illustrates that tool metadata refresh can interact with in-flight call validation. Cache invalidation should be deliberate, not simply “cache forever.”

### Repository and PR review

- Lumen Link source was reviewed at the commit stated above, including the protocol, adapter, content script, operation store, outbox, conversation queue, native host, MCP server, upstream registry, job wait and relevant end-to-end/long-work tests.
- The repository's GitHub pull-request listing returned no PRs at the time of this audit. Therefore no Lumen-specific PR discussion was available to validate the product direction.
- The source tree and tests provide implementation evidence; public product docs provide product behavior; public issue reports are treated only as anecdotal examples.

## Final recommendation

**Do not turn Lumen Link into a clone of Claude Code or Codex. Make the current ChatGPT tool loop task-aware.**

The first useful release should do only three things:
1. define what “done” means for each claimed card;
2. save a compact checkpoint outside the chat transcript;
3. let the model explicitly request bounded continuation or declare complete/blocked/awaiting-owner.

Everything else—MCP transport, process waiting, outbox, project isolation and the current tool set—should remain in place unless measurements reveal a specific bottleneck.

That is the shortest path to materially more agent-like work without destabilizing a system that is already functioning.
