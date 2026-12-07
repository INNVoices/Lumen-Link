// Lumen Link end-to-end stand: real Chromium + unpacked extension + real GPT-Agent.NativeHost.exe + local component.
// Only the browser's Native Messaging pipe is replaced by a WebSocket relay that speaks the same 4-byte framing to the
// real host executable (Windows registry is not touched). ChatGPT is the ChatGPT-like DOM stand with a scripted model.
// Usage: node run.mjs [scenario ...]   (default: all)
import {chromium} from 'playwright';
import {WebSocketServer} from 'ws';
import {spawn, execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFixtures} from './fixtures.mjs';
import {setupLocalOrigin, workflowSteps} from './workflow-fixture.mjs';

// Everything the harness creates lives in LUMEN_HARNESS_WORK (default: <repo>/.harness, ignored by Git).
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = process.env.LUMEN_HARNESS_WORK ?? path.join(REPO, '.harness'), STAGE = process.env.LUMEN_STAGE ?? path.join(W, 'stage'), RUN = path.join(W, 'run'), DATA = path.join(RUN, 'data');
const ORIGIN = JSON.parse(readFileSync(path.join(STAGE, 'app', 'host-identity.json'), 'utf8')).origin;
const NODE = path.join(STAGE, 'app', 'runtime', 'node.exe');
// Keep old scenario selectors usable while running the local substitute for the retired SSH test.
const wanted = new Set(process.argv.slice(2).map(name => name === 's8live' ? 's8mock' : name));
const want = (name) => !wanted.size || wanted.has(name);
rmSync(RUN, {recursive: true, force: true}); mkdirSync(DATA, {recursive: true});
const {proj, cook} = createFixtures(path.join(RUN, 'ws'));
const projLong = path.join(RUN, 'ws', 'proj-long'); cpSync(proj, projLong, {recursive: true});
const projHot = path.join(RUN, 'ws', 'proj-hot'); cpSync(proj, projHot, {recursive: true});
const projRestart = path.join(RUN, 'ws', 'proj-restart'); cpSync(proj, projRestart, {recursive: true});
const projFlow = path.join(RUN, 'ws', 'proj-flow');
const originFlow = path.join(RUN, 'ws', 'origin-flow.git');
if (want('s13workflow')) {
  cpSync(proj, projFlow, {recursive: true});
  setupLocalOrigin(projFlow, originFlow);
}
const BRIDGE_LOG = path.join(RUN, 'bridge-mock.log');
const results = []; const check = (name, ok, detail = '') => { results.push({name, ok: !!ok, detail}); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
const t0 = Date.now(); const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

// ── Owner settings in the data directory (same files a user edits) ──
const chats = {s1basic: proj, s2long: projLong, s3reload: proj, s4return: proj, s5term: proj, s6disk: proj, s7bridge: proj, s8mock: proj, s9restart: projRestart, s10worker: projRestart, s11a: projHot, s11b: projHot, s11c: projHot, s12a: proj, s12b: proj, s13workflow: projFlow};
writeFileSync(path.join(DATA, 'conversations.json'), JSON.stringify(Object.fromEntries(Object.entries(chats).map(([id, root]) => ['c_' + id, {root, updatedAt: Date.now()}])), null, 2));
writeFileSync(path.join(DATA, 'policy.json'), JSON.stringify({terminal: {enabled: true}, ssh: {enabled: false, profiles: {}}}));
const STATUS_LOG = path.join(RUN, 'bridge-status-mock.log');
writeFileSync(path.join(DATA, 'upstreams.json'), JSON.stringify({allowUpstreamWrites: true, upstreams: [
  {name: 'agent_bridge', transport: 'stdio', command: NODE, args: [path.join(REPO, 'tests', 'bridge-mock.mjs'), BRIDGE_LOG, '330'],
    readOnlyTools: ['bridge_status', 'next_tasks', 'task_detail', 'list_tasks'], writeTools: ['register_agent', 'claim_task', 'renew_task', 'update_task']},
  {name: 'agent_bridge_status_only', transport: 'stdio', command: NODE,
    args: [path.join(REPO, 'tests', 'bridge-mock.mjs'), STATUS_LOG],
    readOnlyTools: ['bridge_status'], writeTools: []},
]}, null, 2));

// ── Extension copy: identical files, Native Messaging pipe → relay ──
const EXT = path.join(RUN, 'extension'); cpSync(path.join(STAGE, 'extension'), EXT, {recursive: true});
const clientFile = path.join(EXT, 'background', 'native-client.js');
let client = readFileSync(clientFile, 'utf8');
if (!client.includes("chrome.runtime.connectNative('com.innvoices.gpt_agent')")) throw Error('native-client.js changed: connectNative call not found');

// ── Relay: Chrome's role — start the host with the extension origin, frame JSON with a 4-byte length ──
const relay = new WebSocketServer({host: '127.0.0.1', port: 0});
const hosts = [];
// Round trips from writing the Native Messaging frame to reading its complete response. Request ids are per pipe.
const nativeTimings = new Map();
relay.on('connection', (ws) => {
  const host = spawn(path.join(STAGE, 'app', 'GPT-Agent.NativeHost.exe'), [ORIGIN, '--parent-window=0'], {
    env: {...process.env, GPT_AGENT_DATA_DIR: DATA, TEMP: path.join(RUN, 'tmp'), TMP: path.join(RUN, 'tmp')}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
  hosts.push(host); let buffer = Buffer.alloc(0);
  const pending = new Map();
  host.stdout.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readUInt32LE(0);
      if (buffer.length < 4 + size) break;
      const responseAt = performance.now();
      const frame = buffer.subarray(4, 4 + size).toString('utf8');
      buffer = buffer.subarray(4 + size);
      const {id} = JSON.parse(frame);
      const request = pending.get(id);
      if (request) {
        const ms = responseAt - request.started;
        const entry = nativeTimings.get(request.method) ?? {count: 0, total: 0, max: 0};
        entry.count++; entry.total += ms; entry.max = Math.max(entry.max, ms);
        nativeTimings.set(request.method, entry);
        pending.delete(id);
      }
      ws.send(frame);
    }
  });
  host.stderr.on('data', (d) => log('host stderr:', d.toString().trim()));
  host.on('exit', (code) => { log('native host exited', code); ws.close(); });
  ws.on('message', (data) => {
    const body = Buffer.from(data);
    const {id, method, params} = JSON.parse(body);
    const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
    const frame = Buffer.concat([size, body]);
    if (id != null) pending.set(id, {method: method === 'tools/call' ? method + '/' + params.name : method, started: performance.now()});
    host.stdin.write(frame);
  });
  ws.on('close', () => { try { host.stdin.end(); } catch {} });
});
mkdirSync(path.join(RUN, 'tmp'), {recursive: true});
await new Promise((r) => relay.once('listening', r));
const shim = `// HARNESS: Native Messaging pipe replaced by a WebSocket relay to the real host (same framing, same lifecycle).
function harnessConnectNative(){const on={m:[],d:[]};let open=false,closed=false,queue=[];const ws=new WebSocket('ws://127.0.0.1:${relay.address().port}/');
 ws.onopen=()=>{open=true;for(const m of queue)ws.send(JSON.stringify(m));queue=[];};ws.onmessage=e=>{const m=JSON.parse(e.data);for(const f of on.m)f(m);};
 ws.onclose=()=>{if(closed)return;closed=true;for(const f of on.d)f();};
 return {onMessage:{addListener:f=>on.m.push(f)},onDisconnect:{addListener:f=>on.d.push(f)},postMessage(m){if(closed)throw Error('Attempting to use a disconnected port object');open?ws.send(JSON.stringify(m)):queue.push(m);},disconnect(){closed=true;ws.close();}};}
`;
writeFileSync(clientFile, shim + client.replace("chrome.runtime.connectNative('com.innvoices.gpt_agent')", 'harnessConnectNative()'));

