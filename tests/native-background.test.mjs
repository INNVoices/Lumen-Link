import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
const repo=new URL('../',import.meta.url);
async function fixture(){
 const store={},events={},ports=[];let reloads=0,installedRevision='development';globalThis.fetch=async()=>({ok:true,json:async()=>({revision:installedRevision})});let tabs=[{id:1,url:'https://chatgpt.com/c/fixture'}];
 globalThis.chrome={runtime:{reload(){reloads++;},id:'fixture',getURL:()=> 'chrome-extension://fixture/',onMessage:{addListener(){}},connectNative(name){assert.equal(name,'com.innvoices.gpt_agent');const listeners={},port={closed:false,onMessage:{addListener:f=>listeners.message=f},onDisconnect:{addListener:f=>listeners.disconnect=f},disconnect(){this.closed=true;listeners.disconnect?.();},postMessage(msg){const custom=msg.id&&globalThis.__nativeCall?.(msg);if(custom){custom.then(r=>listeners.message({id:msg.id,...r}));return;}const result=msg.method==='agent/status'?{workspaceRoot:'C:/fixture'}:msg.method==='tools/list'?{tools:[{name:'git_status'}]}:{};if(msg.id)queueMicrotask(()=>listeners.message({id:msg.id,result}));}};ports.push(port);return port;}},storage:{local:{async get(key){return {[key]:structuredClone(store[key])};},async set(values){Object.assign(store,structuredClone(values));}}},tabs:{async query(){return tabs;},async sendMessage(){},onRemoved:{addListener:f=>events.removed=f},onUpdated:{addListener:f=>events.updated=f}}};
 let source=await readFile(new URL('scripts/native/native-background.js',repo),'utf8');
 const replacements={'./build-info.js':'scripts/native/build-info.js','../shared/i18n.js':'vendor/web-mcp-bridge/shared/i18n.js','../shared/constants.js':'vendor/web-mcp-bridge/shared/constants.js','./native-client.js':'scripts/native/native-client.js','./job-wait.js':'vendor/web-mcp-bridge/background/job-wait.js','./lease-watch.js':'vendor/web-mcp-bridge/background/lease-watch.js','./project-instructions.js':'scripts/native/project-instructions.js','./delivery-outbox.js':'vendor/web-mcp-bridge/background/delivery-outbox.js','./operation-store.js':'vendor/web-mcp-bridge/background/operation-store.js','./conversation-store.js':'vendor/web-mcp-bridge/background/conversation-store.js'};
 for(const [from,to]of Object.entries(replacements))source=source.replaceAll("'"+from+"'","'"+new URL(to,repo).href+"'");
 const module=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64')+'#'+Math.random());
 return {store,ports,events,module,reloads:()=>reloads,replaceRevision:value=>{installedRevision=value;},clearTabs:()=>{tabs=[];},sender:{id:'fixture',url:'https://chatgpt.com/c/fixture'}};
}
test('native worker does not start a host until used; Stop closes it and stays stopped',async()=>{const f=await fixture();assert.equal(f.ports.length,0);assert.equal((await f.module.handleMessage({type:'GET_STATE'},f.sender)).bridge.online,false);assert.equal(f.ports.length,0);await f.module.handleMessage({type:'GET_ACTIVE_TOOLS'},f.sender);assert.equal(f.ports.length,1);await f.module.handleMessage({type:'BRIDGE_GLOBAL',action:'stop'},f.sender);assert.equal(f.ports[0].closed,true);const state=await f.module.handleMessage({type:'GET_STATE'},f.sender);assert.equal(state.settings.bridgeEnabled,false);assert.equal(f.ports.length,1);});
test('closing the final ChatGPT tab disconnects the host',async()=>{const f=await fixture();await f.module.handleMessage({type:'GET_ACTIVE_TOOLS'},f.sender);f.clearTabs();f.events.removed(1);await new Promise(r=>setImmediate(r));assert.equal(f.ports[0].closed,true);});
test('untrusted senders cannot start a native host',async()=>{const f=await fixture();await assert.rejects(()=>f.module.handleMessage({type:'GET_STATE'},{id:'fixture',url:'https://evil.example/'}),/Untrusted/);assert.equal(f.ports.length,0);});

