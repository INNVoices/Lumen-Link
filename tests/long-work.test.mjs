// 1.13: long builds wait locally to the end, logs keep head and tail, build environment without secrets,
// Agent Bridge over stdio and the local lease warning.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = await import(pathToFileURL(path.join(root, 'vendor/web-mcp-bridge/background/job-wait.js')).href);

const text = (value) => ({content: [{type: 'text', text: JSON.stringify(value)}]});
function fakeJobs(runningSteps) {
  const calls = [];
  return {calls, hasTool: (_root, name) => name === 'job_wait', async callTool(name, args) {
    calls.push([name, args]);
    return text(calls.length <= runningSteps ? {jobId: '00000000-0000-4000-8000-000000000001', state: 'running', available: false} : {jobId: '00000000-0000-4000-8000-000000000001', state: 'completed', available: true, exitCode: 0});
  }};
}

test('run_job waits until done by default, far beyond the old 45 s budget, without re-running the command', async () => {
  const conn = fakeJobs(40);
  const result = await wait.callWithLocalWait(conn, 'run_job', {program: 'python', args: ['x']}, {context: {workspaceRoot: 'E:/p'}});
  assert.equal(JSON.parse(result.content[0].text).state, 'completed');
  assert.equal(conn.calls.filter(([n]) => n === 'run_job').length, 1);
  assert.equal(conn.calls.length, 41);
  assert.ok(conn.calls.slice(1).every(([n, a]) => n === 'job_wait' && a.waitMs <= 30000));
});

test('waitMode "return" hands the running state back and is not forwarded to the tool', async () => {
  const conn = fakeJobs(5);
  const result = await wait.callWithLocalWait(conn, 'run_job', {program: 'python', waitMode: 'return'}, {context: {}});
  assert.equal(JSON.parse(result.content[0].text).state, 'running');
  assert.deepEqual(conn.calls, [['run_job', {program: 'python'}]]);
});

test('terminal_run follows the same session with terminal_wait until the command is done', async () => {
  const calls = [];
  const conn = {async callTool(name, args) { calls.push(name); return text({sessionId: 'ses_1', state: calls.length < 4 ? 'busy' : 'ready', command: {state: calls.length < 4 ? 'running' : 'done', exitCode: calls.length < 4 ? null : 0}}); }};
  const result = await wait.callWithLocalWait(conn, 'terminal_run', {sessionId: 'ses_1', command: 'build'}, {context: {}});
  assert.deepEqual(calls, ['terminal_run', 'terminal_wait', 'terminal_wait', 'terminal_wait']);
  assert.equal(JSON.parse(result.content[0].text).command.exitCode, 0);
});

test('keepAlive runs between wait steps; a failure after start is an unknown outcome', async () => {
  let alive = 0, n = 0;
  const conn = {hasTool: () => true, async callTool(name) { if (++n === 3) throw Error('port closed'); return text({jobId: '00000000-0000-4000-8000-000000000002', state: 'running', available: false}); }};
  await assert.rejects(wait.callWithLocalWait(conn, 'run_job', {}, {keepAlive: () => { alive++; }}), (e) => e.afterStart === true);
  assert.equal(alive, 2);
});

test('the model sees waitMode in the schema of waiting tools only', () => {
  const tool = wait.describeWaitMode({name: 'run_job', description: 'Run', inputSchema: {type: 'object', properties: {program: {type: 'string'}}}});
  assert.deepEqual(tool.inputSchema.properties.waitMode.enum, ['until_done', 'return']);
  assert.ok(tool.inputSchema.properties.program);
  const other = {name: 'git_status', inputSchema: {type: 'object'}};
  assert.equal(wait.describeWaitMode(other), other);
});

test('large output keeps the beginning and the end (errors of a long build)', async () => {
  const {runProcess} = await import(pathToFileURL(path.join(root, 'dist/process/run-process.js')).href);
  const script = 'console.log("FIRST");for(let i=0;i<200000;i++)console.log("middle "+i);console.log("LAST: error C2065")';
  const result = await runProcess(process.execPath, ['-e', script], {cwd: root, timeoutMs: 60000, maxOutputBytes: 64 * 1024});
  assert.ok(result.truncated);
  assert.ok(result.stdout.startsWith('FIRST'));
  assert.ok(result.stdout.trimEnd().endsWith('LAST: error C2065'));
  assert.match(result.stdout, /пропущено \d+ байт/);
  assert.ok(Buffer.byteLength(result.stdout) < 64 * 1024 + 200);
});

