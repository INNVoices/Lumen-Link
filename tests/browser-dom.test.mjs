import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {markupCases, observeMarkup, liveTurn} from './chatgpt-dom-cases.mjs';
const base=new URL('../vendor/web-mcp-bridge/',import.meta.url);
async function fixture(){
 const dom=new JSDOM('<!doctype html><html><body><main></main><form><textarea id="prompt-textarea"></textarea></form></body></html>',{url:'https://chatgpt.com/c/fixture',runScripts:'outside-only',pretendToBeVisual:true});
 dom.window.chrome={runtime:{id:'fixture',async sendMessage(){return {ok:true};}}};
 for(const file of ['shared/i18n.js','content_scripts/utils.js','content_scripts/mcp_parser.js','content_scripts/prompt_builder.js','content_scripts/tool_catalog.js','content_scripts/agent-protocol.js','content_scripts/lumen-ui.js','content_scripts/ui_widget.js','content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js','content_scripts/work-log.js'])dom.window.eval(await readFile(new URL(file,base),'utf8'));
 return dom;
}
const tools=[{server:'gpt_agent',name:'workspace_info',description:'Project metadata',inputSchema:{type:'object',properties:{}}}];
const wait=(w,ms=200)=>new Promise(r=>w.setTimeout(r,ms));
function message(w,role,text,{id,code=false}={}){const row=w.document.createElement('article');row.dataset.turn=role;const msg=w.document.createElement('div');msg.dataset.messageAuthorRole=role;if(id)msg.dataset.messageId=id;const content=w.document.createElement('div');content.className=role==='user'?'whitespace-pre-wrap':'markdown';if(code){const pre=w.document.createElement('pre');pre.textContent=text;content.append(pre);}else content.textContent=text;msg.append(content);row.append(msg);w.document.querySelector('main').append(row);return {row,msg,content};}
const callJson=(name,args={})=>JSON.stringify({mcp_call:{server:'gpt_agent',name,arguments:args}});
function workLog(w,ops=new Map(),approve=()=>{}){const adapter=w.WMB.findAdapter('chatgpt.com');return new w.WMB.WorkLog({adapter,operations:ops,request(){},approve});}
const logText=w=>[...w.document.querySelectorAll('[data-lumen-log]')].map(h=>h.shadowRoot.textContent).join('\n');
test('Chat DOM: user request readable, context and results folded, call shown as an action, parser unaffected',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  const api=w.WMB,prompt=api.buildSystemPrompt(tools);
  assert.match(prompt,/Локальные инструменты/);assert.match(prompt,/На Agent Bridge ты — INNVoices-GPT/,'The agent knows its bridge name');assert.ok(!prompt.includes('<server>'));assert.ok(!prompt.includes('reply ONLY'));
  w.document.querySelector('textarea').value=prompt;assert.equal(api.hasAgentContext(tools),false,'Composer must not pretend instructions were sent');
  const user=message(w,'user','Проверь код\n\n'+prompt,{id:'u1'});
  const assistant=message(w,'assistant','```json\n'+callJson('workspace_info')+'\n```',{id:'a1',code:true});
  const result=message(w,'user','[MCP_RESULT server="gpt_agent" tool="workspace_info" status="ok"]\n{"root":"fixture"}\n[/MCP_RESULT]',{id:'u2'});
  const answer=message(w,'assistant','Проект называется fixture.',{id:'a2'});
  log=workLog(w);await wait(w);
  assert.equal(api.hasAgentContext(tools),true);
  assert.equal(user.content.hasAttribute('data-lumen-hidden'),true,'Injected context is folded');
  assert.equal(user.msg.querySelector('[data-lumen-context] [data-text]').textContent,'Проверь код','The user request stays readable');
  assert.equal(result.row.hasAttribute('data-lumen-hidden'),true,'Result message written by the extension is not shown as a user message');
  assert.equal(assistant.content.querySelector('pre').hasAttribute('data-lumen-hidden'),true,'Answered call JSON is folded');
  assert.equal(answer.row.hasAttribute('data-lumen-hidden'),false);
  assert.match(logText(w),/Lumen Link/);
  const adapter=api.findAdapter('chatgpt.com');
  assert.equal(api.extractMcpCalls(adapter.getAssistantMessages()[0].textContent)[0].name,'workspace_info','Parser still reads the folded original');
  assert.equal(api.extractMcpCalls('{"mcp_call":{"server":"<server>","name":"<tool>","arguments":{}}}').length,0);
  const before=w.document.querySelectorAll('[data-lumen-log]').length;
  assistant.content.append(w.document.createTextNode(' '));await wait(w);
  assert.equal(w.document.querySelectorAll('[data-lumen-log]').length,before,'No duplicate presentation on DOM changes');
 }finally{log?.destroy();w.close();}
});

test('Ordinary JSON, code and an explained example stay visible and are not operations',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  message(w,'user','Покажи пример конфигурации',{id:'u1'});
  const config=message(w,'assistant','{"name":"demo","port":8080}',{id:'a1',code:true});
  const example=message(w,'assistant','',{id:'a2'});
  const p=w.document.createElement('p');p.textContent='Формат вызова такой:';const pre=w.document.createElement('pre');pre.textContent=callJson('git_push');const tail=w.document.createElement('p');tail.textContent='Здесь server — имя сервера, name — инструмент, arguments — параметры. '.repeat(6);
  example.content.append(p,pre,tail);
  log=workLog(w);await wait(w);
  assert.equal(config.content.querySelector('pre').hasAttribute('data-lumen-hidden'),false);
  assert.equal(pre.hasAttribute('data-lumen-hidden'),false,'An example call without operation or result stays visible');
  assert.equal(w.document.querySelectorAll('[data-lumen-log]').length,0);
  const adapter=w.WMB.findAdapter('chatgpt.com');const last=adapter.messages().at(-1);
  assert.equal(w.WMB.protocol.requestTail(adapter.trailingText(last,pre)),false,'Trailing explanation marks the JSON as an example for core authorization');
 }finally{log?.destroy();w.close();}
});