// ── ChatGPT-like stand with a scripted model ──
const SCRIPTS = {
  s1basic: [
    {text: 'Изучаю проект.', call: {name: 'project_snapshot', args: {}}},
    {call: {name: 'batch_read', args: {calls: Array.from({length: 12}, (_, k) => ({callId: 'r' + (k + 1), name: 'workspace_read_file', arguments: {path: k === 11 ? 'src/missing.txt' : `src/file${k + 1}.txt`}}))}}},
    {call: {name: 'workspace_search', args: {query: 'needle'}}},
    {call: {name: 'git_status', args: {}}},
    {call: {name: 'workspace_read_file', args: {path: 'src/nested/patch-target.txt'}}},
    {call: {name: 'prepare_patch', args: {
      patch: '--- a/src/nested/patch-target.txt\n+++ b/src/nested/patch-target.txt\n@@ -1 +1 @@\n-before\n+after\n',
      expectedHashes: {'src/nested/patch-target.txt': '$readHash'}
    }}},
    {call: {name: 'apply_changes', args: {changeSetId: '$changeset'}}},
    {text: 'S1 DONE'}],
  s2long: [{text: 'Запускаю долгую сборку.', call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '330', '3']}}}, {text: 'S2 DONE'}],
  s3reload: [{text: 'Запускаю команду на минуту.', call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '60', '0']}}}, {text: 'S3 DONE'}],
  s4return: [
    {call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '25', '0'], waitMode: 'return'}}},
    {call: {name: 'job_wait', args: {jobId: '$job', waitMs: 1000}}},
    {text: 'S4 DONE'}],
  s5term: [
    {call: {name: 'terminal_open', args: {title: 'build'}}},
    {call: {name: 'terminal_run', args: {sessionId: '$session', command: '& .\\Build\\BuildWorld.ps1 -Seconds 70', waitMs: 2000}}},
    {call: {name: 'terminal_run', args: {sessionId: '$session', command: "'ENV:' + (@('ProgramData','ALLUSERSPROFILE','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','ProgramW6432','USERNAME') | ForEach-Object { $_ + '=' + [bool](Get-Item -LiteralPath ('env:' + $_) -ErrorAction SilentlyContinue) }) -join ';'", waitMs: 5000}}},
    {call: {name: 'terminal_run', args: {sessionId: '$session', command: "$w=\"${env:ProgramFiles(x86)}\\Microsoft Visual Studio\\Installer\\vswhere.exe\"; if(Test-Path $w){ 'VSWHERE=' + (& $w -latest -products * -property installationPath) } else { 'VSWHERE=absent' }", waitMs: 20000}}},
    {call: {name: 'terminal_run', args: {sessionId: '$session', command: '& .\\Build\\BuildWorld.ps1 -Seconds 5 -Fail', waitMs: 2000}}},
    {call: {name: 'terminal_close', args: {sessionId: '$session'}}},
    {text: 'S5 DONE'}],
  s6disk: [
    {call: {name: 'workspace_create_directory', args: {path: '.local/systemUE'}}},
    {call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/copy_cook.py', cook, path.join(proj, '.local', 'systemUE')]}}},
    {call: {name: 'prepare_changes', args: {changes: [{path: 'notes/agent.txt', content: 'written by the agent\n'}]}}},
    {call: {name: 'apply_changes', args: {changeSetId: '$changeset'}}},
    {call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '400', '0'], timeoutMs: 4000}}},
    {call: {name: 'git_status', args: {}}},
    {call: {name: 'git_commit', args: {message: 'agent: add note', paths: ['notes/agent.txt']}}},
    {call: {name: 'git_log', args: {}}},
    {text: 'S6 DONE'}],
  s7bridge: [
    {call: {name: 'upstream_list_tools', args: {server: 'agent_bridge'}}},
    {call: {name: 'upstream_call_read', args: {server: 'agent_bridge', tool: 'next_tasks', arguments: {limit: 1}}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'register_agent', arguments: {agent_id: 'harness-gpt', display_name: 'harness-codex', client: 'lumen-link'}}}},
    {call: {name: 'upstream_call_read', args: {server: 'agent_bridge', tool: 'next_tasks', arguments: {limit: 1}}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'claim_task', arguments: {task_id: 'MOCK-1', title: 'Synthetic task'}}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'force_takeover', arguments: {task_id: 'MOCK-1'}}}},
    {text: 'S7 CLAIMED'}],
  s7end: [
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'renew_task', arguments: {task_id: 'MOCK-1', generation: 'g-1', ttl_minutes: 30}}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'update_task', arguments: {task_id: 'MOCK-1', status: 'cancelled', generation: 'g-1', summary: '[queue:available] harness'}}}},
    {text: 'S7 DONE'}],
  s8mock: [
    {call: {name: 'upstream_list_tools', args: {server: 'agent_bridge_status_only'}}},
    {call: {name: 'upstream_call_read', args: {server: 'agent_bridge_status_only', tool: 'bridge_status', arguments: {}}}},
    {call: {name: 'upstream_call_read', args: {server: 'agent_bridge_status_only', tool: 'next_tasks', arguments: {limit: 1}}}},
    {text: 'S8 DONE'}],
  s13workflow: workflowSteps,
  s11a: [
    {call: {name: 'git_status', args: {}}},
    {call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '25', '0'], waitMode: 'return'}}},
    {text: 'S11A'}],
  s11b: [
    {call: {name: 'job_wait', args: {jobId: '$job'}}},
    {call: {name: 'upstream_list_tools', args: {server: 'hot_mock'}}},
    {call: {name: 'terminal_open', args: {}}},
    {text: 'S11B'}],
  s11c: [
    {call: {name: 'terminal_open', args: {}}},
    {call: {name: 'terminal_close', args: {sessionId: '$session'}}},
    {text: 'S11C'}],
  s12a: [{call: {name: 'git_status', args: {}}}, {text: 'S12A'}],
  s12b: [{call: {name: 'git_status', args: {}}}, {text: 'S12B'}],
  s10worker: [{text: 'Команда на минуту.', call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '60', '0']}}}, {text: 'S10 DONE'}],
  s9restart: [{text: 'Команда на минуту.', call: {name: 'run_job', args: {program: 'python', args: ['-u', 'tools/long.py', '60', '0']}}}, {text: 'S9 DONE'}],
};
const override = `<script>
window.__results=[];
const __last=re=>{for(let i=window.__results.length-1;i>=0;i--){const m=window.__results[i].match(re);if(m)return m[1];}return null;};
const __subst=v=>{if(v==='$session')return lastSession;if(v==='$job')return __last(/"jobId"\\s*:\\s*"([0-9a-f-]{36})"/);if(v==='$changeset')return __last(/"changeSetId"\\s*:\\s*"([0-9a-f-]{36})"/);
 if(v==='$readHash')return window.__results.at(-1)?.match(/"sha256"\\s*:\\s*"([0-9a-f]{64})"/)?.[1];
 if(Array.isArray(v))return v.map(__subst);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,__subst(x)]));return v;};
next=async function(){if(!script){const k=sessionStorage.getItem('stand-kind');if(k&&scripts[k]){script=scripts[k];step=+sessionStorage.getItem('stand-step')||0;}}const s=script?.[step++];sessionStorage.setItem('stand-step',String(step));if(!s){script=null;sessionStorage.removeItem('stand-kind');return;}const call=s.call?{...s.call,args:__subst(s.call.args)}:null;await sleep(250);await stream({...s,call});if(!call){script=null;sessionStorage.removeItem('stand-kind');}};
handleSend=function(){const input=$('prompt-textarea');const text=input.value;if(!text.trim()||$('composer').querySelector('[data-testid=stop-button]'))return;
 user(text);input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));
 const sid=text.match(/"sessionId":"(ses_[0-9a-f]+)"/);if(sid){lastSession=sid[1];sessionStorage.setItem('stand-session',lastSession);}
 if(/\\[MCP_RESULT/.test(text)){window.__results.push(text);void next();return;}
 const kind=text.match(/^#(\\w+)/)?.[1];script=scripts[kind]??scripts.plain;step=0;sessionStorage.setItem('stand-kind',scripts[kind]?kind:'plain');void next();};
Object.assign(scripts,${JSON.stringify(SCRIPTS)});
</script>`;
const stand = readFileSync(path.join(REPO, 'tests', 'panel-preview.html'), 'utf8').replace('</body>', override + '</body>');

