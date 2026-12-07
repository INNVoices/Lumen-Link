import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';
import {JSDOM} from 'jsdom';
const root=new URL('../vendor/web-mcp-bridge/',import.meta.url);
async function dom(){const d=new JSDOM('<main></main><form><textarea id="prompt-textarea"></textarea></form>',{url:'https://chatgpt.com/c/test',runScripts:'outside-only'});d.window.chrome={runtime:{id:'fixture'}};for(const file of ['shared/i18n.js','content_scripts/utils.js','content_scripts/prompt_builder.js','content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js'])d.window.eval(await readFile(new URL(file,root),'utf8'));return d;}
test('schema fingerprint changes for parameters and is stable for object key order',async()=>{const d=await dom();try{const sig=d.window.WMB.toolsSignature;const a=[{server:'g',name:'run',inputSchema:{type:'object',properties:{x:{type:'string'}}}}];const b=[{server:'g',name:'run',inputSchema:{properties:{x:{type:'string'}},type:'object'}}];assert.equal(sig(a),sig(b));b[0].inputSchema.properties.y={type:'number'};assert.notEqual(sig(a),sig(b));}finally{d.window.close();}});
test('result delivery never overwrites or auto-submits a user draft',async()=>{const d=await dom();try{const w=d.window,a=w.WMB.findAdapter('chatgpt.com');const composer=w.document.querySelector('textarea');composer.value='user unfinished draft';let submissions=0;a.submit=async()=>{submissions++;return true;};const r=await a.sendToolResult('service result');assert.equal(r.deferred,true);assert.equal(composer.value,'user unfinished draft');assert.equal(submissions,0);}finally{d.window.close();}});
const source=(await readFile(new URL('content_scripts/core_bridge.js',root),'utf8')).replace(/\r\n/g,'\n');
function actual(name,context){const start=source.indexOf('  async function '+name+'(');const end=source.indexOf('\n  }\n',start)+5;assert.ok(start>=0&&end>start);return vm.runInNewContext('('+source.slice(start,end).trim()+')',context);}
test('repeated status queries always execute afresh beyond the former four-call cache',async()=>{
 let executions=0;const received=[];const srv={id:'s',slug:'g',permission:'allow'};
 const c={currentConversation:()=> 'c_a',uiFor:()=>({log(){},setActivity(){}}),send:async()=>({ok:true,created:true,op:{id:'op_fixture'}}),authorize:()=>null,mirror(){},updateOp:async()=>({ok:true}),pageId:'page',workLog:null,reconcileOutbox:async()=>{},state:{settings:{bridgeEnabled:true},servers:[srv]},callSeq:1,deliveryContext:()=>({chat:'c'}),recentCalls:new Map(),REPEAT_WINDOW_MS:900000,
 WMB:{hash:()=> 'same',t:()=>'',catalog:null},resolveCall:async()=>({srv,tool:{}}),widget:{log(){},setActivity(){}},callWithRetry:async()=>({ok:true,result:{content:[{type:'text',text:String(++executions)}]}}),
 guarded:async p=>p,deliver:async(s,call,result)=>{received.push(result.raw.content[0].text);return {ok:true,message:'result'};},DELIVER_TIMEOUT_MS:1000,superviseDelivery:async()=>{}};
 const call=actual('handleCall',c);for(let i=0;i<7;i++)await call({seq:1,call:{server:'g',name:'git_status',arguments:{}}});assert.equal(executions,7);assert.deepEqual(received,['1','2','3','4','5','6','7']);
});
test('outbox drain only delivers the original chat/workspace/user turn',async()=>{
 const current={chat:'one',workspace:'project',turn:'current'},delivered=[];
 const good={id:'good',context:current,state:'ready',payload:{srv:{slug:'g'},call:{name:'git_status'},result:{text:'result'}}};
 const entries=[{...good,id:'other-chat',context:{...current,chat:'two'}},{...good,id:'other-workspace',context:{...current,workspace:'other'}},{...good,id:'old-turn',context:{...current,turn:'older'}},good];
 const c={currentConversation:()=> 'c_a',uiFor:()=>({log(){},setActivity(){}}),drainingOutbox:false,state:{settings:{bridgeEnabled:true}},send:async()=>({entries}),deliveryContext:()=>current,deliverySeen:()=>false,sameDeliveryContext:value=>JSON.stringify(value)===JSON.stringify(current),widget:{log(){}},adapter:{getComposer:()=>({}),isStreaming:()=>false},WMB:{dom:{getText:()=>''}},deliver:async(s,call,result,entry)=>{delivered.push(entry.id);return {ok:true};},flushOwnTransport:async()=>false};
 await actual('drainOutbox',c)();assert.deepEqual(delivered,['good']);
});