test('Work log: real operations, grouped reads, errors visible when collapsed, approval uses the same mechanism',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com');const ops=new Map();const answers=[];
  message(w,'user','Найди ошибку\n\n[GPT_AGENT_CONTEXT v=3 tools=x]\n[/GPT_AGENT_CONTEXT]',{id:'u0'});
  const names=[['workspace_read_file',{path:'src/a.ts'}],['workspace_read_file',{path:'src/b.ts'}],['workspace_search',{query:'TODO'}],['run_job',{program:'npm',args:['test']}],['apply_changes',{changeSetId:'x'}]];
  const now=Date.now();
  names.forEach(([name,args],i)=>{
   const a=message(w,'assistant','```json\n'+callJson(name,args)+'\n```',{id:'a'+i,code:true});
   const m=adapter.messages().find(x=>x.messageId==='a'+i);const id=adapter.operationFor(m,i,0,{server:'gpt_agent',name,arguments:args});
   const state=i<3?'done':i===3?'done':'approval';
   ops.set(id,{id,name,args,state,delivery:'delivered',createdAt:now+i,startedAt:now+i,finishedAt:i<4?now+i+500:null,summary:i===3?{exitCode:1,stdout:'',stderr:'1 failing'}:{}});
   if(i<4)message(w,'user',`[MCP_RESULT server="gpt_agent" tool="${name}" status="ok"]\n[GPT_AGENT_DELIVERY:${id}]\n{}\n[/MCP_RESULT]`,{id:'r'+i});
  });
  log=workLog(w,ops,(id,value)=>answers.push([id,value]));await wait(w);
  const hosts=w.document.querySelectorAll('[data-lumen-log]');assert.equal(hosts.length,1,'Call-only turns join one work log');
  const text=logText(w);
  assert.match(text,/Прочитал 2 файла, выполнил 1 поиск/,'Consecutive reads and searches are grouped');
  assert.match(text,/npm test завершилась с ошибкой · exit code 1/,'Command failure shows exit code');
  assert.match(text,/требуется подтверждение/);
  const approve=[...hosts[0].shadowRoot.querySelectorAll('.actions button')].find(b=>b.textContent==='Разрешить');approve.click();
  assert.equal(answers[0][1],true);
  // Finish the approval: the log collapses, the error stays visible.
  for(const op of ops.values())if(op.state==='approval'){op.state='done';op.finishedAt=now+9000;op.summary={files:[{path:'src/a.ts'},{path:'src/b.ts'}]};}
  log.update();await wait(w);
  const collapsed=logText(w);
  assert.match(collapsed,/5 действий/);assert.match(collapsed,/1 ошибка/);assert.match(collapsed,/exit code 1/,'Errors are not lost when collapsed');
  const head=w.document.querySelector('[data-lumen-log]').shadowRoot.querySelector('.head');head.click();await wait(w,50);
  assert.match(logText(w),/Изменил 2 файла/);
 }finally{log?.destroy();w.close();}
});

test('Observer identity: remount and rescan never hand over the same call twice',async()=>{
 const dom=await fixture();const {window:w}=dom;
 try{
  let clock=1000000;w.Date.now=()=>clock;w.WMB.sleep=()=>new Promise(()=>{});
  const adapter=w.WMB.findAdapter('chatgpt.com'),calls=[];const stop=adapter.observeResponses(d=>calls.push(d));
  adapter.markActivity();
  const first=message(w,'assistant','```lumen\n'+callJson('git_status')+'\n```',{id:'msg-1',code:true});
  adapter.rescan();clock+=2000;adapter.rescan();assert.equal(calls.length,1);
  const id=calls[0].id;
  first.row.remove();message(w,'assistant','```lumen\n'+callJson('git_status')+'\n```',{id:'msg-1',code:true});
  adapter.markActivity();clock+=2000;adapter.rescan();clock+=2000;adapter.rescan();
  assert.equal(calls.length,1,'Remounted message keeps its id and is not handed over again');
  message(w,'assistant','```lumen\n'+callJson('git_status')+'\n```',{id:'msg-2',code:true});adapter.markActivity();clock+=2000;adapter.rescan();clock+=2000;adapter.rescan();
  assert.equal(calls.length,2,'The same command in a new message is a new operation');
  assert.notEqual(calls[1].id,id);
  stop();
 }finally{w.close();}
});

test('Panel: accessible controls, mode choice, approval without stealing focus and stop remain usable',async()=>{
 const dom=await fixture();const {window:w}=dom;
 try{
  const actions=[];const widget=new w.WMB.Widget({onBridgeAction:a=>actions.push(a),onSetPermission:(id,p)=>actions.push(p)});
  widget.update({bridge:{online:true,launcherOnline:true},bridgeEnabled:true,toolCount:24,servers:[{name:'gpt-agent',permission:'ask',status:'connected'}]});
  const root=widget.shadow;
  assert.equal(root.querySelector('[aria-expanded]').getAttribute('aria-expanded'),'false'); root.querySelector('button').click();
  assert.match(root.querySelector('[role="status"]').textContent,/Подключён/);
  assert.equal(root.querySelector('select').getAttribute('aria-label'),'Режим выполнения инструментов');
  assert.equal(root.querySelector('select').value,'ask');
  const permission=root.querySelector('select');permission.value='allow';permission.dispatchEvent(new w.Event('change'));assert.deepEqual(actions,['allow']);
  w.document.querySelector('textarea').focus();
  const approval=widget.requestApproval({name:'apply_changes',arguments:{changeSetId:'fixture'}});
  assert.equal(w.document.activeElement,w.document.querySelector('textarea'));
  assert.equal(root.querySelector('[data-focus="approve"]').textContent,'Разрешить');
  root.querySelector('[data-focus="toggle"]').click();assert.equal(await approval,false);assert.equal(actions.at(-1),'stop');
  widget.update({bridge:{online:false,launcherOnline:true},bridgeEnabled:false});
  assert.equal(root.querySelector('[data-focus="toggle"]').textContent,'Запустить');
  root.querySelector('[data-focus="toggle"]').click();assert.equal(actions.at(-1),'start'); widget.destroy();
 }finally{w.close();}
});

