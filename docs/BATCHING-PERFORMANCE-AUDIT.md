# Batching and throughput audit

**Scope:** source-level review of the current `main` implementation. This is an architectural review, not a runtime benchmark. No performance gains are claimed without measurements.

## Executive summary

The core already has useful batching and concurrency primitives. It does not need a rewrite. The highest-value opportunities are to remove avoidable remote round trips and process startup overhead while preserving the existing safety and delivery model.

## Current behavior (verified in source)

### Model-facing read batching

- `batch_read` is an application-level MCP tool, not JSON-RPC batching.
- It accepts 1–12 operations from an explicit read-only allowlist: file read/list/search and local Git status/diff/branches/log.
- It runs up to four handlers concurrently, preserves input order, and returns a per-`callId` outcome.
- The batch has a bounded deadline (maximum 20 seconds) and a bounded serialized result (4,000–11,000 characters).
- Oversized results are marked truncated and instruct the model to read separately.
- `project_snapshot` reuses this mechanism to gather Git status, branches, recent log and a bounded file list in one model-facing call. The snapshot is explicitly non-atomic.

### Model/tool-call orchestration

- The ChatGPT adapter observes streamed DOM changes and identifies dedicated Lumen protocol blocks.
- The content script serializes detected calls through a promise queue. This is intentional: it preserves ordered result delivery and avoids overlapping model turns/tool side effects.
- The operation store uses stable operation IDs and guards against duplicate execution across reloads, remounts and multiple tabs.
- Results are persisted in an outbox and delivered when the originating conversation is ready. This is a reliability feature; it should not be weakened for throughput.
- The model receives tool results and decides what to do next. Batching reduces the number of tool cycles only when the model chooses to group independent reads.

### Native/MCP transport

- The browser Native Messaging client multiplexes requests using request IDs and a pending map.
- The native host maintains a reusable MCP executor per project. Concurrent first calls for the same project share one startup promise.
- Requests to an executor are forwarded with distinct inner IDs; replies are mapped back to their original outer IDs.
- The native host permits independent tool calls and session I/O to proceed concurrently; selected control operations remain ordered.
- A per-project executor owns its MCP upstream connections and job manager.

### Command execution

- `run_job` starts a bounded process job and waits locally for a configurable short interval (default 3 seconds).
- If it is still running, the model receives a job ID and can use `job_wait` (up to 30 seconds per wait) without restarting the process.
- The Job Manager has a configurable concurrency limit (default 1 in the general configuration; the native host exposes an owner-configurable limit) and a bounded queue.
- Process output is bounded and retains an initial portion plus a rolling tail. This is appropriate for long build/test commands.

## Concrete improvement candidates

### 1. Cache upstream tool metadata per live connection

**Observed:** `McpUpstreamRegistry.callTool()` calls `client.listTools()` for every safety-checked upstream tool invocation, then finds the target and checks its annotations/allowlist before dispatching `client.callTool()`. The registry itself does not retain a tool map.

**SDK nuance:** the locked dependency is `@modelcontextprotocol/client@2.4.0`. That SDK can cache list results when the negotiated MCP era/server response provides a positive `ttlMs`; the default TTL for responses without a hint is zero. Therefore the source definitely repeats the `listTools()` API call, but an actual wire round trip depends on the upstream protocol version and cache hints. Measure the Agent Bridge path before claiming every invocation pays an extra network RTT.

**Why it matters:** where the SDK cache is stale or disabled, especially for legacy-era servers without cache hints, this adds an avoidable request/response before the actual tool call. It also repeats local lookup/classification work.

**Recommendation:** first confirm whether the connected server's `tools/list` responses carry a positive `ttlMs` and whether the SDK cache is being hit. If not, add a connection-scoped metadata cache or configure the SDK response cache with a conservative TTL. Refresh on reconnect and MCP `notifications/tools/list_changed` (or a bounded explicit refresh if notifications are unavailable). Continue checking that the requested tool exists and is classified as read/write before every call, using the cached current metadata.

**Caution:** do not cache authorization decisions independently of the current configured allowlists. Do not remove the safety check. Measure actual round-trip savings for the Agent Bridge stdio/SSH path.

### 2. Add a bounded read-only upstream batch

**Observed:** local workspace reads have `batch_read`, but remote upstreams are exposed as individual `upstream_call_read` calls.

**Recommendation:** consider `upstream_batch_read(server, calls[])` for one configured upstream. Validate every requested tool against the current metadata and read-only classification; execute with modest bounded concurrency; preserve order and per-call errors; cap calls, deadline and aggregate result size.

**Caution:** do not include writes, shell/commands, arbitrary URLs or cross-server calls. Do not serialize writes into a pseudo-batch. Start with one upstream per batch. This reduces model/tool round trips, not necessarily transport round trips if the remote server processes calls independently.

### 3. Run Git diff for multiple safe paths in one process

**Observed:** `WorkspaceService.gitDiff()` obtains the changed path list and filters sensitive/unsafe paths, then launches a separate `git diff` process for each accepted path in sequence.

**Recommendation:** after the existing path validation, pass several safe paths to one Git invocation (or a small number of bounded chunks for command-line limits/output budgets). Preserve disabled external diff/textconv, no-color settings, pathspec safety, output budget and truncation behavior.

**Expected effect:** fewer process startups when many files are changed. This does not change Git's underlying diff work.

### 4. Bounded parallel reads during workspace search

**Observed:** `WorkspaceService.search()` enumerates files, then reads and scans eligible files sequentially. File-count, per-file size, aggregate byte and result-count limits already exist.

**Recommendation:** consider a small worker pool (e.g. 4 concurrent file reads initially), keeping deterministic result order and the same byte/result limits. Avoid loading the entire corpus into memory. Stop scheduling new work once the aggregate byte/result budget is exhausted.

**Caution:** measure on SSD and large repositories. Do not introduce unbounded parallel filesystem I/O.

## What should remain unchanged

- Stable operation IDs, duplicate prevention, outbox persistence and delivery receipts.
- Project/conversation isolation and native executor ownership.
- Ordered handling of model-emitted tool calls. Parallelize independent operations inside a read batch, not the entire model conversation.
- Existing command queue and conservative process concurrency defaults, especially for UE builds/cooks.
- Hash-checked writes, preview/apply separation and explicit permission gates.

## Measurement plan

Before and after each change, capture:
- wall-clock duration and request count for one upstream tool call (especially Agent Bridge over stdio/SSH);
- time and process count for `git_diff` with 1, 10 and 50 changed files;
- search duration, files/bytes scanned and peak concurrent reads on a representative large workspace;
- model-facing tool-call count for a fixed read-only task with and without `upstream_batch_read`;
- correctness: output order, per-call errors, truncation, read-only enforcement, duplicate prevention and project isolation.

Use fixed fixtures and representative local/SSH test doubles first. Do not claim end-to-end latency improvement from a unit test alone.

## Suggested order

1. Cache upstream tool metadata (small, directly targets avoidable remote latency).
2. Batch safe Git diff paths (small implementation, predictable benefit on many changed files).
3. Add bounded read-only upstream batching (larger model-cycle benefit; requires careful safety and acceptance coverage).
4. Parallelize workspace search only if measurements show it is material.

No runtime code was changed as part of this audit.