test('popup inspection and reconnect cannot start the host without ChatGPT',async()=>{const f=await fixture();f.clearTabs();const sender={id:'fixture',url:'chrome-extension://fixture/popup.html'};await f.module.handleMessage({type:'GET_STATE'},sender);await f.module.handleMessage({type:'GET_ACTIVE_TOOLS'},sender);await assert.rejects(()=>f.module.handleMessage({type:'RECONNECT'},sender),/ChatGPT/);assert.equal(f.ports.length,0);});
test('denying tools disconnects and prevents automatic restart',async()=>{const f=await fixture();await f.module.handleMessage({type:'GET_ACTIVE_TOOLS'},f.sender);await f.module.handleMessage({type:'SET_PERMISSION',permission:'deny'},f.sender);assert.equal(f.ports[0].closed,true);await f.module.handleMessage({type:'GET_ACTIVE_TOOLS'},f.sender);assert.equal(f.ports.length,1);});

test('changed package reloads once after final ChatGPT tab closes, never with a live chat',async()=>{const f=await fixture();f.replaceRevision('a'.repeat(64));f.events.updated(1,{url:'https://chatgpt.com/c/another'});await new Promise(r=>setImmediate(r));assert.equal(f.reloads(),0);f.clearTabs();f.events.removed(1);await new Promise(r=>setImmediate(r));assert.equal(f.reloads(),1);f.events.removed(2);await new Promise(r=>setImmediate(r));assert.equal(f.reloads(),1);assert.equal(f.ports.length,0);});
test('missing or malformed package revision does not reload the extension',async()=>{const f=await fixture();f.replaceRevision('partial-install');f.clearTabs();f.events.removed(1);await new Promise(r=>setImmediate(r));assert.equal(f.reloads(),0);});