test('Observer executes a fresh call across fast new-chat navigation, without replaying history',async()=>{
 const dom=await fixture();const {window:w}=dom;
 try{
  let clock=1000000;w.Date.now=()=>clock;w.WMB.sleep=()=>new Promise(()=>{});
  w.history.replaceState(null,'','/c/previous');
  const adapter=w.WMB.findAdapter('chatgpt.com'),calls=[];
  const stop=adapter.observeResponses(d=>calls.push(d));
  // The route can change twice between observer ticks when New Chat is followed by Send.
  w.history.replaceState(null,'','/');adapter.markActivity();
  w.history.replaceState(null,'','/c/new-conversation');
  const row=w.document.createElement('div');row.dataset.messageAuthorRole='assistant';
  const code=w.document.createElement('pre');code.textContent='lumen\n{"mcp_call":{"server":"gpt_agent","name":"workspace_info","arguments":{}}}';row.append(code);w.document.querySelector('main').append(row);
  adapter.rescan();clock+=2000;adapter.rescan();
  assert.equal(calls.length,1,'The freshly requested call must run instead of becoming historical baseline');
  adapter.rescan();assert.equal(calls.length,1,'DOM rescans must not replay the call');
  w.history.replaceState(null,'','/c/unrelated-history');adapter.lastActivity=0;adapter.rescan();
  clock+=2000;adapter.rescan();assert.equal(calls.length,1,'Old chat content must not run');
  stop();
 }finally{w.close();}
});

test('Observer accepts a delayed reasoning response in a tokenized code viewer',async()=>{
 const dom=await fixture();const {window:w}=dom;
 try{
  let clock=1000000;w.Date.now=()=>clock;w.WMB.sleep=()=>new Promise(()=>{});
  const adapter=w.WMB.findAdapter('chatgpt.com'),calls=[];const stop=adapter.observeResponses(d=>calls.push(d));
  adapter.markActivity();clock+=4*60_000;
  const row=w.document.createElement('div');row.dataset.messageAuthorRole='assistant';
  const viewer=w.document.createElement('div');viewer.className='cm-editor language-lumen';viewer.setAttribute('contenteditable','true');
  for(const token of ['{','"mcp_call"',':{','"server"',':"gpt_agent",','"name"',':"workspace_info",','"arguments"',':{}}}']){const span=w.document.createElement('span');span.textContent=token;viewer.append(span);}
  const editorForm=w.document.createElement('form');editorForm.append(viewer);row.append(editorForm);w.document.querySelector('main').append(row);
  adapter.rescan();clock+=2000;adapter.rescan();assert.equal(calls.length,1,'A response after four minutes must not be silently treated as history');
  const userRow=w.document.createElement('div');userRow.dataset.messageAuthorRole='user';
  const userEditor=w.document.createElement('pre');userEditor.setAttribute('contenteditable','true');userEditor.textContent='{"mcp_call":{"server":"gpt_agent","name":"git_push","arguments":{}}}';userRow.append(userEditor);w.document.querySelector('main').append(userRow);
  clock+=2000;adapter.rescan();assert.equal(calls.length,1,'User-owned editable code must never execute');
  stop();
 }finally{w.close();}
});

test('Panel mounts beside a composer without form and remounts after React replacement',async()=>{
 const dom=await fixture();const w=dom.window;let widget;
 try{
  w.document.body.innerHTML='<main><div id="composer"><div contenteditable="true" id="prompt-textarea"></div><button>Send</button></div></main>';
  widget=new w.WMB.Widget({});assert.equal(widget.host.isConnected,true);assert.equal(widget.host.nextElementSibling.id,'composer');
  w.document.querySelector('main').innerHTML='<div id="replacement"><textarea id="mobile-composer-prompt"></textarea><button>Send</button></div>';
  await new Promise(r=>w.setTimeout(r,50));assert.equal(widget.host.isConnected,true);assert.equal(widget.host.nextElementSibling.id,'replacement');assert.equal(w.document.querySelectorAll('[data-gpt-agent-panel]').length,1);
 }finally{widget?.destroy();w.close();}
});

test('Panel preserves disclosures and input focus across status updates; Escape closes locally',async()=>{
 const dom=await fixture();const w=dom.window;let widget;
 try{
  widget=new w.WMB.Widget({});widget.setOpen(true);
  const details=widget.shadow.querySelector('details');details.open=true;
  const composer=w.document.querySelector('textarea');composer.focus();
  widget.update({bridgeBusy:true});
  assert.equal(widget.shadow.querySelector('details').open,true);
  assert.equal(w.document.activeElement,composer);
  widget.heading.focus();widget.heading.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(widget.open,false);assert.equal(widget.reveal.inert,true);assert.equal(widget.shadow.activeElement,widget.heading);
  widget.heading.click();assert.equal(widget.open,true);assert.equal(widget.shadow.querySelector('details').open,true);
 }finally{widget?.destroy();w.close();}
});

test('Panel derives theme from composer and keeps a focused permission select stable',async()=>{
 const dom=await fixture();const w=dom.window;let widget;
 try{
  const form=w.document.querySelector('form'),input=w.document.querySelector('textarea');
  form.style.cssText='background:rgb(33,33,33);border:1px solid rgba(255,255,255,.15)';input.style.color='rgb(255,255,255)';
  widget=new w.WMB.Widget({onSetPermission(){}});widget.update({servers:[{permission:'ask'}]});widget.setOpen(true);
  assert.equal(widget.host.style.getPropertyValue('--ll-bg'),'rgb(33, 33, 33)');assert.equal(widget.host.style.colorScheme,'dark');
  const select=widget.shadow.querySelector('select');select.focus();widget.update({bridgeBusy:true});
  assert.equal(widget.shadow.querySelector('select'),select,'Polling must not replace an open select');
  select.blur();await Promise.resolve();assert.notEqual(widget.shadow.querySelector('select'),select);
  form.style.cssText='background:rgb(255,255,255)';input.style.color='black';widget.mount();assert.equal(widget.host.style.colorScheme,'light');
 }finally{widget?.destroy();w.close();}
});