const context = await chromium.launchPersistentContext(path.join(RUN, 'profile'), {channel: 'chromium', headless: true, viewport: {width: 1280, height: 900},
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]});
const worker = () => context.serviceWorkers().find((w) => w.url().startsWith(ORIGIN)) ?? null;
let sw = worker() ?? await context.waitForEvent('serviceworker');
for (let i = 0; i < 50 && !(await sw.evaluate(() => typeof chrome.storage?.local === 'object').catch(() => false)); i++) await new Promise((r) => setTimeout(r, 200));
check('extension id matches native host allowed origin', sw.url().startsWith(ORIGIN), sw.url());
await sw.evaluate(async () => { const s = (await chrome.storage.local.get('wmb_settings')).wmb_settings ?? {}; await chrome.storage.local.set({wmb_settings: {...s, bridgeEnabled: true, defaultPermission: 'allow', terminalPermission: 'allow', sshPermission: 'allow', responseDelayMs: 0}}); });
await context.route('https://chatgpt.com/**', (route) => route.request().resourceType() === 'document' ? route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: stand}) : route.fulfill({status: 204, body: ''}));
const pageErrors = [];

const openPages = new Map();
async function dump(id) {
  const page = openPages.get(id); if (!page || page.isClosed()) return;
  try {
    writeFileSync(path.join(RUN, id + '.thread.txt'), await page.evaluate(() => document.querySelector('#thread').innerText + '\n---PANEL---\n' + (document.querySelector('[data-gpt-agent-panel]')?.shadowRoot?.textContent ?? '') + '\n---LOGS---\n' + [...document.querySelectorAll('[data-lumen-log]')].map((h) => h.shadowRoot?.textContent ?? '').join('\n')));
    await page.screenshot({path: path.join(RUN, id + '.png')});
  } catch {}
}
async function openChat(id) {
  const page = await context.newPage(); openPages.set(id, page); page.on('pageerror', (e) => pageErrors.push(`${id}: ${e.message}`)); page.on('close', () => {}); const origClose = page.close.bind(page); page.close = async () => { await dump(id); return origClose(); };
  await page.goto(`https://chatgpt.com/c/${id}?extension=1`); await page.waitForSelector('[data-gpt-agent-panel]', {timeout: 30000});
  // Like a person: type only when the panel shows the chat's tools as ready (the context is added on send).
  const ready = await until(page, () => page.evaluate(() => document.querySelector('[data-gpt-agent-panel]')?.dataset.signal === 'ready'), 60_000, 250);
  if (!ready) log(id, 'panel signal:', await page.evaluate(() => document.querySelector('[data-gpt-agent-panel]')?.dataset.signal));
  return page;
}
async function say(page, text) { await page.click('#prompt-textarea'); await page.keyboard.type(text, {delay: 1}); await page.keyboard.press('Enter'); }
// Read the conversation records independently of the work log's folding and the browser's font/layout.
const threadText = (page) => page.evaluate(() => [...document.querySelectorAll('#thread [data-message-author-role]')].map(m => m.textContent).join('\n'));
async function until(page, fn, ms, every = 1000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await page.waitForTimeout(every); } return false; }
const userResults = (page) => page.evaluate(() => [...document.querySelectorAll('[data-message-author-role="user"]')].map((m) => m.textContent.trim()).filter((t) => /^\[MCP_RESULT /.test(t)));
async function store() { const body = async () => { const all = await chrome.storage.local.get(null); return {ops: all.lumen_link_operations_v1 ?? [], outbox: all.gpt_agent_outbox_v1 ?? [], leases: all.lumen_link_leases_v1 ?? {}, alarms: await chrome.alarms.getAll(), conversations: all.lumen_link_conversations_v1 ?? all.lumen_conversations_v1 ?? null}; };
  for (let i = 0; i < 4; i++) { for (const w of context.serviceWorkers().filter((x) => x.url().startsWith(ORIGIN)).reverse()) { try { const r = await w.evaluate(body); sw = w; return r; } catch {} } await new Promise((r) => setTimeout(r, 250)); }
  // Playwright does not report a worker Chrome restarted itself; any extension page shares chrome.storage.
  if (!extPage || extPage.isClosed()) { extPage = await context.newPage(); await extPage.goto(ORIGIN + 'popup/popup.html'); }
  return extPage.evaluate(body); }
let extPage = null;
function resultOf(texts, tool) { return texts.filter((t) => t.includes(`tool="${tool}"`)); }
/** Exactly one delivery per operation of this chat, nothing left in the outbox, no operation left running. */
async function deliveredOnce(id, page, expectedCalls) {
  const texts = await userResults(page); const ids = texts.map((t) => t.match(/\[GPT_AGENT_DELIVERY:([^\]]+)\]/)?.[1]).filter(Boolean);
  const s = await store(); const ops = s.ops.filter((o) => o.conversation === 'c_' + id); const pending = s.outbox.filter((e) => e.context?.conversation === 'c_' + id);
  check(`${id}: every result delivered exactly once`, ids.length === expectedCalls && new Set(ids).size === ids.length, `deliveries=${ids.length} unique=${new Set(ids).size} expected=${expectedCalls}`);
  const delivered = new Set(ids);
  check(`${id}: outbox empty and every receipt matches a finished operation`, pending.length === 0 && ops.length === expectedCalls && ops.every((o) => delivered.has(o.id)) && ops.every((o) => !['detected', 'approval', 'running'].includes(o.state) && o.delivery === 'delivered'), JSON.stringify(ops.map((o) => [o.name, o.state, o.delivery])));
  return texts;
}