test('visible receipts clear legacy backlog after workspace changes without replay',async()=>{
 const ack=[];
 const entries=[{id:'visible',context:{chat:'same',workspace:'old'}},{id:'unseen',context:{chat:'same'}},{id:'other',context:{chat:'other'}}];
 const c={currentConversation:()=> 'c_a',uiFor:()=>({log(){},setActivity(){}}),send:async msg=>{if(msg.type==='PENDING_RESULTS')return {ok:true,entries};ack.push(msg.id);return {ok:true};},deliveryContext:()=>({chat:'same',workspace:'new'}),deliverySeen:id=>id!=='unseen',widget:{clearDeliveryError(){}}};
 await actual('reconcileOutbox',c)();assert.deepEqual(ack,['visible']);
});

test('a known operation is never executed again, even when the page hands it over again',async()=>{
 let executions=0;const srv={id:'s',slug:'g',permission:'allow'};
 const c={currentConversation:()=> 'c_a',uiFor:()=>({log(){},setActivity(){}}),send:async msg=>msg.type==='OPERATION_BEGIN'?{ok:true,created:false,op:{id:msg.op.id,state:'done'}}:{ok:true},authorize:()=>null,mirror(){},updateOp:async()=>({ok:true}),pageId:'page',workLog:null,reconcileOutbox:async()=>{},state:{settings:{bridgeEnabled:true},servers:[srv]},callSeq:1,deliveryContext:()=>({chat:'c'}),recentCalls:new Map(),REPEAT_WINDOW_MS:900000,
 WMB:{hash:()=> 'same',t:()=>'',catalog:null},resolveCall:async()=>({srv,tool:{}}),widget:{log(){},setActivity(){}},callWithRetry:async()=>{executions++;return {ok:true,result:{content:[]}};},guarded:async p=>p,deliver:async()=>({ok:true}),DELIVER_TIMEOUT_MS:1000,superviseDelivery:async()=>{}};
 await actual('handleCall',c)({id:'op_known',seq:1,call:{server:'g',name:'git_push',arguments:{}}});
 assert.equal(executions,0);
});
test('a call recognized as an example is not registered or executed',async()=>{
 const sent=[];const c={currentConversation:()=> 'c_a',uiFor:()=>({log(){},setActivity(){}}),send:async msg=>{sent.push(msg.type);return {ok:true,created:true};},authorize:()=> 'example',workLog:{refuse(){}},reconcileOutbox:async()=>{},deliveryContext:()=>({chat:'c'}),state:{settings:{bridgeEnabled:true}},widget:{log(){}}};
 await actual('handleCall',c)({id:'op_example',seq:1,call:{server:'g',name:'git_push',arguments:{}}});
 assert.deepEqual(sent,[]);
});
test('terminal and SSH tools ask separately and never inherit "allow" or "always" from ordinary tools',async()=>{
 for(const [name,setting] of [['terminal_run','terminalPermission'],['ssh_connect','sshPermission']]){
  const asked=[],updates=[],sent=[];const srv={id:'s',slug:'g',permission:'allow'};
  const c={currentConversation:()=> 'c_a',uiFor:()=>({log(){},setActivity(){}}),send:async msg=>{sent.push(msg.type);return {ok:true,created:true,op:{id:'op_x'}};},authorize:()=>null,mirror(){},updateOp:async(id,patch)=>{updates.push(patch.state);return {ok:true};},pageId:'p',workLog:null,currentConversation:()=> 'c_a',refresh:async()=>{},
  reconcileOutbox:async()=>{},state:{settings:{bridgeEnabled:true},servers:[srv]},callSeq:1,deliveryContext:()=>({chat:'c'}),recentCalls:new Map(),REPEAT_WINDOW_MS:900000,
  WMB:{hash:()=> 'h',t:()=>'',catalog:null,toolTitle:n=>n},resolveCall:async()=>({srv,tool:{}}),widget:{log(){},setActivity(){},requestApproval:async call=>{asked.push(call.name);return 'always';}},
  callWithRetry:async()=>({ok:true,result:{content:[]}}),guarded:async p=>p,deliver:async()=>({ok:true}),DELIVER_TIMEOUT_MS:1000,superviseDelivery:async()=>{}};
  await actual('handleCall',c)({id:'op_x',seq:1,call:{server:'g',name,arguments:{}}});
  assert.deepEqual(asked,[name],'Asked although ordinary tools are allowed');
  assert.equal(sent.includes('SET_PERMISSION'),false,'"Always" does not widen any permission');
  c.state.settings[setting]='deny';asked.length=0;updates.length=0;
  await actual('handleCall',c)({id:'op_y',seq:1,call:{server:'g',name,arguments:{}}});
  assert.deepEqual(asked,[]);assert.ok(updates.includes('rejected'));
 }
});