test('Panel yields to native composer menus while keeping the status rail visible',async()=>{
 const dom=await fixture();const w=dom.window;let widget;
 try{
  const form=w.document.querySelector('form'),menu=w.document.createElement('button');
  menu.setAttribute('aria-expanded','false');form.append(menu);
  widget=new w.WMB.Widget({});
  widget.host.getBoundingClientRect=()=>({left:100,right:800,top:400,bottom:430,width:700,height:30});
  widget.setOpen(true);
  assert.equal(widget.host.nextElementSibling,form);
  menu.setAttribute('aria-expanded','true');await new Promise(r=>w.setTimeout(r,50));
  assert.equal(widget.panel.classList.contains('suppressed'),true);
  assert.equal(widget.reveal.inert,true);assert.equal(widget.open,true);
  assert.equal(widget.host.style.visibility,'','Native menus must not hide the status rail');
  menu.setAttribute('aria-expanded','false');await new Promise(r=>w.setTimeout(r,50));
  assert.equal(widget.panel.classList.contains('suppressed'),false);
  assert.equal(widget.reveal.inert,false);assert.equal(widget.open,true);
 }finally{widget?.destroy();w.close();}
});

test('Panel limits popover width, dismisses outside clicks and clears on chat navigation',async()=>{
 const dom=await fixture();const w=dom.window;let widget;
 try{
  widget=new w.WMB.Widget({});
  const form=w.document.querySelector('form');
  widget.host.getBoundingClientRect=()=>({left:100,right:800,top:400,bottom:430,width:700,height:30});
  form.getBoundingClientRect=()=>({left:100,right:800,top:440,bottom:490,width:700,height:50});
  widget.setOpen(true);widget.layoutAtComposer(form);
  assert.equal(widget.host.style.getPropertyValue('--ll-popover-width'),'420px');
  assert.equal(widget.panel.classList.contains('suppressed'),false);
  w.document.querySelector('main').dispatchEvent(new w.Event('pointerdown',{bubbles:true,composed:true}));
  assert.equal(widget.open,false,'Clicking outside should dismiss Lumen, not ChatGPT');
  widget.setOpen(true);w.history.replaceState(null,'','/c/other');widget.mount();
  assert.equal(widget.open,false,'Navigation must close the previous chat popup');
 }finally{widget?.destroy();w.close();}
});

test('Panel skips hidden old composers and stays outside a horizontal composer row',async()=>{
 const dom=await fixture();const w=dom.window;let widget;
 try{
  w.document.body.innerHTML='<div style="display:none"><form><textarea id="prompt-textarea"></textarea></form></div><main><div id="row" style="display:flex;flex-direction:row"><form id="active"><textarea id="mobile-composer-prompt"></textarea></form><button>Other</button></div></main>';
  widget=new w.WMB.Widget({});assert.equal(widget.composer.id,'active');assert.equal(widget.host.nextElementSibling.id,'row');
  widget.destroy();widget=null;assert.equal(w.document.querySelectorAll('[data-gpt-agent-panel]').length,0);
 }finally{widget?.destroy();w.close();}
});

test('Long conversation: one streaming message re-parses only that message; own DOM changes do not wake the observer',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  for(let i=0;i<300;i++){message(w,'user','Вопрос '+i,{id:'u'+i});message(w,'assistant','Ответ '+i+' '.repeat(10)+'текст',{id:'a'+i});}
  const adapter=w.WMB.findAdapter('chatgpt.com');let parsed=0;const original=adapter.callBlocks.bind(adapter);adapter.callBlocks=m=>{parsed++;return original(m);};
  log=workLog(w);await wait(w,250);
  assert.equal(parsed,300,'Initial pass parses every assistant message once');
  parsed=0;const last=w.document.querySelectorAll('[data-message-author-role="assistant"]')[299];
  last.firstChild.append(w.document.createTextNode(' ещё текст'));await wait(w,250);
  assert.ok(parsed<=1,`Only the changed message is parsed again (parsed ${parsed})`);
  let wakes=0;const stop=adapter.watch(()=>wakes++);
  const own=w.document.createElement('div');own.setAttribute('data-lumen-owned','');last.append(own);own.textContent='x';await wait(w,20);
  assert.equal(wakes,0,'Extension-owned nodes never trigger a rescan');stop();
 }finally{log?.destroy();w.close();}
});