test('build environment passes Windows build variables and never credential-like names', async () => {
  const {minimalEnvironment} = await import(pathToFileURL(path.join(root, 'dist/process/run-process.js')).href);
  const env = minimalEnvironment({PATH: 'p', ProgramData: 'C:\\ProgramData', NUMBER_OF_PROCESSORS: '16', 'UE-SharedDataCachePath': 'D:\\DDC', UE_HORDE_TOKEN: 'secret', DOTNET_ROOT: 'x', DOTNET_API_KEY: 'k', GITHUB_TOKEN: 'g', OPENAI_API_KEY: 'o', RANDOM_VAR: 'r'});
  assert.deepEqual(Object.keys(env).sort(), ['DOTNET_ROOT', 'NUMBER_OF_PROCESSORS', 'PATH', 'ProgramData', 'UE-SharedDataCachePath'].sort());
});

test('stdio upstream: fixed absolute command, no shells, no tokenKey', async (t) => {
  const {loadConfig} = await import(pathToFileURL(path.join(root, 'dist/config.js')).href);
  const {mkdtempSync, writeFileSync, rmSync} = await import('node:fs'); const os = await import('node:os');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lumen-cfg-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const write = (upstream) => { const file = path.join(dir, Math.random() + '.json'); writeFileSync(file, JSON.stringify({profile: 'chatgpt-business', workspaceRoot: dir, upstreams: [upstream]})); return ['--config', file]; };
  const config = loadConfig(write({name: 'agent_bridge', transport: 'stdio', command: process.execPath, args: ['-e', ''], readOnlyTools: ['bridge_status'], writeTools: ['claim_task']}));
  assert.deepEqual([config.upstreams[0].transport, config.upstreams[0].command, config.upstreams[0].args], ['stdio', process.execPath, ['-e', '']]);
  assert.throws(() => loadConfig(write({name: 'bb', transport: 'stdio', command: 'ssh'})), /absolute command/);
  const forbiddenShell = path.join(dir, 'cmd.exe');
  writeFileSync(forbiddenShell, 'fixture'); // validateUpstreams checks existence before checking the executable name.
  assert.throws(() => loadConfig(write({name: 'bb', transport: 'stdio', command: forbiddenShell})), /shells/);
  assert.throws(() => loadConfig(write({name: 'bb', transport: 'stdio', command: process.execPath, tokenKey: 'x1'})), /tokenKey/);
});

test('stdio upstream: tools are listed and classified; a dropped process is reopened on the next call', async (t) => {
  const {McpUpstreamRegistry} = await import(pathToFileURL(path.join(root, 'dist/upstreams/mcp-registry.js')).href);
  const {mkdtempSync, rmSync} = await import('node:fs'); const os = await import('node:os');
  const logDir = mkdtempSync(path.join(os.tmpdir(), 'lumen-bridge-')); const log = path.join(logDir, 'calls.log');
  t.after(() => rmSync(logDir, {recursive: true, force: true}));
  const mock = path.join(root, 'tests', 'bridge-mock.mjs');
  const registry = new McpUpstreamRegistry([{name: 'agent_bridge', transport: 'stdio', command: process.execPath, args: [mock, log, '300'], readOnlyTools: ['bridge_status'], writeTools: ['claim_task']}], {get: () => undefined});
  const tools = await registry.listTools('agent_bridge');
  assert.equal(registry.classify('agent_bridge', tools.find((t) => t.name === 'claim_task')), 'write');
  assert.equal(registry.classify('agent_bridge', tools.find((t) => t.name === 'force_takeover')), 'blocked');
  const status = await registry.callTool('agent_bridge', 'bridge_status', {});
  assert.match(status.content[0].text, /"ok":true/);
  await registry.closeAll();
  assert.equal(registry.isConnected('agent_bridge'), false);
  assert.match((await registry.callTool('agent_bridge', 'bridge_status', {})).content[0].text, /"ok":true/);
  await registry.closeAll();
});

