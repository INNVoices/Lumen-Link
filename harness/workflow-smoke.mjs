// Focused Linux/Windows browser replay. Run after installing both projects' dependencies and building the extension TS.
// node workflow-smoke.mjs [content-script source for a RED comparison]. The fixture stays identical across runs.
// Chromium renders a routed page. The extension API and Native Messaging port are emulated; both JS ends are real.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {setupLocalOrigin, workflowSteps} from './workflow-fixture.mjs';

const harness = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(harness, '..');
const vendor = path.join(process.argv[2] ? path.resolve(process.argv[2]) : repo, 'vendor/web-mcp-bridge');
const root = mkdtempSync(path.join(tmpdir(), 'lumen-workflow-'));
const project = path.join(root, 'project'), origin = path.join(root, 'origin.git'), data = path.join(root, 'data');
const log = path.join(root, 'bridge.jsonl'), chat = 'https://chatgpt.com/c/s13workflow?extension=1';
const conversation = 'c_s13workflow', sender = {id:'fixture',url:chat,tab:{id:1,windowId:1}};
const read = file => readFileSync(file, 'utf8');
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const store = {}, calls = [];
let browser, page, child;

function nativePort() {
  const callbacks = {};
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC)$/i.test(key)));
  Object.assign(env, {HOME:root, USERPROFILE:root, TEMP:root, TMP:root, TMPDIR:root, GPT_AGENT_DATA_DIR:data});
  child = spawn(process.execPath, [path.join(repo, 'scripts/native/native-agent.mjs')], {env, stdio:['pipe','pipe','inherit'], windowsHide:true});
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const end = 4 + buffer.readUInt32LE(0);
      if (buffer.length < end) break;
      const packet = JSON.parse(buffer.subarray(4, end));
      buffer = buffer.subarray(end);
      callbacks.message?.(packet);
    }
  });
  child.on('exit', () => callbacks.disconnect?.());
  return {
    onMessage:{addListener(fn){callbacks.message=fn}}, onDisconnect:{addListener(fn){callbacks.disconnect=fn}},
    disconnect(){child.stdin.end()},
    postMessage(packet) {
      if (packet.method === 'tools/call') calls.push(packet.params.name);
      const body = Buffer.from(JSON.stringify(packet)), header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([header, body]));
    }
  };
}