// Everything a person can see in the transcript (light DOM outside folded nodes; the work log is checked apart).
function visibleText(w){
 const walker=w.document.createTreeWalker(w.document.querySelector('main'),w.NodeFilter.SHOW_TEXT);let out='';
 for(let n=walker.nextNode();n;n=walker.nextNode()){const p=n.parentElement;if(p.closest('[data-lumen-hidden],style,script'))continue;out+=n.nodeValue+'\n';}
 return out;
}
const PROTOCOL=/GPT_AGENT_CONTEXT|MCP_RESULT|GPT_AGENT_DELIVERY|mcp_call|\[WMB\]|Продолжи исходную задачу|Локальные инструменты GPT-Agent/;
const tick=()=>new Promise(r=>setTimeout(r,0));
test('Transport never visible: injection, re-injection, streaming call, sequence, errors, redelivery, remount, reload',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com');const ops=new Map();let streaming=false;adapter.isStreaming=()=>streaming;adapter.lastActivity=Date.now();
  log=workLog(w,ops);
  const clean=label=>{const text=visibleText(w);assert.doesNotMatch(text,PROTOCOL,`${label}: transport visible:\n${text.slice(0,400)}`);};
  const context='\n\n'+w.WMB.buildSystemPrompt(tools);
  // 1. First message with injected context: request shown once, context folded before any paint.
  message(w,'user','Проверь проект'+context,{id:'u1'});await tick();clean('injection');
  assert.equal((visibleText(w).match(/Проверь проект/g)??[]).length,1,'The request is shown once');
  // 2. Streaming a call: every intermediate frame stays clean; prose before it stays visible.
  streaming=true;const a1=message(w,'assistant','',{id:'a1'});const p=w.document.createElement('p');p.textContent='Начну с проверки.';a1.content.append(p);
  const pre=w.document.createElement('pre');a1.content.append(pre);await tick();
  const json=callJson('workspace_read_file',{path:'src/a.ts'});
  for(const part of ['lumen\n',...json.match(/.{1,3}/g)]){pre.append(w.document.createTextNode(part));await tick();clean('streaming frame "'+pre.textContent.slice(-12)+'"');}
  assert.match(visibleText(w),/Начну с проверки/);
  streaming=false;adapter.lastActivity=Date.now();await tick();clean('after streaming, before the operation is registered');
  const m1=adapter.messages().find(m=>m.messageId==='a1');const id1=adapter.operationFor(m1,0,0,{server:'gpt_agent',name:'workspace_read_file',arguments:{path:'src/a.ts'}});
  ops.set(id1,{id:id1,name:'workspace_read_file',args:{path:'src/a.ts'},state:'running',createdAt:Date.now(),startedAt:Date.now()});log.update();await wait(w);clean('running');
  ops.get(id1).state='done';ops.get(id1).finishedAt=Date.now();
  // 3. Result with delivery marker, continuation line, service note and an attachment chip.
  const r1=message(w,'user',`[MCP_RESULT server="gpt_agent" tool="workspace_read_file" status="ok"]\n[GPT_AGENT_DELIVERY:${id1}]\n{"content":"x"}\n[/MCP_RESULT]\n[WMB] This call is identical to the previous one.\nПродолжи исходную задачу по фактическому результату.`,{id:'r1'});
  const chip=w.document.createElement('div');chip.textContent='workspace_read_file_full.txt';r1.msg.append(chip);await tick();clean('result');
  assert.doesNotMatch(visibleText(w),/_full\.txt/,'Service attachments are part of the folded result message');
  // 4. Call-only sequence, a failing command and a redelivered result.
  for(const [i,name,args] of [[2,'git_status',{}],[3,'run_job',{program:'npm',args:['test']}]]){
   message(w,'assistant','```lumen\n'+callJson(name,args)+'\n```',{id:'a'+i,code:true});await tick();clean('call '+name);
   const m=adapter.messages().find(x=>x.messageId==='a'+i);const id=adapter.operationFor(m,i-1,0,{server:'gpt_agent',name,arguments:args});
   ops.set(id,{id,name,args,state:i===3?'error':'done',createdAt:Date.now(),startedAt:Date.now(),finishedAt:Date.now(),summary:i===3?{exitCode:1,stderr:'1 failing'}:{}});
   const body=`[MCP_RESULT server="gpt_agent" tool="${name}" status="${i===3?'error':'ok'}"]\n[GPT_AGENT_DELIVERY:${id}]\n{}\n[/MCP_RESULT]`;
   message(w,'user',body,{id:'r'+i});await tick();clean('result '+name);
   if(i===3){message(w,'user',body,{id:'r'+i+'b'});await tick();clean('redelivery');}
  }
  log.update();await wait(w);
  assert.match(logText(w),/exit code 1/,'The failure is in the work log');
  // 5. Re-injection in a later request, a format-error notice, and the final answer.
  message(w,'user','Теперь исправь'+context,{id:'u2'});await tick();clean('re-injection');
  message(w,'assistant','Готово: исправлено и проверено.',{id:'a9'});await tick();clean('answer');
  message(w,'user',w.WMB.formatCallError('{"mcp_call": broken'),{id:'r9'});await tick();clean('format error notice');
  // 6. Disclosure shows the operation / context, not the whole user message.
  const chipHost=w.document.querySelector('[data-lumen-context] div:last-child');const button=chipHost.shadowRoot.querySelector('button');button.click();
  const raw=chipHost.shadowRoot.querySelector('pre');assert.equal(raw.hidden,false);assert.match(raw.textContent,/GPT_AGENT_CONTEXT/);assert.doesNotMatch(raw.textContent,/Проверь проект/);
  button.click();assert.equal(raw.hidden,true);
  // 7. React remount of the whole transcript and a page reload keep everything folded.
  const main=w.document.querySelector('main');const html=main.innerHTML.replace(/ data-lumen-hidden=""/g,'');main.innerHTML='';await tick();main.innerHTML=html;
  for(const n of main.querySelectorAll('[data-lumen-owned]'))n.remove();await tick();clean('remount');
  log.destroy();log=workLog(w,ops);await wait(w);clean('reload');
  assert.equal(w.document.querySelectorAll('[data-lumen-context]').length,2,'One request copy per injected message, no duplicates');
 }finally{log?.destroy();w.close();}
});

test('2: only a ```lumen block that ends the message is a request; JSON shown to the user never is',async()=>{
 const dom=await fixture();const {window:w}=dom;
 try{
  let clock=1000000;w.Date.now=()=>clock;w.WMB.sleep=()=>new Promise(()=>{});
  const adapter=w.WMB.findAdapter('chatgpt.com'),seen=[],done=[];const stop=adapter.observeResponses(d=>seen.push(d),{onDone:d=>done.push(d)});
  const ask=async(text,id)=>{adapter.markActivity();message(w,'assistant',text,{id,code:true});clock+=2000;adapter.rescan();clock+=2000;adapter.rescan();return seen.at(-1);};
  assert.equal(await ask('```json\n'+callJson('git_push')+'\n```','m1'),undefined,'```json is data: no call');
  assert.equal(done.length,1,'and it ends the reply through onDone, so the queue is not blocked');
  assert.equal((await ask('```lumen\n'+callJson('git_status')+'\n```','m2')).request,true);
  const m3=message(w,'assistant','',{id:'m3'});const pre=w.document.createElement('pre');pre.textContent='```lumen\n'+callJson('git_log')+'\n```';const p=w.document.createElement('p');p.textContent='Вот так выглядит запрос.';m3.content.append(pre,p);
  adapter.markActivity();clock+=2000;adapter.rescan();clock+=2000;adapter.rescan();
  assert.equal(seen.length,1,'Text after the block makes it an example');assert.equal(done.length,2);
  stop();
 }finally{w.close();}
});

test('9: a remounted or edited request leaves exactly one readable copy and no folded leftovers',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  const u=message(w,'user','Сделай\n\n[GPT_AGENT_CONTEXT v=4 tools=x]\nслужебное\n[/GPT_AGENT_CONTEXT]',{id:'u1'});
  log=workLog(w);await wait(w);
  const replacement=w.document.createElement('div');replacement.className='whitespace-pre-wrap';replacement.textContent=u.content.textContent;
  u.content.replaceWith(replacement);await wait(w);
  assert.equal(u.msg.querySelectorAll('[data-lumen-context]').length,1,'One copy after remount');
  assert.equal(u.msg.querySelector('[data-lumen-context]').nextElementSibling,replacement);
  replacement.textContent='Сделай по-другому';await wait(w);
  assert.equal(u.msg.querySelectorAll('[data-lumen-context]').length,0,'Edited message without context has no copy');
  assert.equal(replacement.hasAttribute('data-lumen-hidden'),false,'and its own text is visible');
 }finally{log?.destroy();w.close();}
});