// ── S2 runs in parallel with the others (own project, own executor queue) ──
let s2 = null;
if (want('s2long')) s2 = (async () => {
  const page = await openChat('s2long'); const started = Date.now(); await say(page, '#s2long Собери проект');
  const done = await until(page, async () => (await threadText(page)).includes('S2 DONE'), 9 * 60_000, 5000);
  const texts = await userResults(page); const r = resultOf(texts, 'run_job')[0] ?? '';
  check('s2long: result arrives by itself after a 330 s job (no model polling, >150 s page timeout, >5 min worker rule)', done && Date.now() - started > 330_000, `${Math.round((Date.now() - started) / 1000)} s`);
  check('s2long: single delivery carries the final exit code', resultOf(texts, 'run_job').length === 1 && /"exitCode":\s*3/.test(r) && !resultOf(texts, 'job_wait').length, r.slice(0, 160).replace(/\s+/g, ' '));
  check('s2long: head and tail of a large log are kept (error at the end visible)', r.includes('START long job') && r.includes('FATAL: synthetic error') && r.includes('пропущено'), `len=${r.length}`);
  await deliveredOnce('s2long', page, 1); await page.close();
})();

async function scenario(id, body) { if (!want(id)) return; log('scenario', id); try { await body(); } catch (e) { check(`${id}: completed without harness error`, false, e.message.split('\n')[0]); await dump(id).catch(() => {}); } }