const B=(f,msg)=>f.module.handleMessage(msg,{...f.sender,tab:{id:1}});
test('4: a temporary chat renamed while its command runs: operation, busy state, outbox entry and late messages follow it',async()=>{
 const f=await fixture();let release;
 globalThis.__nativeCall=msg=>msg.method==='tools/call'?new Promise(r=>{release=()=>r({result:{content:[{type:'text',text:'{"ok":true}'}]}});}):null;
 try{
  await B(f,{type:'GET_ACTIVE_TOOLS',conversation:'t_draft'});
  await B(f,{type:'OPERATION_BEGIN',conversation:'t_draft',op:{id:'op_rename_live',conversation:'t_draft',chat:'https://chatgpt.com/',workspace:'C:/fixture'}});
  const running=B(f,{type:'CALL_TOOL',conversation:'t_draft',operationId:'op_rename_live',name:'git_status',arguments:{},context:{chat:'https://chatgpt.com/',workspace:'C:/fixture',turn:'x',conversation:'t_draft'}});
  await new Promise(r=>setTimeout(r,20));
  assert.ok((await B(f,{type:'GET_STATE',conversation:'t_draft'})).bridge.activeJob);
  await B(f,{type:'CONVERSATION_RENAME',from:'t_draft',to:'c_final',chat:'https://chatgpt.com/c/final'});
  assert.ok((await B(f,{type:'GET_STATE',conversation:'c_final'})).bridge.activeJob,'Busy state moved with the chat');
  release();const done=await running;
  assert.equal(done.entry.context.conversation,'c_final');assert.equal(done.entry.context.chat,'https://chatgpt.com/c/final','Result queued after the rename goes to the renamed chat');
  const [op]=(await B(f,{type:'OPERATION_LIST',ids:['op_rename_live']})).operations;assert.equal(op.conversation,'c_final');
  assert.equal((await B(f,{type:'QUEUE_ADD',conversation:'t_draft',text:'поздно'})).conversation.id,'c_final','A late message under the old id reaches the renamed chat');
 }finally{delete globalThis.__nativeCall;}
});
test('6: a refused local wait after the command started is an unknown outcome, never "not executed"',async()=>{
 const f=await fixture();let calls=0;
 globalThis.__nativeCall=msg=>{if(msg.method==='tools/list')return Promise.resolve({result:{tools:[{name:'run_job'},{name:'job_wait'}],workspaceRoot:'C:/fixture'}});if(msg.method!=='tools/call')return null;calls++;return Promise.resolve(calls===1?{result:{content:[{type:'text',text:JSON.stringify({jobId:'3f1c0b8e-0000-4000-8000-000000000000',state:'running',available:false})}]}}:{error:{code:-32010,message:'Проект чата изменился'}});};
 try{
  await B(f,{type:'GET_ACTIVE_TOOLS',conversation:'c_job'});
  await B(f,{type:'OPERATION_BEGIN',conversation:'c_job',op:{id:'op_job_wait',conversation:'c_job',chat:'c',workspace:'C:/fixture'}});
  f.store.wmb_settings={...(f.store.wmb_settings??{}),bridgeEnabled:true};
  const r=await B(f,{type:'CALL_TOOL',conversation:'c_job',operationId:'op_job_wait',name:'run_job',arguments:{}});
  assert.equal(r.sent,true);assert.notEqual(r.conflict,true);
  const [op]=(await B(f,{type:'OPERATION_LIST',ids:['op_job_wait']})).operations;assert.equal(op.state,'unknown');
 }finally{delete globalThis.__nativeCall;}
});
test('3: a message left "sending" by a closed tab becomes unknown and is never resent',async()=>{
 const f=await fixture();
 await B(f,{type:'QUEUE_ADD',conversation:'c_tab',text:'одно'});
 assert.ok((await B(f,{type:'QUEUE_CLAIM',conversation:'c_tab',pageId:'p'})).item);
 f.events.removed(1);await new Promise(r=>setTimeout(r,20));
 const list=await B(f,{type:'QUEUE_LIST',conversation:'c_tab'});
 assert.equal(list.queue[0].state,'unknown');assert.equal(list.paused,true);
 assert.equal((await B(f,{type:'QUEUE_CLAIM',conversation:'c_tab',pageId:'p'})).item,null);
});
test('11: the worker never switches tabs or windows, whatever old settings say',async()=>{
 const f=await fixture();let switched=0;chrome.tabs.update=async()=>{switched++;};chrome.windows={update:async()=>{switched++;}};
 await B(f,{type:'UPDATE_SETTINGS',settings:{focusFallback:true}});
 assert.equal((await B(f,{type:'FOCUS_TAB'})).ok,false);assert.equal(switched,0);
 assert.notEqual((await B(f,{type:'GET_STATE'})).settings.focusFallback,true);
});

test('project instructions persist by workspace, are visible in snapshots, and can be cleared',async()=>{
 const f=await fixture();
 try{
  await B(f,{type:'GET_ACTIVE_TOOLS',conversation:'c_project'});
  const saved=await B(f,{type:'PROJECT_INSTRUCTIONS_SET',conversation:'c_project',text:'Не запускай cook.\nПроверяй diff.'});
  assert.equal(saved.ok,true);
  assert.equal(saved.projectInstructions.text,'Не запускай cook.\nПроверяй diff.');
  const state=await B(f,{type:'GET_STATE',conversation:'c_project'});
  assert.equal(state.bridge.workspaceRoot,'C:/fixture');
  assert.equal(state.projectInstructions.text,'Не запускай cook.\nПроверяй diff.');
  const cleared=await B(f,{type:'PROJECT_INSTRUCTIONS_SET',conversation:'c_project',text:''});
  assert.equal(cleared.projectInstructions.hasInstructions,false);
  assert.equal((await B(f,{type:'GET_STATE',conversation:'c_project'})).projectInstructions.text,'');
 }finally{}
});