test('10: an error inside batch_read is visible in the collapsed history',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com'),ops=new Map();
  message(w,'user','Прочитай\n\n[GPT_AGENT_CONTEXT v=4 tools=x]\n[/GPT_AGENT_CONTEXT]',{id:'u0'});
  const args={calls:[{callId:'a',name:'workspace_read_file',arguments:{path:'a.ts'}},{callId:'b',name:'workspace_read_file',arguments:{path:'missing.ts'}}]};
  message(w,'assistant','```lumen\n'+callJson('batch_read',args)+'\n```',{id:'b1',code:true});
  const m=adapter.messages().find(x=>x.messageId==='b1');const id=adapter.operationFor(m,0,0,{server:'gpt_agent',name:'batch_read',arguments:args});
  const {summarize}=await import(new URL('../vendor/web-mcp-bridge/background/operation-store.js',import.meta.url).href);
  const summary=summarize('batch_read',{content:[{type:'text',text:JSON.stringify({results:[{callId:'a',name:'workspace_read_file',status:'ok',result:{}},{callId:'b',name:'workspace_read_file',status:'error',error:'File not found'}]})}]});
  ops.set(id,{id,name:'batch_read',args,state:'done',delivery:'delivered',createdAt:1,startedAt:1,finishedAt:2,summary});
  message(w,'user',`[MCP_RESULT server="gpt_agent" tool="batch_read" status="ok"]\n[GPT_AGENT_DELIVERY:${id}]\n{}\n[/MCP_RESULT]`,{id:'r1'});
  message(w,'assistant','Готово.',{id:'b2'});
  log=workLog(w,ops);await wait(w);
  const text=logText(w);
  assert.match(text,/1 ошибка/);assert.match(text,/ошибок: 1 из 2/,'The failed sub-call is visible while collapsed');
 }finally{log?.destroy();w.close();}
});

test('5: the injected context is folded without relying on the whitespace-pre-wrap class',async()=>{
 const dom=await fixture();const {window:w}=dom;let log;
 try{
  const row=w.document.createElement('article');row.dataset.turn='user';const msg=w.document.createElement('div');msg.dataset.messageAuthorRole='user';msg.dataset.messageId='u-x';
  const bubble=w.document.createElement('div');bubble.className='bubble-v2';const text=w.document.createElement('div');text.className='text-v2';text.textContent='Новый запрос\n\n[GPT_AGENT_CONTEXT v=4 tools=x]\nслужебное\n[/GPT_AGENT_CONTEXT]';
  const actions=w.document.createElement('button');actions.textContent='Copy';bubble.append(text);msg.append(bubble,actions);row.append(msg);w.document.querySelector('main').append(row);
  log=workLog(w);await wait(w);
  assert.equal(text.hasAttribute('data-lumen-hidden'),true);assert.equal(msg.querySelector('[data-lumen-context] [data-text]').textContent,'Новый запрос');
  assert.doesNotMatch(visibleText(w),/GPT_AGENT_CONTEXT/);
 }finally{log?.destroy();w.close();}
});

for (const spec of markupCases) {
 test('Rendered ChatGPT reply: ' + spec.name, async () => {
  const {window} = await fixture();
  try {
   assert.deepEqual(observeMarkup(window, spec), {
    streaming: Boolean(spec.generating), idle: true, outcome: spec.outcome,
   });
  } finally { window.close(); }
 });
}

test('Current ChatGPT markup without author-role: messages, ids, rows, user text and context marker', async () => {
 const {window: w} = await fixture();
 try {
  const adapter = w.WMB.findAdapter('chatgpt.com');
  w.document.querySelector('main').innerHTML = liveTurn('<p>Ответ.</p>');
  const messages = adapter.messages();
  assert.equal(JSON.stringify(messages.map(m => [m.role, m.messageId])), JSON.stringify([['user', 'u1'], ['assistant', 'a1']]));
  assert.equal(messages[0].el.hasAttribute('data-user-message-bubble'), true);
  assert.equal(messages[1].el.getAttribute('data-response-body'), 'a1');
  // Each row holds exactly one message and its own sr-only heading, never the shared user+assistant turn.
  assert.equal(messages[0].turn.querySelector(':scope > h4').dataset.conversationRole, 'user');
  assert.equal(messages[1].turn.querySelector(':scope > h4').dataset.conversationRole, 'assistant');
  assert.equal(messages[0].turn.contains(messages[1].el), false);
  assert.equal(adapter.userContent(messages[0]).textContent, 'Проверь мост.');
  assert.equal(adapter.isStreaming(), false);
  assert.equal(w.WMB.hasAgentContext(tools), false);
  messages[0].el.firstElementChild.textContent = w.WMB.contextMarker(tools) + ' Проверь мост.';
  assert.equal(w.WMB.hasAgentContext(tools), true);
  w.document.querySelector('[data-talvt-turn-state]').setAttribute('data-talvt-turn-state', 'streaming');
  assert.equal(adapter.isStreaming(), true);
 } finally { w.close(); }
});

test('Current ChatGPT markup: navigation copy, a thinking turn and the plain Russian stop control', async () => {
 const {window: w} = await fixture();
 try {
  const adapter = w.WMB.findAdapter('chatgpt.com');
  const main = w.document.querySelector('main');
  // The thread navigation keeps a hidden copy of the first request outside every turn (live page, 2026-12-07).
  main.innerHTML = '<div data-thread-user-message-navigation-content="true"><div><div data-user-message-bubble="true">Проверь мост.</div></div></div>' +
   liveTurn('<p>Ответ.</p>');
  assert.equal(JSON.stringify(adapter.messages().map(m => [m.role, m.messageId])), JSON.stringify([['user', 'u1'], ['assistant', 'a1']]));
  assert.equal(adapter.isStreaming(), false);
  // A new turn that only holds the request while the model is still thinking: no reply body yet.
  main.insertAdjacentHTML('beforeend', '<div data-turn-key="t2"><div data-talvt-turn-state="in_progress"><div data-spacing="activity"><div>' +
   '<h4 data-conversation-role="user">Вы сказали:</h4><div data-accepted-prompt-id="u2"><div data-user-message-bubble="true">Дальше.</div></div></div></div></div></div>');
  assert.equal(adapter.isStreaming(), true);
  main.querySelector('[data-turn-key="t2"] [data-talvt-turn-state]').setAttribute('data-talvt-turn-state', 'complete');
  assert.equal(adapter.isStreaming(), false);
  w.document.querySelector('form').insertAdjacentHTML('beforeend', '<button type="button" aria-label="Остановить">■</button>');
  assert.equal(adapter.isStreaming(), true);
 } finally { w.close(); }
});

