/**
 * Operation Store: the single durable record of every accepted tool call.
 *
 * One operation id binds the assistant message, the call, approval, execution, the saved result and its delivery.
 * The id is created from the ChatGPT message identity by the content script; the store, not a tab, decides whether
 * it may run. A known id never executes again (page reload, remount, second tab, regenerated DOM).
 * Results are written to the existing outbox here, before the content script sees them.
 *
 * state:    detected | approval | running | done | rejected | error | cancelled | unknown
 * delivery: null | ready | sending | delivered | unknown
 */
import {queueResult,updateResult,ackResult,claimResult,readOutbox} from './delivery-outbox.js';

const KEY='lumen_link_operations_v1';
const MAX_OPS=400, MAX_BYTES=1_500_000, TEXT_LIMIT=4000, ARGS_LIMIT=4000;
const ACTIVE=new Set(['detected','approval','running']);
const TERMINAL=new Set(['done','rejected','error','cancelled','unknown']);
const NEXT={detected:['approval','running','rejected','error','cancelled'],approval:['running','rejected','error','cancelled'],running:['done','error','unknown','detected']};
const ID=/^op_[a-z0-9_]{4,80}$/;

let listener=()=>{};
export function onOperationChanged(fn){listener=fn;}
// Maps a delivery context to its current chat (a temporary id renamed while the command was running).
let resolveContext=async context=>context;
export function setContextResolver(fn){resolveContext=fn;}

let tail=Promise.resolve();
const serial=work=>{const p=tail.then(work);tail=p.catch(()=>{});return p;};
const size=value=>new TextEncoder().encode(JSON.stringify(value)).length;
async function read(){return (await chrome.storage.local.get(KEY))[KEY]??[];}
async function write(ops){
  // Bounded: drop the oldest finished operations first; active ones are never evicted.
  ops.sort((a,b)=>a.createdAt-b.createdAt);
  while(ops.length>MAX_OPS||(ops.length>1&&size(ops)>MAX_BYTES)){
    const index=ops.findIndex(op=>!ACTIVE.has(op.state));
    if(index<0)break;ops.splice(index,1);
  }
  await chrome.storage.local.set({[KEY]:ops});
}
const clip=(text,limit=TEXT_LIMIT)=>{const value=String(text??'');return value.length>limit?value.slice(0,limit)+`\n… (+${value.length-limit})`:value;};
function argsOf(args){const json=JSON.stringify(args??{});return json.length>ARGS_LIMIT?{truncated:true,preview:json.slice(0,ARGS_LIMIT)}:(args??{});}

/** Compact, display-only facts about a result. The full result stays in the outbox and in the chat. */
export function summarize(name,result){
  if(!result||typeof result!=='object')return {text:clip(result)};
  const text=(result.content??[]).filter(c=>c?.type==='text').map(c=>c.text??'').join('\n');
  const summary={text:clip(text),isError:!!result.isError};
  let json=null;try{json=JSON.parse(text);}catch{/* plain text result */}
  if(json&&typeof json==='object'){
    if('exitCode' in json||'jobId' in json){
      Object.assign(summary,{jobId:json.jobId??null,jobState:json.state??null,exitCode:json.exitCode??null,durationMs:json.durationMs??null,available:json.available,timedOut:!!json.timedOut,stdout:clip(json.stdout,3000),stderr:clip(json.stderr,3000),program:json.program??null});
    }
    if(Array.isArray(json.files))summary.files=json.files.slice(0,200).map(f=>({path:String(f.path??''),operation:f.operation??null}));
    if(typeof json.diff==='string')summary.diff=clip(json.diff,12000);
    // batch_read: each sub-call keeps its own status and error.
    if(Array.isArray(json.results))summary.batch=json.results.slice(0,24).map(r=>({callId:r.callId??null,name:r.name??null,status:r.status??(r.error?'error':'ok'),error:r.error?String(r.error).slice(0,200):null}));
    // Session tools: the command state is nested; an exit code exists only when the shell reported one.
    if(json.command&&typeof json.command==='object')Object.assign(summary,{commandState:json.command.state??null,exitCode:json.command.exitCode??null,success:json.command.success??null,sessionState:json.state??null});
  }
  return summary;
}

function publish(op){try{listener(op);}catch{/* no listeners */}return op;}