test('1: chat identity is fixed at detection; a switch to another chat neither rebinds the operation nor leaks its messages',async()=>{
 const begun=[],shown=[];const srv={id:'s',slug:'g',permission:'allow'};let current='c_b';
 const c={currentConversation:()=>current,uiFor:conv=>({log:(k,m)=>{if(conv===current)shown.push(m);},setActivity(){}}),send:async msg=>{if(msg.type==='OPERATION_BEGIN')begun.push(msg);return {ok:true,created:true,op:{id:msg.op?.id}};},authorize:()=>null,mirror(){},updateOp:async()=>({ok:true}),pageId:'p',workLog:null,
 reconcileOutbox:async()=>{current='c_b';},state:{settings:{bridgeEnabled:true},servers:[srv]},callSeq:1,deliveryContext:()=>({chat:'now',conversation:current}),recentCalls:new Map(),REPEAT_WINDOW_MS:900000,
 WMB:{hash:()=> 'h',t:()=>'',catalog:null,toolTitle:n=>n},resolveCall:async()=>({srv,tool:{}}),widget:{log(){},setActivity(){}},callWithRetry:async(_s,_c,_m,_id,context)=>{begun.push({context});return {ok:false,sent:true,error:'boom'};},guarded:async p=>p,deliver:async()=>({ok:false}),DELIVER_TIMEOUT_MS:1000,superviseDelivery:async()=>{}};
 await actual('handleCall',c)({id:'op_fixed',seq:1,conversation:'c_a',context:{chat:'then',conversation:'c_a'},call:{server:'g',name:'git_status',arguments:{}}});
 assert.equal(begun[0].op.conversation,'c_a');assert.equal(begun[0].conversation,'c_a');assert.equal(begun[0].op.chat,'then');
 assert.equal(begun[1].context.conversation,'c_a','The call runs with the context captured at detection');
 assert.deepEqual(shown,[],'Errors of chat A are not shown in chat B');
});
test('1: a state answer for a chat the page already left is dropped',async()=>{
 let current='c_a',updates=0;const c={currentConversation:()=>current,send:async msg=>{current='c_b';return msg.type==='GET_STATE'?{ok:true,settings:{},servers:[],bridge:{workspaceRoot:'A'}}:{ok:true,tools:[]};},state:{settings:{},tools:[]},widget:{update(){updates++;},log(){}},lastRefreshError:''};
 await actual('refresh',c)();assert.equal(updates,0);
});