test('project context lease blocks workspace changes and instruction edits until send completes',async()=>{
 const f=await fixture();
 try{
  await B(f,{type:'GET_ACTIVE_TOOLS',conversation:'c_lock'});
  await B(f,{type:'PROJECT_INSTRUCTIONS_SET',conversation:'c_lock',text:'Правила проекта'});
  const lease=await B(f,{type:'PROJECT_CONTEXT_BEGIN',conversation:'c_lock'});
  assert.equal(lease.ok,true);assert.ok(lease.leaseId);
  assert.equal(lease.projectInstructions.text,'Правила проекта');
  const edit=await B(f,{type:'PROJECT_INSTRUCTIONS_SET',conversation:'c_lock',text:'Другие правила'});
  assert.equal(edit.ok,false);assert.match(edit.error,/формируется отправка/);
  await assert.rejects(()=>B(f,{type:'CHOOSE_WORKSPACE',conversation:'c_lock'}),/формируется отправка/);
  const released=await B(f,{type:'PROJECT_CONTEXT_END',conversation:'c_lock',leaseId:lease.leaseId});
  assert.equal(released.released,true);
  const editAgain=await B(f,{type:'PROJECT_INSTRUCTIONS_SET',conversation:'c_lock',text:'Другие правила'});
  assert.equal(editAgain.ok,true);
 }finally{}
});

test('temporary chat rename carries the active project-context lease to the permanent conversation',async()=>{
 const f=await fixture();
 try{
  await B(f,{type:'GET_ACTIVE_TOOLS',conversation:'t_draft'});
  const lease=await B(f,{type:'PROJECT_CONTEXT_BEGIN',conversation:'t_draft'});
  await B(f,{type:'CONVERSATION_RENAME',from:'t_draft',to:'c_final',chat:'https://chatgpt.com/c/final'});
  await assert.rejects(()=>B(f,{type:'CHOOSE_WORKSPACE',conversation:'c_final'}),/формируется отправка/);
  const released=await B(f,{type:'PROJECT_CONTEXT_END',conversation:'c_final',leaseId:lease.leaseId});
  assert.equal(released.released,true);
 }finally{}
});

test('cached project instructions remain available to manual sends while the bridge is stopped',async()=>{
 const f=await fixture();
 try{
  await B(f,{type:'GET_ACTIVE_TOOLS',conversation:'c_offline'});
  await B(f,{type:'PROJECT_INSTRUCTIONS_SET',conversation:'c_offline',text:'Остаётся доступным офлайн.'});
  const conversations=f.store.lumen_link_conversations_v1??{};
  conversations.c_offline={id:'c_offline',workspaceRoot:'C:/fixture',task:{state:'idle',since:Date.now(),source:null},queue:[],paused:false,pauseReason:null,nextRequested:false,updatedAt:Date.now()};
  f.store.lumen_link_conversations_v1=conversations;
  await B(f,{type:'BRIDGE_GLOBAL',action:'stop'});
  const begin=await B(f,{type:'PROJECT_CONTEXT_BEGIN',conversation:'c_offline'});
  assert.equal(begin.ok,true);
  assert.equal(begin.workspaceRoot,'C:/fixture');
  assert.equal(begin.projectInstructions.text,'Остаётся доступным офлайн.');
  await B(f,{type:'PROJECT_CONTEXT_END',conversation:'c_offline',leaseId:begin.leaseId});
 }finally{}
});

test('5: saved results are counted per chat',async()=>{
 const f=await fixture();
 await B(f,{type:'QUEUE_RESULT',entry:{id:'op_saved_a',context:{chat:'https://chatgpt.com/c/fixture',conversation:'c_fixture'},payload:{}}});
 await B(f,{type:'QUEUE_RESULT',entry:{id:'op_saved_b',context:{chat:'https://chatgpt.com/c/other',conversation:'c_other'},payload:{}}});
 assert.equal((await B(f,{type:'GET_STATE',conversation:'c_fixture'})).pendingResults,1);
 assert.equal((await B(f,{type:'GET_STATE',conversation:'c_new'})).pendingResults,0);
});