async function startWorker() {
  globalThis.chrome = {
    runtime:{id:'fixture',getURL:p=>'chrome-extension://fixture/'+(p||''),connectNative:nativePort,onMessage:{addListener(){}},async getPlatformInfo(){return {os:process.platform}}},
    storage:{local:{
      async get(key){if(key==null)return structuredClone(store);return Object.fromEntries((Array.isArray(key)?key:[key]).map(k=>[k,structuredClone(store[k])]))},
      async set(values){Object.assign(store, structuredClone(values))},async remove(key){delete store[key]}
    }},
    tabs:{async query(){return [{id:1,url:chat}]},async sendMessage(_id,msg){await page.evaluate(m=>{for(const fn of window.fixtureListeners)fn(m,{id:'fixture'},()=>{})},msg)},onRemoved:{addListener(){}},onUpdated:{addListener(){}}}
  };
  // Resolve the source tree's worker imports exactly as they would be laid out in the staged extension.
  const bg = path.join(repo, 'scripts/native/native-background.js');
  const code = read(bg).replace(/(from |import )'([^']+\.js)'/g, (_match, keyword, specifier) => {
    const basename = path.basename(specifier);
    const dir = specifier.startsWith('../shared/') ? 'vendor/web-mcp-bridge/shared'
      : ['build-info.js','native-client.js'].includes(basename) ? 'scripts/native' : 'vendor/web-mcp-bridge/background';
    return keyword + "'" + pathToFileURL(path.join(repo, dir, basename)).href + "'";
  });
  const worker = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  await worker.handleMessage({type:'SET_PERMISSION',permission:'allow'}, sender);
  await worker.handleMessage({type:'UPDATE_SETTINGS',settings:{responseDelayMs:0}}, sender);
  await page.exposeFunction('fixtureSend', msg => worker.handleMessage(msg, sender));
  await page.evaluate(() => {
    window.fixtureListeners = [];
    window.chrome ??= {};
    window.chrome.runtime = {id:'fixture',sendMessage:msg=>window.fixtureSend(msg),onMessage:{addListener:fn=>window.fixtureListeners.push(fn)}};
  });
}
try {
  mkdirSync(project); mkdirSync(data);
  git('-C',project,'init','-q','-b','main');
  git('-C',project,'config','user.name','Workflow fixture');
  git('-C',project,'config','user.email','fixture@example.invalid');
  git('-C',project,'commit','-qm','Initial synthetic fixture','--allow-empty');
  setupLocalOrigin(project,origin);
  writeFileSync(path.join(data,'conversations.json'), JSON.stringify({[conversation]:{root:project,updatedAt:Date.now()}}));
  writeFileSync(path.join(data,'policy.json'), JSON.stringify({terminal:{enabled:false},ssh:{enabled:false,profiles:{}}}));
  writeFileSync(path.join(data,'upstreams.json'), JSON.stringify({allowUpstreamWrites:true,upstreams:[{name:'agent_bridge',transport:'stdio',command:process.execPath,args:[path.join(repo,'tests','bridge-mock.mjs'),log,'330'],readOnlyTools:['bridge_status','next_tasks'],writeTools:['register_agent','claim_task','update_task']}]}));
  browser = await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  page = await browser.newPage();
  const html = read(path.join(repo, 'tests/panel-preview.html'));
  await page.route('**/*', r => r.request().url() === chat && r.request().resourceType() === 'document'
    ? r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html}) : r.abort());
  await page.goto(chat);
  await page.evaluate(steps => {window.fixture.scripts.s13workflow = steps}, workflowSteps);
  await startWorker();
  for (const file of JSON.parse(read(path.join(vendor,'manifest.json'))).content_scripts[0].js)
    await page.addScriptTag({content:read(path.join(vendor,file))});
  await page.waitForSelector('[data-gpt-agent-panel][data-signal=ready]', {timeout:15000});
  await page.evaluate(() => {window.WMB.findAdapter('chatgpt.com').markActivity();window.fixture.ask('#s13workflow go')});
  await page.waitForFunction(() => document.querySelector('#thread').textContent.includes('S13 DONE'), null, {timeout:30000});
  const receipts = await page.evaluate(() => [...document.querySelectorAll('[data-message-author-role=user]')].map(e=>e.textContent.trim()).filter(t=>t.startsWith('[MCP_RESULT ')));
  assert.equal(receipts.length,7);
  const ids = receipts.map(r => r.match(/\[GPT_AGENT_DELIVERY:([^\]]+)\]/)?.[1]);
  assert.ok(ids.every(Boolean)); assert.equal(new Set(ids).size,7);
  assert.ok(receipts.every(r => /^\[MCP_RESULT [^\n]*status="ok"\]/.test(r)));
  assert.match(receipts[0], /tool="upstream_call_read"/); assert.match(receipts[0], /"ok":\s*true/); assert.match(receipts[0], /0\.6\.0-mock/);
  assert.match(receipts.at(-1), /"status":\s*"done"/);
  const upstream = read(log).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(upstream.map(m=>m.name), ['bridge_status','register_agent','next_tasks','claim_task','update_task']);
  assert.equal(upstream.at(-1).args.status, 'done');
  assert.deepEqual(calls, workflowSteps.filter(s=>s.call).map(s=>s.call.name));
  const local = git('-C',project,'rev-parse','HEAD'), remote = git('--git-dir',origin,'rev-parse','refs/heads/main');
  assert.equal(local,remote); assert.equal(git('--git-dir',origin,'show','main:receipt.txt'),'synthetic workflow completed');
  const ops = store.lumen_link_operations_v1 ?? [];
  assert.equal(ops.filter(o=>o.conversation===conversation&&o.state==='done'&&o.delivery==='delivered').length,7);
  assert.equal((store.gpt_agent_outbox_v1 ?? []).length,0);
  console.log(JSON.stringify({chromium:browser.version(),deliveries:ids.length,unique:new Set(ids).size,first:receipts[0],last:receipts.at(-1),calls,bridge:upstream.map(m=>m.name),local,remote,outbox:0,final:'S13 DONE'}, null, 2));
} catch (error) {
  console.error(JSON.stringify({calls,operations:(store.lumen_link_operations_v1??[]).length,phase:'workflow-smoke',error:error.message}));
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = new Promise(resolve => child.once('exit',resolve));
    child.stdin.end();
    const stop = setTimeout(()=>child.kill(), 2500);
    await exit;
    clearTimeout(stop);
  }
  rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:200});
}