/** Atomic claim of an operation id. Returns {created:false} for any id already known. */
export function beginOperation(input,sender={}){return serial(async()=>{
  if(!input||!ID.test(String(input.id)))throw Error('Invalid operation id');
  const ops=await read();
  const existing=ops.find(op=>op.id===input.id);
  if(existing)return {ok:true,created:false,op:existing};
  const now=Date.now();
  const op={id:input.id,conversation:input.conversation?String(input.conversation):null,chat:String(input.chat??''),workspace:input.workspace??null,messageId:input.messageId??null,index:Number(input.index)||0,
    server:String(input.server??''),name:String(input.name??''),args:argsOf(input.args),state:'detected',delivery:null,outcome:null,error:null,
    tabId:sender.tab?.id??null,pageId:input.pageId??null,createdAt:now,updatedAt:now,startedAt:null,finishedAt:null,deliveredAt:null,job:null,summary:null};
  ops.push(op);await write(ops);
  return {ok:true,created:true,op:publish(op)};
});}

/** Explicit lifecycle transition reported by the content script (approval, rejection, cancellation). */
export function updateOperation(id,patch={}){return serial(async()=>{
  const ops=await read();const op=ops.find(o=>o.id===id);
  if(!op)return {ok:false,error:'Unknown operation'};
  if(patch.state&&patch.state!==op.state){
    if(!NEXT[op.state]?.includes(patch.state))return {ok:false,error:`Transition ${op.state} → ${patch.state} refused`,op};
    op.state=patch.state;
    if(TERMINAL.has(op.state))op.finishedAt=Date.now();
  }
  if(typeof patch.error==='string')op.error=clip(patch.error,1000);
  if(patch.outcome)op.outcome=patch.outcome;
  if(patch.state==='running')op.startedAt=Date.now();
  if(typeof patch.summary==='string')op.summary={text:clip(patch.summary)};
  op.updatedAt=Date.now();await write(ops);return {ok:true,op:publish(op)};
});}

async function patchOp(id,fn){return serial(async()=>{const ops=await read();const op=ops.find(o=>o.id===id);if(!op)return null;fn(op);op.updatedAt=Date.now();await write(ops);return publish(op);});}

/**
 * Runs an operation exactly once. `run(onProgress)` executes the tool and returns the transport response.
 * The result is stored in the outbox under the operation id before this function returns.
 */
export async function executeOperation(msg,run){
  const id=msg.operationId;
  const claimed=await serial(async()=>{
    const ops=await read();const op=ops.find(o=>o.id===id);
    if(!op)return {ok:false,sent:false,error:'Операция не зарегистрирована; команда не запускалась.'};
    if(!['detected','approval'].includes(op.state))return {ok:false,sent:false,duplicate:true,op,error:'Операция уже выполнялась; повторный запуск запрещён.'};
    op.state='running';op.startedAt=Date.now();op.updatedAt=op.startedAt;
    // Kept so a restarted worker can still tell the model that the outcome is unknown (see recoverOperations).
    if(msg.context&&typeof msg.context==='object')op.deliveryContext={chat:msg.context.chat??null,workspace:msg.context.workspace??null,turn:msg.context.turn??null,conversation:msg.context.conversation??null};
    await write(ops);publish(op);return {ok:true,op};
  });
  if(!claimed.ok)return claimed;
  let response;
  try{
    response=await run(job=>{void patchOp(id,op=>{op.job={jobId:job.jobId??null,state:job.state??null,at:Date.now()};});},claimed.op);
  }catch(error){response={ok:false,sent:true,error:error?.message??String(error)};}
  if(!response?.ok&&response?.sent===false){
    // Definitely not sent: the call may be retried under the same id.
    await patchOp(id,op=>{op.state='detected';op.startedAt=null;op.error=clip(response.error,1000);});
    return response;
  }
  const result=response?.ok?{status:response.result?.isError?'error':'ok',raw:response.result}:{status:'error',text:String(response?.error??'Неизвестная ошибка')};
  const unknown=!response?.ok;
  let entry=null;
  if(msg.context){
    const context=await resolveContext(msg.context);
    try{entry=await queueResult({id,context,payload:{srv:{slug:msg.server},call:{server:msg.server,name:msg.name,arguments:msg.arguments??{}},result:{...result,originContext:context}}});}
    catch(error){response={...response,queueError:error.message};}
  }
  await patchOp(id,op=>{
    op.state=unknown?'unknown':result.status==='ok'?'done':'error';
    op.outcome=result.status;op.finishedAt=Date.now();op.job=op.job?{...op.job,state:'finished'}:null;
    op.summary=unknown?{text:clip(response?.error)}:summarize(op.name,response.result);
    if(unknown)op.error=clip(response?.error,1000);
    if(entry)op.delivery='ready';
  });
  return {...response,entry};
}