test('A client-side local-chatgpt id is still the temporary chat; the server id is the saved one', async () => {
 const {window: w} = await fixture();
 try {
  const adapter = w.WMB.findAdapter('chatgpt.com');
  w.history.pushState({}, '', '/c/local-chatgpt%3Aa4707f9b-7ae1-4bb2-ae88-a78071dae295');
  assert.equal(adapter.conversationId(), null);
  w.history.pushState({}, '', '/c/6b160a97-92bc-83ed-8500-ac92ebcac3be');
  assert.equal(adapter.conversationId(), '6b160a97-92bc-83ed-8500-ac92ebcac3be');
 } finally { w.close(); }
});

test('Grouped current turns fold their native action rows across remounts and keep prose actions usable', async () => {
 const {window: w} = await fixture();
 let log;
 try {
  const main = w.document.querySelector('main');
  const result = '[MCP_RESULT server="gpt_agent" tool="workspace_info" status="ok"]\n{}\n[/MCP_RESULT]';
  const code = '<pre><code class="language-lumen">' + callJson('workspace_info') + '</code></pre>';
  const addTurn = (index, body, user) => {
   main.insertAdjacentHTML('beforeend', liveTurn(body).replaceAll('a1', 'a'+index).replaceAll('u1','u'+index).replaceAll('t1','t'+index));
   const turn = main.lastElementChild;
   turn.querySelector('[data-user-message-bubble] [data-search-result-target]').textContent = user;
   const response = turn.querySelector('[data-chatgpt-assistant-response]');
   const actions = w.document.createElement('div');
   actions.innerHTML = index === 3
    ? '<div><button aria-label="Копировать"></button><button aria-label="Плохой ответ"></button></div>'
    : '<div><button data-testid="copy-turn-action-button">Copy</button><button>Like</button></div>';
   // Both placements occur outside the response node. A turn can own both a user and an assistant.
   (index === 2 ? response.parentElement : response).after(actions);
   return {response, actions};
  };
  const a1 = addTurn(1, code, 'Запусти три чтения');
  const a2 = addTurn(2, code, result);
  const a3 = addTurn(3, code, result);
  const a4 = addTurn(4, '<p>Готово.</p>', result);
  const visible = node => !node.closest('[data-lumen-hidden]');
  log = workLog(w);
  await tick();
  assert.equal(main.querySelectorAll('[data-lumen-log]').length, 1);
  assert.deepEqual([a1,a2,a3,a4].map(({actions})=>visible(actions)), [true,false,false,true]);
  assert.equal(visible(a4.response), true);
  // React replaces an action bar and edits the prior tool-only answer during one mutation delivery.
  const replacement = a2.actions.cloneNode(true);
  a2.actions.replaceWith(replacement);
  const body = a3.response.querySelector('[data-dil-response]');
  body.insertAdjacentHTML('afterbegin', '<p>Промежуточный вывод.</p>');
  await tick();
  assert.equal(visible(replacement), false);
  assert.equal(visible(body.querySelector('p')), true);
  assert.equal(visible(a3.actions), true);
  assert.equal(main.querySelectorAll('[data-lumen-log]').length, 2);
  log.destroy(); log = null;
  assert.equal(main.querySelectorAll('[data-lumen-hidden]').length, 0);
 } finally { log?.destroy(); w.close(); }
});

test('Current and author-role messages can coexist while a conversation is remounting', async () => {
 const {window: w} = await fixture();
 try {
  const main = w.document.querySelector('main');
  message(w, 'assistant', 'Старый ответ.', {id:'old'});
  main.insertAdjacentHTML('beforeend', liveTurn('<p>Новый ответ.</p>'));
  const adapter = w.WMB.findAdapter('chatgpt.com');
  assert.deepEqual(Array.from(adapter.messages(), m => m.messageId), ['old', 'u1', 'a1']);
 } finally { w.close(); }
});

test('Grouping preserves an attachment or an unconfirmed example beside an answered call', async () => {
 const {window: w} = await fixture();
 let log;
 try {
  const result = '[MCP_RESULT server="gpt_agent" tool="workspace_info" status="ok"]\n{}\n[/MCP_RESULT]';
  for (let i = 0; i < 3; i++) {
   const {content} = message(w, 'assistant', callJson('workspace_info'), {id:'a'+i,code:true});
   if (i === 1) content.insertAdjacentHTML('afterbegin', '<img alt="Снимок результата">');
   if (i === 2) {
    const example = w.document.createElement('pre');
    example.textContent = callJson('git_status');
    content.prepend(example);
   }
   message(w, 'user', result, {id:'r'+i});
  }
  log = workLog(w);
  await tick();
  assert.equal(w.document.querySelector('img').closest('[data-lumen-hidden]'), null);
  assert.equal(w.document.querySelector('[data-message-id="a2"] pre').closest('[data-lumen-hidden]'), null);
  assert.equal(w.document.querySelectorAll('[data-lumen-log]').length, 3);
 } finally { log?.destroy(); w.close(); }
});

