// End to end: real content scripts in a fake ChatGPT page, the real native extension worker and a fake native host.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
const repo=new URL('../',import.meta.url);
const vendor=new URL('vendor/web-mcp-bridge/',repo);
const manifest=JSON.parse(await readFile(new URL('manifest.json',vendor),'utf8'));
const scripts=await Promise.all(manifest.content_scripts[0].js.map(file=>readFile(new URL(file,vendor),'utf8')));

const store={},pages=[];let toolCalls=0;
test.after(() => {
  for (const {w} of pages.splice(0)) w.close();
});
const renderedCalls = [];
const upstream = (name, tool, args) => ({name, args:{server:'agent_bridge', tool, arguments:args}});
const renderedWorkflow = [
 upstream('upstream_call_read','bridge_status',{}),
 upstream('upstream_call_write','register_agent',{agent_id:'fixture'}),
 upstream('upstream_call_read','next_tasks',{limit:1}),
 upstream('upstream_call_write','claim_task',{task_id:'FIXTURE-1'}),
 {name:'git_commit',args:{message:'fixture',paths:['fixture.txt']}},
 {name:'git_push',args:{remote:'origin'}},
 upstream('upstream_call_write','update_task',{task_id:'FIXTURE-1',status:'done'}),
];
// Fake local component: per-chat project bindings, as the real one keeps them.
const bindings={c_rendered:'C:/fixture-rendered',c_e2e:'C:/fixture',c_queue:'C:/fixture',c_fail:'C:/fixture'},renames=[];
globalThis.chrome={runtime:{id:'fixture',getURL:()=> 'chrome-extension://fixture/',reload(){},onMessage:{addListener(){}},connectNative(){
  const listeners={};
  return {onMessage:{addListener:f=>listeners.message=f},onDisconnect:{addListener:f=>listeners.disconnect=f},disconnect(){},postMessage(msg){
   let result={};
   const root=bindings[msg.params?._lumen?.conversation]??null;
   if(msg.method==='agent/status')result={workspaceRoot:root};
   if(msg.method==='agent/choose_workspace'){bindings[msg.params._lumen.conversation]='C:/fixture-new';result={ok:true,workspaceRoot:'C:/fixture-new'};}
   if(msg.method==='agent/conversation_rename'){renames.push(msg.params);if(bindings[msg.params.from]&&!bindings[msg.params.to])bindings[msg.params.to]=bindings[msg.params.from];delete bindings[msg.params.from];result={ok:true};}
   if(msg.method==='tools/list')result=root?{tools:[{name:'git_status',description:'Git status',inputSchema:{type:'object',properties:{}}}],workspaceRoot:root}:{tools:[],workspaceRoot:null};
   if(msg.method==='tools/call'){toolCalls++;result={content:[{type:'text',text:'{"branch":"main","clean":true}'}]};}
   if(msg.params?._lumen?.conversation==='c_rendered'){
    if(msg.method==='tools/list')result={workspaceRoot:root,tools:[...new Set(renderedWorkflow.map(c=>c.name))].map(name=>({name,inputSchema:{type:'object',properties:{}}}))};
    if(msg.method==='tools/call'){
     renderedCalls.push({name:msg.params.name,args:msg.params.arguments});
     const response={ok:true,step:renderedCalls.length};
     if(msg.params.arguments?.tool==='next_tasks')response.tasks=[{id:'FIXTURE-1'}];
     result={content:[{type:'text',text:JSON.stringify(response)}]};
    }
   }
   if(msg.id)setTimeout(()=>listeners.message({id:msg.id,result}),5);
  }};
 }},
 storage:{local:{async get(key){return {[key]:structuredClone(store[key])};},async set(values){Object.assign(store,structuredClone(values));}}},
 tabs:{async query(){return pages.map((p,i)=>({id:i+1,url:p.w.location?.href??'https://chatgpt.com/'}));},async sendMessage(id,msg){pages[id-1]?.listeners.forEach(fn=>fn(msg));},onRemoved:{addListener(){}},onUpdated:{addListener(){}}}};