test('1: a result is never attached or sent into another chat after a wait',async()=>{
 for(const switchAt of ['pace','attach']){
  let here=true,attached=0,sent=0;const states=[];
  const c={uiFor:()=>({log(){},setActivity(){}}),state:{settings:{autoSend:true,maxResultChars:100},tools:[]},
   send:async msg=>{if(msg.type==='RESULT_STATE')states.push(msg.state);return {ok:true};},sameDeliveryContext:()=>here,deliveryContext:()=>({}),
   adapter:{getComposer:()=>({}),isStreaming:()=>false,attachFiles:async(files,{isCurrent})=>{attached++;if(switchAt==='attach')here=false;return isCurrent();},sendToolResult:async()=>{sent++;return {ok:true};}},
   WMB:{dom:{getText:()=>''},planResult:()=>({files:[{name:'shot.png'}],build:()=>'[MCP_RESULT]\n'}),t:k=>k},
   paceDelivery:async()=>{if(switchAt==='pace')here=false;},widget:{clearDeliveryError(){}},lastDeliveredAt:0};
  const r=await actual('deliver',c)({slug:'g'},{name:'x'},{status:'ok',raw:{content:[]}},{id:'op_attach',context:{chat:'a'}});
  assert.equal(r.deferred,true);assert.equal(sent,0,'Nothing sent to the other chat ('+switchAt+')');
  assert.equal(attached,switchAt==='pace'?0:1,'Files are not attached after the chat changed');
  assert.deepEqual(states,['ready'],'The result stays saved for its own chat');
 }
});

test('a result left in the composer by Lumen itself is submitted once the chat is idle; drafts never are',async()=>{
 const head='[MCP_RESULT server="gpt_agent" tool="workspace_read_file" status="ok"]\n[GPT_AGENT_DELIVERY:op_stuck]\n{"ok":true}';
 const run=async({text,streaming=false,entries=[{id:'op_stuck',context:{chat:'chat'}}],alreadyReceived=false,receiptOnSubmit=true,currentTurn=true,autoSend=true})=>{
  const box={text},log=[];
   const c={flushingTransport:false,injecting:false,state:{settings:{bridgeEnabled:true,autoSend}},OWN_TRANSPORT:/^\s*\[MCP_RESULT [^\]\n]*\]\s*\[GPT_AGENT_DELIVERY:([A-Za-z0-9_.:-]+)\]/,
   adapter:{getComposer:()=>box,isStreaming:()=>streaming,submit:async(t,can)=>{if(!can())return false;log.push('submit');box.text='';return true;}},
   WMB:{dom:{getText:b=>b.text},waitFor:async f=>f()},send:async m=>{log.push(m.type+(m.id?':'+m.id:''));return m.type==='PENDING_RESULTS'?{entries}:{ok:true};},
   deliveryContext:()=>({chat:'chat'}),sameDeliveryContext:()=>currentTurn,deliverySeen:id=>id==='op_stuck'&&(alreadyReceived||(receiptOnSubmit&&log.includes('submit'))),widget:{clearDeliveryError(){}}};
  const flushed=await actual('flushOwnTransport',c)();return {flushed,log,left:box.text};
 };
 const own=await run({text:head});assert.equal(own.flushed,true);assert.deepEqual(own.log,['PENDING_RESULTS','submit','ACK_RESULT:op_stuck']);
 const draft=await run({text:'my draft mentions [GPT_AGENT_DELIVERY:op_stuck]'});assert.equal(draft.flushed,false);assert.equal(draft.left,'my draft mentions [GPT_AGENT_DELIVERY:op_stuck]');assert.ok(!draft.log.includes('submit'));
 const foreign=await run({text:head,entries:[{id:'op_other',context:{chat:'chat'}}]});assert.equal(foreign.flushed,false);assert.ok(!foreign.log.includes('submit'));
 const otherChat=await run({text:head,entries:[{id:'op_stuck',context:{chat:'elsewhere'}}]});assert.equal(otherChat.flushed,false);
 const busy=await run({text:head,streaming:true});assert.equal(busy.flushed,false);assert.deepEqual(busy.log,[]);
 const received=await run({text:head,alreadyReceived:true});assert.deepEqual(received.log,['PENDING_RESULTS','ACK_RESULT:op_stuck'],'Receipt already visible: do not click again');
 const missing=await run({text:head,receiptOnSubmit:false});assert.equal(missing.flushed,false);assert.ok(!missing.log.includes('ACK_RESULT:op_stuck'),'Empty composer alone does not prove delivery');
 for(const options of [{currentTurn:false},{autoSend:false}]) {
  const held=await run({text:head,...options});assert.equal(held.flushed,false);assert.ok(!held.log.includes('submit'));
 }
});