test('a 19-second conversation interval shows the measured work and the gap between calls',async()=>{
 const dom=await fixture();const w=dom.window;let log;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com'),ops=new Map(),start=1_000_000;
  for(const [i,name,created,running,finished] of [[0,'prepare_patch',0,10,114],[1,'apply_changes',18997,18997,19000]]){
   const {msg}=message(w,'assistant',callJson(name),{code:true,id:'clock'+i});
   const turn=adapter.messages().find(m=>m.el===msg);
   const id=adapter.operationFor(turn,i,0,{server:'gpt_agent',name,arguments:{}});
   ops.set(id,{id,name,state:'done',createdAt:start+created,startedAt:start+running,finishedAt:start+finished,
    deliveredAt:start+finished+24,delivery:'delivered'});
   message(w,'user','[MCP_RESULT server="gpt_agent" tool="'+name+'" status="ok"]\n[GPT_AGENT_DELIVERY:'+id+']\n{}\n[/MCP_RESULT]',{id:'r'+i});
  }
  log=workLog(w,ops);log.render();
  const shadow=w.document.querySelector('[data-lumen-log]').shadowRoot;
  assert.match(shadow.querySelector('.head').textContent,/2 действия · выполнение 107 мс/);
  shadow.querySelector('.head').click();
  assert.deepEqual([...shadow.querySelectorAll('[data-elapsed]')].map(el=>el.textContent),['104 мс','3 мс']);
  assert.match(shadow.textContent,/последнего результата 19 с · между вызовами 18,9 с/);
  const row=shadow.querySelector('.row');row.open=true;await wait(w,20);
  const technical=row.querySelector('.body details');technical.open=true;await wait(w,20);
  assert.deepEqual(JSON.parse(technical.querySelector('pre').textContent).timingMs,{beforeStart:10,execution:104,untilDeliveryConfirmed:24});
  // A restored transcript without stored timestamps provides no execution duration.
  ops.clear();log.render();assert.doesNotMatch(shadow.querySelector('.head').textContent,/выполнение|мс/);
 }finally{log?.destroy();w.close();}
});


test('Current ChatGPT tool-only turns fold native action bars outside the turn wrapper and recover after remount', async () => {
 const {window:w}=await fixture();let log;
 try{
  const main=w.document.querySelector('main');
  const result='[MCP_RESULT server="gpt_agent" tool="workspace_info" status="ok"]\n{}\n[/MCP_RESULT]';
  const code='<pre><code class="language-lumen">'+callJson('workspace_info')+'</code></pre>';
  const addTurn=(index,body,userText,barCount=0,inside=false)=>{
   main.insertAdjacentHTML('beforeend',liveTurn(body).replaceAll('a1','a'+index).replaceAll('u1','u'+index).replaceAll('t1','t'+index));
   const turn=main.lastElementChild;
   turn.querySelector('[data-user-message-bubble] [data-search-result-target]').textContent=userText;
   const response=turn.querySelector('[data-chatgpt-assistant-response]');
   const bars=[];
   for(let i=0;i<barCount;i++){
    const bar=w.document.createElement('div');
    bar.innerHTML='<button data-testid="copy-turn-action-button">Copy</button><button data-testid="good-response-turn-action-button">Good response</button>';
    if(inside)response.after(bar);else turn.after(bar);
    bars.push(bar);
   }
   return {turn,response,bars};
  };
  const first=addTurn(1,code,'Запусти проверку',1,true);
  const toolOnly=addTurn(2,code,result,2,false);
  const final=addTurn(3,'<p>Проверка завершена.</p>',result,1,false);
  log=workLog(w);await wait(w,250);
  const visible=node=>!node.closest('[data-lumen-hidden]');
  assert.equal(visible(first.bars[0]),true,'The first tool response keeps its native actions as before');
  assert.deepEqual(toolOnly.bars.map(visible),[false,false],'External and duplicate action bars for a folded tool-only response are hidden');
  assert.equal(visible(final.bars[0]),true,'A final prose response keeps its native actions');
  assert.equal(main.querySelectorAll('[data-lumen-log]').length,1);
  assert.equal(main.querySelector('[data-lumen-log]').closest('[data-lumen-hidden]'),null,'The Lumen work log remains visible');

  const replacementBars=toolOnly.bars.map(bar=>bar.cloneNode(true));
  for(const bar of toolOnly.bars)bar.remove();
  for(const bar of replacementBars)toolOnly.turn.after(bar);
  await wait(w,250);
  assert.deepEqual(replacementBars.map(visible),[false,false],'Replacement action bars are folded after a React-style remount');

  const temp=w.document.createElement('div');
  temp.innerHTML=liveTurn(code).replaceAll('a1','a2').replaceAll('u1','u2').replaceAll('t1','t2');
  const replacementTurn=temp.firstElementChild;
  replacementTurn.querySelector('[data-user-message-bubble] [data-search-result-target]').textContent=result;
  toolOnly.turn.replaceWith(replacementTurn);
  for(const bar of replacementBars)bar.remove();
  const remountedBars=replacementBars.map(bar=>bar.cloneNode(true));
  for(const bar of remountedBars)replacementTurn.after(bar);
  await wait(w,250);
  assert.deepEqual(remountedBars.map(visible),[false,false],'Action bars remain folded when the whole turn is replaced');
  assert.equal(main.querySelectorAll('[data-lumen-log]').length,1,'Remount does not duplicate the Lumen work-log host');
 }finally{log?.destroy();w.close();}
});

test('Work log folds stale action rows when React briefly mounts two copies of the same current message', async () => {
 const {window:w}=await fixture();let log;
 try{
  const main=w.document.querySelector('main');
  const code='<pre><code class="language-lumen">'+callJson('workspace_info')+'</code></pre>';
  const markup=liveTurn(code);
  main.insertAdjacentHTML('beforeend',markup);
  const staleTurn=main.lastElementChild;
  const staleActions=w.document.createElement('div');
  staleActions.innerHTML='<button data-testid="copy-turn-action-button">Copy</button><button data-testid="good-response-turn-action-button">Good response</button>';
  staleTurn.after(staleActions);
  main.insertAdjacentHTML('beforeend',markup);
  const currentTurn=main.lastElementChild;
  const currentActions=w.document.createElement('div');
  currentActions.innerHTML='<button data-testid="copy-turn-action-button">Copy</button><button data-testid="good-response-turn-action-button">Good response</button>';
  currentTurn.after(currentActions);

  const adapter=w.WMB.findAdapter('chatgpt.com');
  adapter.markActivity();
  log=workLog(w);await wait(w,250);
  const visible=node=>!node.closest('[data-lumen-hidden]');
  assert.equal(visible(staleActions),false,'The stale duplicate turn and its toolbar are folded');
  assert.equal(visible(currentActions),true,'The current tool response remains the canonical visible action');
  assert.equal(main.querySelectorAll('[data-lumen-log]').length,1,'Overlapping copies do not create or move duplicate work-log hosts');
 }finally{log?.destroy();w.close();}
});