let source=await readFile(new URL('scripts/native/native-background.js',repo),'utf8');
for(const [from,to]of Object.entries({'./build-info.js':'scripts/native/build-info.js','../shared/i18n.js':'vendor/web-mcp-bridge/shared/i18n.js','../shared/constants.js':'vendor/web-mcp-bridge/shared/constants.js','./native-client.js':'scripts/native/native-client.js','./job-wait.js':'vendor/web-mcp-bridge/background/job-wait.js','./lease-watch.js':'vendor/web-mcp-bridge/background/lease-watch.js','./delivery-outbox.js':'vendor/web-mcp-bridge/background/delivery-outbox.js','./operation-store.js':'vendor/web-mcp-bridge/background/operation-store.js','./conversation-store.js':'vendor/web-mcp-bridge/background/conversation-store.js'}))source=source.replaceAll("'"+from+"'","'"+new URL(to,repo).href+"'");
const worker=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
await worker.handleMessage({type:'SET_PERMISSION',permission:'allow'},{id:'fixture',url:'https://chatgpt.com/c/e2e'});
await worker.handleMessage({type:'UPDATE_SETTINGS',settings:{responseDelayMs:0}},{id:'fixture',url:'https://chatgpt.com/c/e2e'});

const CHAT='<main></main><form><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button">send</button></form>';
function page(html=CHAT,{url='https://chatgpt.com/c/e2e',reply=false,broken=false,stand=false}={}){
 const dom=new JSDOM(`<!doctype html><html><body>${html}</body></html>`,{url,runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,entry={w,listeners:[]};pages.push(entry);const tabId=pages.length;
 w.chrome={runtime:{id:'fixture',sendMessage:msg=>worker.handleMessage(structuredClone(msg),{id:'fixture',url:w.location.href,tab:{id:tabId}}).then(r=>structuredClone(r)),onMessage:{addListener:fn=>entry.listeners.push(fn)}}};
 // Fake ChatGPT: the send button posts the composer text as a user message.
 // `reply` answers each user message like a model; `broken` simulates a send button that does nothing.
 if(stand){
  // Exercise the same streamed, classless code blocks and result-driven model as the Windows harness.
  const fixtureScript=[...w.document.scripts].find(script=>!script.type&&!script.src);
  w.eval(fixtureScript.textContent);
 }else w.document.querySelector('[data-testid="send-button"]').addEventListener('click',()=>{if(broken)return;const input=w.document.querySelector('textarea');if(!input.value)return;const text=input.value;maskedSends.push(input.hasAttribute('data-lumen-transport'));userMessage(w,text,'u'+Math.random().toString(36).slice(2));input.value='';sentLog.push({text,at:Date.now(),tab:tabId});
  if(reply)setTimeout(()=>{assistantText(w,'Ответ на: '+text.split('\n')[0],'a'+Math.random().toString(36).slice(2));replyLog.push({text,at:Date.now()});},300);});
 for(const code of scripts)w.eval(code);
 return w;
}
const sentLog=[],replyLog=[],maskedSends=[];
function assistantText(w,text,id){const row=w.document.createElement('article');row.dataset.turn='assistant';const m=w.document.createElement('div');m.dataset.messageAuthorRole='assistant';m.dataset.messageId=id;const c=w.document.createElement('div');c.className='markdown';const p=w.document.createElement('p');p.textContent=text;c.append(p);m.append(c);row.append(m);w.document.querySelector('main').append(row);}
function userMessage(w,text,id){const row=w.document.createElement('article');row.dataset.turn='user';const m=w.document.createElement('div');m.dataset.messageAuthorRole='user';m.dataset.messageId=id;const c=w.document.createElement('div');c.className='whitespace-pre-wrap';c.textContent=text;m.append(c);row.append(m);w.document.querySelector('main').append(row);return row;}
function assistantCall(w,id){const row=w.document.createElement('article');row.dataset.turn='assistant';const m=w.document.createElement('div');m.dataset.messageAuthorRole='assistant';m.dataset.messageId=id;const c=w.document.createElement('div');c.className='markdown';const pre=w.document.createElement('pre');pre.textContent='lumen\n'+JSON.stringify({mcp_call:{server:'gpt_agent',name:'git_status',arguments:{}}});c.append(pre);m.append(c);row.append(m);w.document.querySelector('main').append(row);return row;}
const until=async(fn,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){if(fn())return true;await new Promise(r=>setTimeout(r,100));}return false;};

test('a real call runs once, is delivered, shown in the work log, and never runs again after a reload',async()=>{
 const w=page();
 try{
  await new Promise(r=>setTimeout(r,300));
  const adapter=w.WMB.findAdapter('chatgpt.com');
  userMessage(w,'Проверь состояние\n\n[GPT_AGENT_CONTEXT v=3 tools=x]\nслужебный контекст\n[/GPT_AGENT_CONTEXT]','u-1');adapter.markActivity();
  assistantCall(w,'a-1');
  const delivered=await until(()=>w.document.querySelectorAll('[data-message-author-role="user"]').length===2);if(!delivered)console.log('DEBUG',toolCalls,JSON.stringify(store.lumen_link_operations_v1),JSON.stringify(store.gpt_agent_outbox_v1)?.slice(0,300),w.document.querySelector('textarea').value.slice(0,200),[...w.document.querySelector('[data-gpt-agent-panel]')?.shadowRoot.querySelectorAll('pre')??[]].map(p=>p.textContent).join('|'));assert.ok(delivered,'Result delivered as a message');
  const ops=(await worker.handleMessage({type:'OPERATION_LIST',chat:'https://chatgpt.com/c/e2e'},{id:'fixture',url:'https://chatgpt.com/c/e2e'})).operations;
  assert.equal(toolCalls,1);assert.equal(ops.length,1);
  assert.ok(await until(async()=>true));
  assert.ok(await until(()=>store.lumen_link_operations_v1?.[0]?.delivery==='delivered'),'Delivery confirmed by its receipt');
  assert.equal(store.lumen_link_operations_v1[0].state,'done');
  const result=w.document.querySelectorAll('article[data-turn="user"]')[1];
  assert.ok(await until(()=>result.hasAttribute('data-lumen-hidden')),'The result message is folded');
  const shadow=w.document.querySelector('[data-lumen-log]').shadowRoot;
  assert.match(shadow.textContent,/1 действие/,'Finished work is collapsed to a summary');
  shadow.querySelector('.head').click();await new Promise(r=>setTimeout(r,200));
  assert.match(w.document.querySelector('[data-lumen-log]').shadowRoot.textContent,/Проверил состояние Git/);
  // Reload: the same transcript in a new page with fresh activity. The store refuses the known operation.
  const html=w.document.querySelector('main').innerHTML.replace(/ data-lumen-hidden=""/g,'');
  w.chrome.runtime.id=undefined;
  const again=page(CHAT.replace('<main></main>',`<main>${html}</main>`));
  for(const n of again.document.querySelectorAll('[data-lumen-owned]'))n.remove();
  await new Promise(r=>setTimeout(r,300));
  again.WMB.findAdapter('chatgpt.com').markActivity();
  await new Promise(r=>setTimeout(r,3000));
  assert.equal(toolCalls,1,'A reloaded page never executes the call again');
  assert.ok(await until(()=>/1 действие/.test(again.document.querySelector('[data-lumen-log]')?.shadowRoot.textContent??'')),'History restored from the store');
  again.chrome.runtime.id=undefined;
 }finally{for(const p of pages)p.w.chrome.runtime.id=undefined;await new Promise(r=>setTimeout(r,1500));}
});

const ask=(type,conversation,extra={})=>worker.handleMessage({type,conversation,...extra},{id:'fixture',url:'https://chatgpt.com/c/x'});
test('queue: tasks run one after another, two tabs send each message once, reload keeps it, failures keep it, a new chat inherits nothing',async()=>{
 const t1=page(CHAT,{url:'https://chatgpt.com/c/queue',reply:true}),t2=page(CHAT,{url:'https://chatgpt.com/c/queue',reply:true});
 try{
  await new Promise(r=>setTimeout(r,500));
  for(const text of ['первое','второе','третье'])await ask('QUEUE_ADD','c_queue',{text});
  const queued=()=>sentLog.filter(e=>['первое','второе','третье'].some(t=>e.text.startsWith(t)));
  assert.ok(await until(()=>queued().length>=3,40000),'All queued messages sent');await new Promise(r=>setTimeout(r,2500));
  const sent=sentLog.filter(e=>['первое','второе','третье'].some(t=>e.text.startsWith(t)));
  assert.deepEqual(sent.map(e=>e.text.split('\n')[0]),['первое','второе','третье'],'In order, each exactly once across two tabs');
  for(let i=1;i<sent.length;i++){const previous=replyLog.find(r=>r.text===sent[i-1].text);assert.ok(previous&&previous.at<=sent[i].at,'Next message only after the previous task finished');}
  const queue=(await ask('QUEUE_LIST','c_queue')).queue;assert.ok(queue.every(i=>i.state==='sent'));
  // Reload: a paused queue survives and is not sent.
  await ask('QUEUE_PAUSE','c_queue');await ask('QUEUE_ADD','c_queue',{text:'после перезагрузки'});
  for(const p of [t1,t2])p.chrome.runtime.id=undefined;
  const t3=page(CHAT,{url:'https://chatgpt.com/c/queue',reply:true});await new Promise(r=>setTimeout(r,2500));
  assert.equal(sentLog.some(e=>e.text.startsWith('после перезагрузки')),false);
  assert.equal((await ask('QUEUE_LIST','c_queue')).queue.find(i=>i.text==='после перезагрузки').state,'pending');
  t3.chrome.runtime.id=undefined;
  // Delivery failure: the message stays, the queue pauses, nothing is duplicated.
  const t4=page(CHAT,{url:'https://chatgpt.com/c/fail',broken:true});await new Promise(r=>setTimeout(r,500));
  await ask('QUEUE_ADD','c_fail',{text:'не уйдёт'});
  assert.ok(await until(async()=>true));
  assert.ok(await until(()=>{const c=store.lumen_link_conversations_v1?.c_fail;return c?.paused&&c.queue[0]?.state==='failed';},40000),'Failed send pauses and keeps the message');
  assert.equal(store.lumen_link_conversations_v1.c_fail.queue.length,1);
  t4.chrome.runtime.id=undefined;
  // New chat in a new tab: temporary context without project, operations, errors or queue of other chats.
  const fresh=page(CHAT,{url:'https://chatgpt.com/'});await new Promise(r=>setTimeout(r,800));
  const panel=fresh.document.querySelector('[data-gpt-agent-panel]').shadowRoot.textContent;
  assert.match(panel,/Выберите папку/,'No project of another chat');
  assert.doesNotMatch(panel,/Ошибка/);
  const temp=fresh.sessionStorage.getItem('lumen:tmp-conversation');assert.match(temp,/^t_/);
  const snap=await ask('LUMEN_SNAPSHOT',temp);
  assert.equal(snap.conversation.workspaceRoot,null);assert.deepEqual(snap.queue,[]);assert.deepEqual(snap.operations,[]);
  fresh.chrome.runtime.id=undefined;
 }finally{for(const p of pages)p.w.chrome.runtime.id=undefined;await new Promise(r=>setTimeout(r,1500));}
});

test('3: a new chat keeps its own project and queue, and moves them to its permanent id once',async()=>{
 const w=page(CHAT,{url:'https://chatgpt.com/',reply:true});
 try{
  await new Promise(r=>setTimeout(r,500));
  const temp=w.sessionStorage.getItem('lumen:tmp-conversation');
  await w.chrome.runtime.sendMessage({type:'CHOOSE_WORKSPACE',conversation:temp});
  assert.equal(bindings[temp],'C:/fixture-new');
  await ask('QUEUE_ADD',temp,{text:'первый запрос нового чата'});
  assert.ok(await until(()=>sentLog.some(e=>e.text.startsWith('первый запрос нового чата')),20000));
  w.history.replaceState(null,'','/c/brand-new');w.document.querySelector('main').append(w.document.createElement('div'));
  assert.ok(await until(()=>renames.length===1,10000),'Renamed once');
  assert.deepEqual(renames[0],{from:temp,to:'c_brand-new'});
  assert.equal(bindings['c_brand-new'],'C:/fixture-new');assert.equal(bindings[temp],undefined);
  const all=store.lumen_link_conversations_v1;
  assert.equal(all[temp],undefined,'No duplicate temporary context');
  assert.equal(all['c_brand-new'].queue.filter(i=>i.text==='первый запрос нового чата').length,1);
  assert.equal(w.sessionStorage.getItem('lumen:tmp-conversation'),null);
 }finally{w.chrome.runtime.id=undefined;await new Promise(r=>setTimeout(r,1500));}
});

test('5/9/11: switching chats leaves nothing of the previous chat in the panel; queued sends are masked; no tab switching',async()=>{
 store.wmb_settings={...(store.wmb_settings??{}),focusFallback:true};
 const w=page(CHAT,{url:'https://chatgpt.com/c/e2e'});
 try{
  await new Promise(r=>setTimeout(r,800));
  const adapter=w.WMB.findAdapter('chatgpt.com');
  assert.equal(adapter.options.focusFallback,false,'Old focusFallback setting is ignored');
  const panel=w.document.querySelector('[data-gpt-agent-panel]');
  w.history.replaceState(null,'','/c/other-chat');w.document.querySelector('main').replaceChildren(w.document.createElement('section'));
  assert.ok(await until(()=>!/C:\/fixture|fixture$/m.test(panel.shadowRoot.querySelector('.workspace-name')?.textContent??'x')&&!/Действия в этом чате · \d/.test(panel.shadowRoot.textContent),5000),'No project or operations of the previous chat');
  assert.ok(maskedSends.length>0&&maskedSends.every(Boolean),'Every automatic send (results and queued messages) was masked in the composer');
 }finally{w.chrome.runtime.id=undefined;await new Promise(r=>setTimeout(r,1500));}
});

test('3: opening an existing chat never takes over a temporary chat\'s project or queue',async()=>{
 const w=page(CHAT,{url:'https://chatgpt.com/',reply:true});
 try{
  await new Promise(r=>setTimeout(r,500));
  const temp=w.sessionStorage.getItem('lumen:tmp-conversation');
  await w.chrome.runtime.sendMessage({type:'CHOOSE_WORKSPACE',conversation:temp});
  await ask('QUEUE_ADD',temp,{text:'запрос во временном чате'});
  assert.ok(await until(()=>sentLog.some(e=>e.text.startsWith('запрос во временном чате')),20000));
  const before=renames.length;
  // The user opens an existing chat from the sidebar: its transcript is different.
  w.history.replaceState(null,'','/c/existing-chat');
  const main=w.document.querySelector('main');main.replaceChildren();userMessage(w,'старый вопрос','old-1');assistantText(w,'старый ответ','old-2');
  await new Promise(r=>setTimeout(r,2500));
  assert.equal(renames.length,before,'No rename into an existing chat');
  assert.equal(bindings['c_existing-chat'],undefined,'The existing chat keeps having no project');
  assert.equal(store.lumen_link_conversations_v1['c_existing-chat']?.queue?.length??0,0,'and no foreign queue');
 }finally{w.chrome.runtime.id=undefined;await new Promise(r=>setTimeout(r,1500));}
});

test('rendered ChatGPT blocks deliver a synthetic bridge workflow in order',async()=>{
 const preview=await readFile(new URL('tests/panel-preview.html',repo),'utf8');
 const w=page(preview,{url:'https://chatgpt.com/c/rendered?extension=1',stand:true});
 try{
  await until(()=>w.document.querySelector('[data-gpt-agent-panel]'));
  const adapter=w.WMB.findAdapter('chatgpt.com');
  const retired=w.document.createElement('button');retired.hidden=true;retired.dataset.testid='stop-button';
  w.document.querySelector('#composer').append(retired);
  w.fixture.scripts.rendered=[...renderedWorkflow.map(call=>({call})),{text:'FIXTURE COMPLETE'}];
  adapter.markActivity();
  w.fixture.ask('#rendered Проверь синтетический мост и выполни тестовую карточку.');
  // A failure at step one should identify the missing receipt without waiting for the whole workflow.
  const receipts=()=>[...w.document.querySelectorAll('[data-message-author-role="user"] .whitespace-pre-wrap')]
   .map(node=>w.WMB.protocol.classifyUser(node.textContent)).filter(result=>result.kind==='result');
  assert.ok(await until(()=>receipts().length>0,10000),'First MCP_RESULT received by the fake chat');
  assert.ok(await until(()=>[...w.document.querySelectorAll('[data-message-author-role="assistant"] p')]
   .some(node=>node.textContent==='FIXTURE COMPLETE'),60000),'Scripted model continued through the final receipt');
  assert.deepEqual(renderedCalls,renderedWorkflow,'Native mock received each outer tool and its exact arguments once, in order');
  const delivered=receipts();
  assert.deepEqual(delivered.map(r=>[r.server,r.tool,r.status]),renderedWorkflow.map(c=>['gpt_agent',c.name,'ok']));
  delivered.forEach((receipt,index)=>{
   const body=JSON.parse(receipt.body);
   assert.equal(body.ok,true);assert.equal(body.step,index+1);assert.ok(receipt.deliveryId);
  });
  assert.equal(new Set(delivered.map(r=>r.deliveryId)).size,renderedWorkflow.length);
 }finally{w.chrome.runtime.id=undefined;await new Promise(r=>setTimeout(r,1500));}
});