/** Marks operations whose result is now queued outside executeOperation (rejections, unknown tools, catalog). */
export async function queueOperationResult(entry){
  const saved=await queueResult(entry);
  await patchOp(entry.id,op=>{op.delivery=op.delivery??'ready';if(!op.summary)op.summary={text:clip(entry.payload?.result?.text)};});
  return saved;
}
export async function claimDelivery(id){const r=await claimResult(id);if(r.ok)await patchOp(id,op=>{if(op.delivery!=='delivered')op.delivery='sending';});return r;}
export async function deliveryState(id,state){const r=await updateResult(id,state);await patchOp(id,op=>{if(op.delivery!=='delivered')op.delivery=state==='sending'?'sending':state==='unknown'?'unknown':'ready';});return r;}
export async function ackDelivery(id){const r=await ackResult(id);await patchOp(id,op=>{op.delivery='delivered';op.deliveredAt??=Date.now();});return r;}

/**
 * Operations by id or chat. A new page of a tab cancels the approvals left by its previous page:
 * nobody can answer them any more and they must never run later.
 */
export function listOperations({ids,chat,conversation,pageId,limit=200}={},sender={}){return serial(async()=>{
  const ops=await read();let changed=false;const now=Date.now();
  for(const op of ops){
    const orphan=ACTIVE.has(op.state)&&op.state!=='running'&&((pageId&&sender.tab?.id!=null&&op.tabId===sender.tab.id&&op.pageId!==pageId)||now-op.updatedAt>6*3600_000);
    if(orphan){op.state='cancelled';op.finishedAt=now;op.updatedAt=now;op.error='Страница была перезагружена до подтверждения';changed=true;publish(op);}
  }
  if(changed)await write(ops);
  const wanted=Array.isArray(ids)?new Set(ids):null;
  const list=ops.filter(op=>wanted?wanted.has(op.id):conversation?op.conversation===conversation:!chat||op.chat===chat);
  return {ok:true,operations:list.slice(-limit)};
});}

/** A restarted worker lost every in-flight call: their outcome is unknown, never silently retried. */
export function recoverOperations(){return serial(async()=>{
  const ops=await read();let changed=false;
  const pending=new Set((await readOutbox()).map(e=>e.id));
  for(const op of ops)if(op.state==='running'){
    op.state='unknown';op.finishedAt=Date.now();op.error='Расширение перезапустилось во время выполнения. Исход операции неизвестен.';changed=true;
    // The model is waiting for this result: it gets an explicit unknown outcome instead of silence.
    if(op.deliveryContext&&!pending.has(op.id)){
      const context=await resolveContext(op.deliveryContext);
      const text='Lumen Link перезапустился во время выполнения этой команды; её исход неизвестен, локальные процессы команды остановлены вместе с локальным компонентом. Перед повтором проверьте фактическое состояние (git_status, файлы, результаты сборки).';
      try{await queueResult({id:op.id,context,payload:{srv:{slug:op.server},call:{server:op.server,name:op.name,arguments:op.args??{}},result:{status:'error',text,originContext:context}}});op.delivery='ready';pending.add(op.id);}catch{/* outbox full: shown in the panel */}
    }
  }
  for(const op of ops)if(op.delivery==='sending'&&!pending.has(op.id)){op.delivery='delivered';changed=true;}
  if(changed)await write(ops);
});}

/** Active operations of one conversation (used to decide whether its task is finished). */
export async function activeOperations(conversation){return (await read()).filter(op=>op.conversation===conversation&&(ACTIVE.has(op.state)||['ready','sending'].includes(op.delivery)));}
/** Temporary conversation id → permanent id. */
export function renameOperations(from,to){return serial(async()=>{const ops=await read();let changed=false;for(const op of ops)if(op.conversation===from){op.conversation=to;op.updatedAt=Date.now();changed=true;publish(op);}if(changed)await write(ops);return {ok:true};});}