await scenario('s1basic', async () => {
  const page = await openChat('s1basic'); await say(page, '#s1basic Проверь проект');
  check('s1basic: chain finished', await until(page, async () => (await threadText(page)).includes('S1 DONE'), 90_000));
  const texts = await deliveredOnce('s1basic', page, 7);
  const batch = resultOf(texts, 'batch_read')[0] ?? '';
  const tools = texts.map((text) => text.match(/^\[MCP_RESULT server="gpt_agent" tool="([^"]+)" status="ok"\]/)?.[1]);
  check('s1basic: seven successful receipts in scripted order', tools.join(',') === 'project_snapshot,batch_read,workspace_search,git_status,workspace_read_file,prepare_patch,apply_changes', tools.join(','));
  const payload = batch.match(/\[GPT_AGENT_DELIVERY:[^\]]+\]\s*([\s\S]*?)\s*\[\/MCP_RESULT\]/)?.[1];
  const reads = payload ? JSON.parse(payload).results : [];
  const orderedReads = reads.length === 12 && reads.every((read, index) => read.callId === 'r' + (index + 1) &&
    (index === 11 ? read.status === 'error' && /missing\.txt|ENOENT|not found|не найден/i.test(read.error) :
      read.status === 'ok' && read.result.content.startsWith(`file ${index + 1}\n`)));
  check('s1basic: batch of 12 reads — 11 contents and 1 per-call error, order kept', orderedReads);
  check('s1basic: search found the needle', /file7\.txt/.test(resultOf(texts, 'workspace_search')[0] ?? ''));
  check('s1basic: nested patch applied using the hash from the read receipt', readFileSync(path.join(proj, 'src/nested/patch-target.txt'), 'utf8') === 'after\n');
  await page.close();
});

await scenario('s3reload', async () => {
  const page = await openChat('s3reload'); await say(page, '#s3reload go');
  await until(page, async () => (await store()).ops.some((o) => o.conversation === 'c_s3reload' && o.state === 'running'), 30_000, 500);
  await page.waitForTimeout(15_000); await page.reload(); await page.waitForSelector('[data-gpt-agent-panel]');
  check('s3reload: result delivered after a page reload during the command', await until(page, async () => (await threadText(page)).includes('S3 DONE'), 150_000));
  await deliveredOnce('s3reload', page, 1); await page.close();
});

await scenario('s4return', async () => {
  const page = await openChat('s4return'); const started = Date.now(); await say(page, '#s4return go');
  check('s4return: chain finished', await until(page, async () => (await threadText(page)).includes('S4 DONE'), 120_000));
  const texts = await deliveredOnce('s4return', page, 2);
  check('s4return: waitMode "return" hands back a running job immediately', /"state":\s*"(running|queued)"/.test(resultOf(texts, 'run_job')[0] ?? ''));
  check('s4return: job_wait then waits locally until completion', /"state":\s*"completed"/.test(resultOf(texts, 'job_wait')[0] ?? '') && Date.now() - started > 25_000);
  await page.close();
});