test('Agent Bridge shares concurrent cold starts and restores a confirmed registration on a new transport', async (t) => {
  const {McpUpstreamRegistry} = await import('../dist/upstreams/mcp-registry.js');
  const {mkdtemp, writeFile, readFile, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const dir = await mkdtemp(path.join(tmpdir(), 'lumen-registration-'));
  const log = path.join(dir, 'calls.log'), control = path.join(dir, 'fault.json');
  const registry = new McpUpstreamRegistry([{name:'agent_bridge', transport:'stdio', command:process.execPath,
    args:[path.join(root, 'tests', 'bridge-mock.mjs'), log, '360', control], readOnlyTools:['bridge_status','next_tasks'],
    writeTools:['register_agent','send_message']}], {get: () => undefined});
  t.after(async () => { await registry.closeAll(); await rm(dir, {recursive:true, force:true}); });
  const rows = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const fault = (tool, action, message) => writeFile(control, JSON.stringify({tool, action, message}));
  const call = (tool, args, mode) => registry.callTool('agent_bridge', tool, args, mode);
  const registration = {agent_id:'INNVoices-GPT', display_name:'INNVoices-GPT', client:'test', branch:'main', repo:'fixture'};
  const send = body => call('send_message', {to:'fixture',body}, 'write');
  await Promise.all(Array.from({length:4}, () => call('bridge_status', {}, 'read')));
  assert.equal(new Set((await rows()).map(row => row.pid)).size, 1, 'one stdio process across parallel first calls');
  assert.ok((await send('before registration')).isError);
  await call('register_agent', registration, 'write');
  assert.ok(!(await send('healthy')).isError);

  await fault('send_message', 'lose-reply');
  await assert.rejects(send('ambiguous'));
  assert.equal((await rows()).filter(r => r.args.body === 'ambiguous').length, 1, 'lost reply after execution is never replayed');
  const beforeReads = (await rows()).length;
  assert.ok((await call('next_tasks', {}, 'read')).isError);
  await registry.listTools('agent_bridge');
  assert.deepEqual((await rows()).slice(beforeReads).map(r => r.name), ['next_tasks'], 'read and discovery never write');
  const beforeReconnect = (await rows()).length;
  await Promise.all([send('reconnected-1'), send('reconnected-2')]);
  const reconnect = (await rows()).slice(beforeReconnect);
  assert.deepEqual(reconnect.map(r => r.name), ['register_agent','send_message','send_message']);
  assert.deepEqual(reconnect[0].args, registration);

  const beforeReset = (await rows()).length;
  await fault('send_message', 'forget');
  assert.ok(!(await send('reset-in-place')).isError);
  assert.deepEqual((await rows()).slice(beforeReset).map(r => r.name), ['send_message','register_agent','send_message']);
  const beforeOtherError = (await rows()).length;
  await fault('send_message', 'error', 'Remote failure after execution: Call register_agent before using coordination tools');
  assert.ok((await send('other failure')).isError);
  assert.deepEqual((await rows()).slice(beforeOtherError).map(r => r.name), ['send_message']);

  await registry.closeAll();
  const afterClose = (await rows()).length;
  assert.ok((await send('explicit close')).isError);
  await fault('register_agent', 'unconfirmed');
  await call('register_agent', registration, 'write');
  assert.ok((await send('unconfirmed registration')).isError);
  assert.deepEqual((await rows()).slice(afterClose).map(r => r.name), ['send_message','register_agent','send_message']);
});

test('lease warning: lease facts from claim/renew results, nothing from refusals', async () => {
  globalThis.chrome = {storage: {local: {data: {}, async get(k) { return {[k]: this.data[k]}; }, async set(v) { Object.assign(this.data, v); }}}, alarms: {list: new Map(), async create(n, o) { this.list.set(n, o); }, async clear(n) { return this.list.delete(n); }}};
  const lease = await import(pathToFileURL(path.join(root, 'vendor/web-mcp-bridge/background/lease-watch.js')).href);
  assert.equal(lease.leaseTime(1796591746), 1796591746000);
  assert.equal(lease.leaseTime('2026-12-07T10:00:00Z'), Date.parse('2026-12-07T10:00:00Z'));
  const until = Math.floor(Date.now() / 1000) + 3600;
  assert.deepEqual(lease.leaseFrom('claim_task', {task_id: 'A-1'}, text({claimed: true, task_id: 'A-1', generation: 'g7', lease_until: until})), {taskId: 'A-1', generation: 'g7', leaseUntil: until * 1000});
  assert.equal(lease.leaseFrom('claim_task', {task_id: 'A-1'}, text({claimed: false, error: 'conflict'})), null);
  assert.equal(lease.leaseFrom('claim_task', {task_id: 'A-1'}, {isError: true, content: [{type: 'text', text: 'Call register_agent'}]}), null);
  const remembered = await lease.observeBridgeWrite('c_x', {tool: 'claim_task', arguments: {task_id: 'A-1', title: 't'}}, text({claimed: true, task_id: 'A-1', generation: 'g7', lease_until: until}));
  assert.equal(remembered.action, 'remembered');
  assert.equal(chrome.alarms.list.get('lumen-lease:A-1').when, until * 1000 - lease.WARN_BEFORE_MS);
  const queued = [];
  assert.equal(await lease.onLeaseAlarm({name: 'lumen-lease:A-1'}, async (conversation, message) => queued.push([conversation, message])), true);
  assert.equal(queued[0][0], 'c_x'); assert.match(queued[0][1], /A-1.*g7.*renew_task.*update_task/s);
  await lease.observeBridgeWrite('c_x', {tool: 'renew_task', arguments: {task_id: 'A-1', generation: 'g7'}}, text({ok: true, renewed: true, task_id: 'A-1', generation: 'g7', lease_until: until}));
  assert.equal((await lease.observeBridgeWrite('c_x', {tool: 'update_task', arguments: {task_id: 'A-1', status: 'done', generation: 'g7'}}, text({ok: true}))).action, 'forgot');
  assert.equal(chrome.alarms.list.has('lumen-lease:A-1'), false);
  delete globalThis.chrome;
});
