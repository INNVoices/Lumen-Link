/**
 * Await a command locally; never launch it again and never involve the model in polling.
 *
 * run_job/job_wait and terminal_run/terminal_wait (ssh_* too) wait here until the command finishes, by default
 * up to UNTIL_DONE_MS. The model's turn already ended with the call, so ChatGPT is idle meanwhile; the final result
 * is delivered as the next message and wakes the model ("push"). `waitMode:"return"` keeps the old behaviour for
 * commands that never end by themselves (watchers, servers): the state is returned after the tool's own waitMs.
 */
export const UNTIL_DONE_MS = 6 * 3600_000;
const SHORT_BUDGET_MS = 45_000;
const STEP_MS = 30_000;
export const WAIT_TOOLS = new Set(['run_job', 'job_wait', 'terminal_run', 'terminal_wait', 'ssh_run', 'ssh_wait']);
const FOLLOW_UP = {run_job: 'job_wait', job_wait: 'job_wait', terminal_run: 'terminal_wait', terminal_wait: 'terminal_wait', ssh_run: 'ssh_wait', ssh_wait: 'ssh_wait'};

/** Lumen-level argument: removed before the call reaches the local tool. */
export function splitWaitMode(name, args) {
  if (!WAIT_TOOLS.has(name) || !args || typeof args !== 'object') return {args: args ?? {}, mode: 'until_done'};
  const {waitMode, ...rest} = args;
  return {args: rest, mode: waitMode === 'return' ? 'return' : 'until_done'};
}

/** The model sees the option in the tool schema and description. */
export function describeWaitMode(tool) {
  if (!WAIT_TOOLS.has(tool?.name)) return tool;
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : {type: 'object', properties: {}};
  return {
    ...tool,
    description: `${tool.description ?? ''} Lumen Link ждёт завершения команды локально и сам присылает итог следующим сообщением; повторно опрашивать не нужно. Для команд, которые не завершаются сами (watch, серверы), передайте waitMode:"return".`.trim(),
    inputSchema: {...schema, properties: {...(schema.properties ?? {}), waitMode: {type: 'string', enum: ['until_done', 'return'], description: 'until_done (по умолчанию) — дождаться завершения; return — вернуть состояние после waitMs.'}}},
  };
}

function parse(result) {
  try { return JSON.parse(result?.content?.find(c => c.type === 'text')?.text ?? ''); } catch { return null; }
}
/** Still running → the follow-up call that waits for it; finished or unknown → null. */
function nextWait(name, value, stepMs) {
  if (!value || typeof value !== 'object') return null;
  if (name === 'run_job' || name === 'job_wait') {
    if (value.available !== false || !value.jobId || !['queued', 'running'].includes(value.state)) return null;
    return {name: 'job_wait', args: {jobId: value.jobId, waitMs: stepMs}, progress: {jobId: value.jobId, state: value.state}};
  }
  if (value.command?.state !== 'running' || !value.sessionId) return null;
  return {name: FOLLOW_UP[name], args: {sessionId: value.sessionId, waitMs: stepMs}, progress: {jobId: null, sessionId: value.sessionId, state: 'running'}};
}

export async function callWithLocalWait(conn, name, rawArgs, options = {}) {
  const {args, mode} = splitWaitMode(name, rawArgs);
  const budget = options.budgetMs ?? (mode === 'until_done' ? UNTIL_DONE_MS : SHORT_BUDGET_MS);
  const end = Date.now() + budget;
  // The same conversation/project context travels with the original call and every local wait.
  const context = options.context ?? {};
  let result = await conn.callTool(name, args, context);
  // From here the command has started: any later failure (including a refused local wait) is an unknown outcome.
  try {
    if (!WAIT_TOOLS.has(name) || mode === 'return') return result;
    if ((name === 'run_job' || name === 'job_wait') && !(conn.hasTool ? conn.hasTool(context.workspaceRoot ?? null, 'job_wait') : conn.tools?.some(t => t.name === 'job_wait'))) return result;
    while (!result?.isError) {
      const remaining = end - Date.now();
      const step = nextWait(name, parse(result), Math.min(STEP_MS, Math.max(0, remaining)));
      if (!step || remaining < 100) return result;
      options.onProgress?.(step.progress);
      await options.keepAlive?.();
      result = await conn.callTool(step.name, step.args, context);
      name = step.name;
    }
    return result;
  } catch (error) { error.afterStart = true; throw error; }
}
