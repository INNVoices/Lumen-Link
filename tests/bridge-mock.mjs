// Synthetic Agent Bridge MCP over stdio (newline-delimited JSON-RPC), same tool names and input schemas as the
// real bridge 0.6.0 queue tools. No annotations, like an unannotated server. Every call is appended to LOG.
import {appendFileSync, existsSync, readFileSync, unlinkSync} from 'node:fs';
import {createInterface} from 'node:readline';
// Arguments, not environment: the upstream process gets Lumen Link's minimal environment.
const LOG = process.argv[2], LEASE_SEC = Number(process.argv[3] || 360);
const CONTROL = process.argv[4]; // Optional, one-shot fault selected by the test.
const log = (entry) => { if (LOG) appendFileSync(LOG, JSON.stringify({at: Date.now(), pid: process.pid, ...entry}) + '\n'); };
const obj = (properties, required = []) => ({type: 'object', additionalProperties: false, properties, required});
const s = {type: 'string'}, i = {type: 'integer'}, b = {type: 'boolean'};
const tools = [
  {name: 'bridge_status', description: 'Check bridge health and shared-state counters.', inputSchema: obj({})},
  {name: 'next_tasks', description: 'Read ranked available L2UE tasks.', inputSchema: obj({kind: s, limit: i, offset: i, live: b, priority: s, repo: s, expected_sha: s})},
  {name: 'task_detail', description: 'Read one full task.', inputSchema: obj({task_id: s}, ['task_id'])},
  {name: 'list_tasks', description: 'List tasks.', inputSchema: obj({mine: b, status: s, limit: i, offset: i})},
  {name: 'register_agent', description: 'Register this MCP session before using coordination tools.', inputSchema: obj({agent_id: s, display_name: s, client: s, repo: s, branch: s, workspace: s, task: s}, ['agent_id', 'display_name', 'client'])},
  {name: 'claim_task', description: 'Acquire a free task and return its generation.', inputSchema: obj({task_id: s, title: s, scope: s, details: s, ttl_minutes: i}, ['task_id', 'title'])},
  {name: 'renew_task', description: 'Explicitly renew a live lease using the generation returned by claim_task.', inputSchema: obj({task_id: s, generation: s, ttl_minutes: i}, ['task_id', 'generation'])},
  {name: 'update_task', description: 'Update or release a live lease using the generation returned by claim_task.', inputSchema: obj({task_id: s, status: s, generation: s, summary: s, commit: s, paths: {type: 'array', items: s}}, ['task_id', 'status', 'generation'])},
  {name: 'send_message', description: 'Send a durable message.', inputSchema: obj({to: s, body: s}, ['to', 'body'])},
  {name: 'force_takeover', description: 'Take over a lease.', inputSchema: obj({task_id: s}, ['task_id'])},
];
let registered = null; const leases = new Map(); let gen = 0;
const now = () => Math.floor(Date.now() / 1000);
function call(name, args) {
  if (name === 'bridge_status') return {ok: true, version: '0.6.0-mock', server_time: now(), agents: 1, active_tasks: leases.size, path_claims: 0};
  if (name === 'register_agent') { registered = args.agent_id; return {ok: true, agent_id: args.agent_id, registered: true}; }
  if (!registered) throw Error('Call register_agent before using coordination tools');
  if (name === 'next_tasks') return {ok: true, tasks: [{task_id: 'MOCK-1', title: 'Synthetic task', priority: 'P1', kind: 'implementation'}]};
  if (name === 'task_detail') return {ok: true, task: {task_id: args.task_id, title: 'Synthetic task', status: leases.has(args.task_id) ? 'active' : 'todo'}};
  if (name === 'list_tasks') return {ok: true, tasks: [...leases.keys()].map((task_id) => ({task_id, status: 'active'}))};
  if (name === 'claim_task') {
    if (leases.has(args.task_id)) return {ok: false, claimed: false, error: 'active lease conflict'};
    const lease = {generation: `g-${++gen}`, lease_until: now() + LEASE_SEC}; leases.set(args.task_id, lease);
    return {ok: true, claimed: true, task_id: args.task_id, generation: lease.generation, lease_until: lease.lease_until};
  }
  if (name === 'renew_task') {
    const lease = leases.get(args.task_id);
    if (!lease || lease.generation !== args.generation) return {ok: false, renewed: false, error: 'stale generation'};
    lease.lease_until = now() + (args.ttl_minutes ? args.ttl_minutes * 60 : LEASE_SEC);
    return {ok: true, renewed: true, task_id: args.task_id, generation: lease.generation, lease_until: lease.lease_until};
  }
  if (name === 'update_task') {
    const lease = leases.get(args.task_id);
    if (!lease || lease.generation !== args.generation) return {ok: false, error: 'stale generation'};
    if (['done', 'cancelled', 'blocked', 'review'].includes(args.status)) leases.delete(args.task_id);
    return {ok: true, task_id: args.task_id, status: args.status};
  }
  return {ok: true, note: `${name} accepted`};
}
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({input: process.stdin}).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') return send({jsonrpc: '2.0', id: m.id, result: {protocolVersion: m.params?.protocolVersion ?? '2025-03-26', capabilities: {tools: {}}, serverInfo: {name: 'agent-bridge-mock', version: '0.6.0'}}});
  if (m.method === 'tools/list') return send({jsonrpc: '2.0', id: m.id, result: {tools}});
  if (m.method === 'tools/call') {
    const {name, arguments: args = {}} = m.params ?? {};
    log({name, args});
    if (CONTROL && existsSync(CONTROL)) {
      const fault = JSON.parse(readFileSync(CONTROL, 'utf8'));
      if (fault.tool === name) {
        unlinkSync(CONTROL);
        if (fault.action === 'forget') registered = null;
        if (fault.action === 'lose-reply') { call(name, args); process.exit(0); }
        if (fault.action === 'error') return send({jsonrpc: '2.0', id: m.id, result: {content: [{type:'text', text:fault.message}], isError: true}});
        if (fault.action === 'unconfirmed') return send({jsonrpc: '2.0', id: m.id, result: {content: [{type:'text',text:'{}'}]}});
      }
    }
    try { return send({jsonrpc: '2.0', id: m.id, result: {content: [{type: 'text', text: JSON.stringify(call(name, args))}]}}); }
    catch (e) { return send({jsonrpc: '2.0', id: m.id, result: {content: [{type: 'text', text: e.message}], isError: true}}); }
  }
  if (m.id != null) send({jsonrpc: '2.0', id: m.id, result: {}});
});