await scenario('s5term', async () => {
  const page = await openChat('s5term'); await say(page, '#s5term go');
  check('s5term: chain finished', await until(page, async () => (await threadText(page)).includes('S5 DONE'), 240_000));
  const texts = await deliveredOnce('s5term', page, 6);
  const runs = resultOf(texts, 'terminal_run');
  check('s5term: 70 s PowerShell build waited locally to the end (exit 0, binary written)', /"exitCode":\s*0/.test(runs[0] ?? '') && /Total execution time/.test(runs[0] ?? '') && existsSync(path.join(proj, 'Binaries', 'Win64', 'L2.exe')));
  check('s5term: build environment present (ProgramData, CPU count, user…)', /ENV:ProgramData=True[; ]ALLUSERSPROFILE=True[; ]NUMBER_OF_PROCESSORS=True[; ]PROCESSOR_ARCHITECTURE=True[; ]ProgramW6432=True[; ]USERNAME=True/.test(runs[1] ?? ''), (runs[1] ?? '').match(/ENV:[^"\\]*/)?.[0]);
  check('s5term: vswhere resolves Visual Studio under the agent environment', /VSWHERE=(?!absent)[A-Z]:\\/.test(runs[2] ?? '') , (runs[2] ?? '').match(/VSWHERE=[^"\\]*/)?.[0]);
  check('s5term: failing build reports its exit code', /"exitCode":\s*6/.test(runs[3] ?? '') && /C2065/.test(runs[3] ?? ''));
  await page.close();
});

await scenario('s6disk', async () => {
  const page = await openChat('s6disk'); await say(page, '#s6disk go');
  check('s6disk: chain finished', await until(page, async () => (await threadText(page)).includes('S6 DONE'), 240_000));
  const texts = await deliveredOnce('s6disk', page, 8);
  const copied = path.join(proj, '.local', 'systemUE', 'Content', 'Paks');
  for (const n of ['prepare_changes','apply_changes','git_commit']) log('s6disk', n, (resultOf(texts, n)[0] ?? '').slice(0, 700));
  check('s6disk: cook folder copied into the stand (48 files, 96 MiB)', existsSync(copied) && readdirSync(copied).length === 48 && /copied 49 files/.test(resultOf(texts, 'run_job')[0] ?? ''));
  check('s6disk: file written through preview/apply', existsSync(path.join(proj, 'notes', 'agent.txt')) && readFileSync(path.join(proj, 'notes', 'agent.txt'), 'utf8') === 'written by the agent\n');
  check('s6disk: per-job timeout stops a runaway command and reports it', /"timedOut":\s*true/.test(resultOf(texts, 'run_job')[1] ?? ''));
  check('s6disk: commit created', execFileSync('git', ['log', '--oneline', '-1'], {cwd: proj}).toString().includes('agent: add note'));
  await page.close();
});

await scenario('s7bridge', async () => {
  const page = await openChat('s7bridge'); await say(page, '#s7bridge go');
  check('s7bridge: chain finished', await until(page, async () => (await threadText(page)).includes('S7 CLAIMED'), 120_000));
  const texts = await deliveredOnce('s7bridge', page, 6);
  const listed = resultOf(texts, 'upstream_list_tools')[0] ?? '';
  check('s7bridge: stdio upstream lists bridge tools with safety classes', /"claim_task"[\s\S]*"safety":\s*"write"/.test(listed) && /"force_takeover"[\s\S]*"safety":\s*"blocked"/.test(listed));
  const reads = resultOf(texts, 'upstream_call_read');
  check('s7bridge: unregistered queue read returns the bridge error to the model', /register_agent/.test(reads[0] ?? ''));
  check('s7bridge: registration, next_tasks and claim go through', /MOCK-1/.test(reads[1] ?? '') && /"claimed":\s*true/.test(resultOf(texts, 'upstream_call_write')[1] ?? ''));
  check('s7bridge: tool outside writeTools is refused', /not explicitly allowlisted/.test(resultOf(texts, 'upstream_call_write')[2] ?? ''));
  let s = await store();
  check('s7bridge: lease remembered with a one-shot alarm (no bridge polling)', s.leases['MOCK-1']?.generation === 'g-1' && s.alarms.some((a) => a.name === 'lumen-lease:MOCK-1'), JSON.stringify(s.alarms));
  const before = readFileSync(BRIDGE_LOG, 'utf8').trim().split('\n').length;
  check('s7bridge: lease warning is pushed into the idle chat by itself', await until(page, async () => (await threadText(page)).includes('[Lumen Link · Agent Bridge] Аренда карточки MOCK-1'), 90_000));
  const after = readFileSync(BRIDGE_LOG, 'utf8').trim().split('\n').length;
  check('s7bridge: no bridge calls while waiting for the lease warning', before === after, `${before} → ${after}`);
  await page.waitForTimeout(3000); await say(page, '#s7end закрываю');
  check('s7bridge: renew and release finished', await until(page, async () => (await threadText(page)).includes('S7 DONE'), 120_000));
  s = await store();
  check('s7bridge: closing update_task clears the lease timer', !s.leases['MOCK-1'] && !s.alarms.some((a) => a.name === 'lumen-lease:MOCK-1'), JSON.stringify(s.alarms));
  const calls = readFileSync(BRIDGE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l).name);
  check('s7bridge: bridge saw exactly the intended calls once each', JSON.stringify(calls) === JSON.stringify(['next_tasks', 'register_agent', 'next_tasks', 'claim_task', 'renew_task', 'update_task']), calls.join(','));
  const registration = readFileSync(BRIDGE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((entry) => entry.name === 'register_agent')?.args ?? {};
  check('s7bridge: agent is registered on the bridge as INNVoices-GPT whatever the model sent', registration.agent_id === 'INNVoices-GPT' && registration.display_name === 'INNVoices-GPT', JSON.stringify(registration));
  await page.close();
});

await scenario('s8mock', async () => {
  const page = await openChat('s8mock'); await say(page, '#s8mock go');
  check('s8mock: chain finished', await until(page, async () => (await threadText(page)).includes('S8 DONE'), 120_000));
  const texts = await deliveredOnce('s8mock', page, 3);
  const listed = resultOf(texts, 'upstream_list_tools')[0] ?? ''; const reads = resultOf(texts, 'upstream_call_read');
  check('s8mock: status-only stdio mock lists its tools', /"claim_task"/.test(listed) && /"update_task"/.test(listed), listed.slice(0, 200).replace(/\s+/g, ' '));
  check('s8mock: synthetic bridge_status returns its fixture marker', /"ok":\s*true/.test(reads[0] ?? '') && /0\.6\.0-mock/.test(reads[0] ?? ''), (reads[0] ?? '').match(/\{[^}]*\}/)?.[0]);
  check('s8mock: write-class tool is refused locally before reaching the bridge', /not classified as read-only/.test(reads[1] ?? ''), (reads[1] ?? '').slice(0, 200).replace(/\s+/g, ' '));
  const calls = readFileSync(STATUS_LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line).name);
  check('s8mock: only bridge_status reached the mock', JSON.stringify(calls) === JSON.stringify(['bridge_status']), calls.join(','));
  await page.close();
});

await scenario('s13workflow', async () => {
  const before = existsSync(BRIDGE_LOG) ? readFileSync(BRIDGE_LOG, 'utf8').length : 0;
  const page = await openChat('s13workflow');
  await say(page, '#s13workflow go');
  check('s13workflow: advanced to the final reply', await until(page, async () => (await threadText(page)).includes('S13 DONE'), 120_000));
  const receipts = await deliveredOnce('s13workflow', page, 7);
  check('s13workflow: all seven tools returned ok', (await store()).ops.filter(o => o.conversation === 'c_s13workflow' && o.state === 'done' && o.delivery === 'delivered').length === 7 && receipts.length === 7 && receipts.every(r => /^\s*\[MCP_RESULT [^\n]*status="ok"\]/.test(r)));
  check('s13workflow: first chat receipt is the synthetic bridge_status', /tool="upstream_call_read"/.test(receipts[0] ?? '') && /"ok":\s*true/.test(receipts[0] ?? '') && /0\.6\.0-mock/.test(receipts[0] ?? ''));
  const calls = readFileSync(BRIDGE_LOG, 'utf8').slice(before).trim().split('\n').map(l => JSON.parse(l));
  check('s13workflow: ordered bridge calls and closing task update', calls.map(c => c.name).join(',') === 'bridge_status,register_agent,next_tasks,claim_task,update_task' && calls.at(-1).args.status === 'done' && /"status":\s*"done"/.test(receipts.at(-1) ?? ''));
  const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();
  check('s13workflow: local bare origin received the new commit and fixture file', git('-C', projFlow, 'rev-parse', 'HEAD') === git('--git-dir', originFlow, 'rev-parse', 'refs/heads/main') && git('--git-dir', originFlow, 'show', 'main:receipt.txt') === 'synthetic workflow completed');
  await page.close();
});

// Settings changed on disk while chats are open: no Chrome/extension restart, a running job is not interrupted.
await scenario('s11a', async () => {
  const page = await openChat('s11a'); openPages.set('s11hot', page);
  await say(page, '#s11a go');
  check('s11hot: job started and handed back', await until(page, async () => (await threadText(page)).includes('S11A'), 60_000));
  const upstreamsFile = path.join(DATA, 'upstreams.json'), policyFile = path.join(DATA, 'policy.json');
  const original = JSON.parse(readFileSync(upstreamsFile, 'utf8'));
  writeFileSync(upstreamsFile, JSON.stringify({...original, upstreams: [...original.upstreams, {...original.upstreams[0], name: 'hot_mock'}]}, null, 2));
  writeFileSync(policyFile, JSON.stringify({terminal: {enabled: false}, ssh: {enabled: false, profiles: {}}}));
  await page.waitForTimeout(3000);
  await say(page, '#s11b go');
  check('s11hot: chain after settings change finished', await until(page, async () => (await threadText(page)).includes('S11B'), 120_000));
  const texts = await userResults(page);
  const wait = resultOf(texts, 'job_wait')[0] ?? '';
  check('s11hot: running job survived the settings change (exit 0, not interrupted)', /"exitCode":\s*0/.test(wait) && !/исход неизвестен|завершился/.test(wait), wait.slice(0, 200));
  check('s11hot: new upstream usable without restart', /status="ok"/.test(resultOf(texts, 'upstream_list_tools')[0] ?? '') && /claim_task/.test(resultOf(texts, 'upstream_list_tools')[0] ?? ''), (resultOf(texts, 'upstream_list_tools')[0] ?? '').slice(0, 200));
  check('s11hot: terminal switched off without restart', /status="error"/.test(resultOf(texts, 'terminal_open')[0] ?? ''), (resultOf(texts, 'terminal_open')[0] ?? '').slice(0, 200));
  writeFileSync(policyFile, JSON.stringify({terminal: {enabled: true}, ssh: {enabled: false, profiles: {}}}));
  writeFileSync(upstreamsFile, JSON.stringify(original, null, 2));
  await page.waitForTimeout(3000);
  await say(page, '#s11c go');
  check('s11hot: terminal back on without restart', await until(page, async () => (await threadText(page)).includes('S11C'), 60_000) && /status="ok"/.test(resultOf(await userResults(page), 'terminal_open')[1] ?? ''), (resultOf(await userResults(page), 'terminal_open')[1] ?? '').slice(0, 200));
  await page.close();
});

// Lumen Link.exe switches hosts with the installer's stop signal; the extension must reconnect by itself.
await scenario('s12a', async () => {
  const page = await openChat('s12a'); openPages.set('s12stop', page);
  await say(page, '#s12a go');
  check('s12stop: first call through the running host', await until(page, async () => (await threadText(page)).includes('S12A'), 60_000));
  const appDir = path.join(STAGE, 'app');
  const id = (await import('node:crypto')).createHash('sha256').update(path.resolve(appDir).replace(/\\+$/, '').toLowerCase(), 'utf8').digest('hex').toUpperCase().slice(0, 24);
  const ps = 'try { $e = [System.Threading.EventWaitHandle]::OpenExisting(\'Local\\GPTAgent.Stop.' + id + '\'); [void]$e.Set(); \'signalled\' } catch { \'no-event: \' + $_.Exception.Message }';
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps]).toString().trim();
  check('s12stop: stop signal reached the running host', out === 'signalled', out);
  await page.waitForTimeout(4000);
  await say(page, '#s12b go');
  check('s12stop: extension reconnected by itself after the host stopped (no Chrome or extension restart)', await until(page, async () => (await threadText(page)).includes('S12B'), 60_000) && /status="ok"/.test(resultOf(await userResults(page), 'git_status')[1] ?? ''), (resultOf(await userResults(page), 'git_status')[1] ?? '').slice(0, 160));
  await page.close();
});

// Restart scenarios kill the shared worker and with it every running command: let the long job finish first.
if (s2) { await s2; s2 = null; }
await scenario('s9restart', async () => {
  const page = await openChat('s9restart'); await say(page, '#s9restart go');
  await until(page, async () => (await store()).ops.some((o) => o.conversation === 'c_s9restart' && o.state === 'running'), 30_000, 500);
  await page.waitForTimeout(10_000);
  const old = worker(); const cdp = await context.newCDPSession(page); const {targetInfos} = await cdp.send('Target.getTargets'); const swt = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(ORIGIN)); log('s9restart', 'stopping worker target', !!swt); await cdp.send('Target.closeTarget', {targetId: swt.targetId}); await page.waitForTimeout(3000); log('s9restart targets after stop', JSON.stringify((await cdp.send('Target.getTargets')).targetInfos.map((t) => t.type + ' ' + t.url.slice(0, 70)))); await page.evaluate(() => 0);
  await until(page, async () => { const w = worker(); return !!w && w !== old; }, 30_000, 500); sw = worker();
  await page.waitForTimeout(2000); await page.reload();
  try { await page.waitForSelector('[data-gpt-agent-panel]', {timeout: 30000}); } catch (e) { log('s9restart diag', JSON.stringify({workers: context.serviceWorkers().map((w) => w.url()), errors: pageErrors.slice(-5), html: await page.evaluate(() => document.documentElement.outerHTML.length), swState: await worker()?.evaluate(async () => ({ver: chrome.runtime.getManifest().version, cs: (await chrome.scripting?.getRegisteredContentScripts?.())?.length ?? 'n/a'})).catch((x) => String(x))})); throw e; }
  check('s9restart: extension restart mid-command delivers an explicit "unknown outcome" instead of silence', await until(page, async () => (await userResults(page)).some((r) => r.includes('исход неизвестен')) && (await threadText(page)).includes('S'), 60_000));
  const s = await store(); const op = s.ops.find((o) => o.conversation === 'c_s9restart'); log('s9restart state', JSON.stringify({op, outbox: s.outbox}).slice(0, 1500));
  check('s9restart: operation marked unknown, never re-run', op?.state === 'unknown' && (await userResults(page)).length === 1, JSON.stringify([op?.state, op?.delivery]));
  await page.close();
});

await scenario('s10worker', async () => {
  const page = await openChat('s10worker'); await say(page, '#s10worker go');
  await until(page, async () => (await store()).ops.some((o) => o.conversation === 'c_s10worker' && o.state === 'running'), 30_000, 500);
  await page.waitForTimeout(10_000);
  const cdp = await context.newCDPSession(page); const {targetInfos} = await cdp.send('Target.getTargets');
  const swt = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(ORIGIN)); await cdp.send('Target.closeTarget', {targetId: swt.targetId});
  check('s10worker: worker killed mid-command without a page reload still yields one explicit "unknown outcome"', await until(page, async () => (await userResults(page)).some((r) => r.includes('исход неизвестен')) && (await threadText(page)).includes('S'), 90_000));
  await page.waitForTimeout(3000);
  const s = await store(); const op = s.ops.find((o) => o.conversation === 'c_s10worker');
  const results = await userResults(page);
  check('s10worker: no guessed port error delivered, exactly one result, operation unknown', op?.state === 'unknown' && results.length === 1 && !/message port|message channel|Could not establish/i.test(results.join(' ')), JSON.stringify([op?.state, op?.delivery, results.length, results.map((r) => r.slice(0, 160))]));
  await page.close();
});

if (s2) await s2;
check('no page errors from the extension', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
const nativeRoundTripsMs = Object.fromEntries([...nativeTimings].map(([method, {count, total, max}]) =>
  [method, {count, meanMs: Number((total / count).toFixed(1)), maxMs: Number(max.toFixed(1))}]));
console.log('Native pipe round trips (ms):', JSON.stringify(nativeRoundTripsMs));
writeFileSync(path.join(RUN, 'report.json'), JSON.stringify({at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), nativeRoundTripsMs, results}, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed in ${Math.round((Date.now() - t0) / 1000)} s`);
await context.close(); relay.close(); for (const h of hosts) try { h.kill(); } catch {}
process.exit(results.every((r) => r.ok) ? 0 : 1);