test('a result ChatGPT did not take yet is re-submitted within seconds; the error shows only when every retry fails',async()=>{
 const run=async(results,{replaced=false}={})=>{
  const logs=[],activity=[];let n=0;const head='[MCP_RESULT server="g" tool="t" status="ok"]\n[GPT_AGENT_DELIVERY:op_x]\n{}';
  const box={text:replaced?'user draft':head};
  const c={OWN_RETRY_MS:[1,1,1,1],OWN_TRANSPORT:/^\s*\[MCP_RESULT [^\]\n]*\]\s*\[GPT_AGENT_DELIVERY:([A-Za-z0-9_.:-]+)\]/,
   WMB:{sleep:async()=>{},t:k=>k,dom:{getText:b=>b.text}},adapter:{name:'ChatGPT',getComposer:()=>box},
   flushOwnTransport:async()=>{const ok=results[n++]??false;if(ok)box.text='';return ok;}};
  const ui={log:(k,m)=>logs.push(k+':'+m),setActivity:a=>activity.push(a)};
  const ok=await actual('retryOwnTransport',c)(ui,'send failed','op_x');return {ok,logs,tries:n,activity};
 };
 const late=await run([false,false,true]);assert.equal(late.ok,true);assert.equal(late.tries,3);assert.deepEqual(late.logs,['ok:cb.sentTo']);assert.equal(late.activity.at(-1),null);
 const never=await run([false,false,false,false]);assert.equal(never.ok,false);assert.equal(never.tries,4);assert.deepEqual(never.logs,['err:send failed']);
 const gone=await run([false],{replaced:true});assert.equal(gone.ok,false);assert.equal(gone.tries,1);assert.deepEqual(gone.logs,[],'a draft that replaced the result is never touched or reported as an error');
});

test('delivery stays pending while the owned result is queued for a submit retry',async()=>{
 const id='op_retry',box={text:''},log=[],retried=[];
 const ctx={chat:'chat',conversation:'c_test'};
 const c={uiFor:()=>({log:(kind,msg)=>log.push([kind,msg]),setActivity(){}}),
  state:{settings:{autoSend:true,maxResultChars:100},tools:[]},
  send:async()=>({ok:true}),sameDeliveryContext:()=>true,paceDelivery:async()=>{},
  adapter:{getComposer:()=>box,isStreaming:()=>false,sendToolResult:async text=>{box.text=text;return {ok:false,error:'not yet'};}},
  WMB:{dom:{getText:b=>b.text},planResult:()=>({files:[],build:()=>'[MCP_RESULT server="g" tool="workspace_info" status="ok"]\n{}\n[/MCP_RESULT]'})},
  OWN_TRANSPORT:/^\s*\[MCP_RESULT [^\]\n]*\]\s*\[GPT_AGENT_DELIVERY:([A-Za-z0-9_.:-]+)\]/,
  retryOwnTransport:async(_ui,error,id)=>retried.push([error,id]),lastDeliveredAt:0};
 const r=await actual('deliver',c)({slug:'g'},{name:'workspace_info'},{status:'ok',text:'{}'},{id,context:ctx});
 assert.equal(r.deferred,true);
 assert.deepEqual(retried,[['not yet',id]]);
 assert.equal(log.length,0);
});
