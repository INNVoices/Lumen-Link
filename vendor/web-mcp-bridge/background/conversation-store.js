/**
 * Conversation Context in the extension: per-chat task state and the message queue.
 * (The chat's project binding is owned and enforced by the local component; `workspaceRoot` here is a cache.)
 *
 * Conversation ids: `c_<ChatGPT id>` for saved chats, `t_<random>` for a new chat before it gets its id.
 * Queue item states: pending | sending | sent | failed | unknown. Only one item of a chat is ever `sending`, claimed by
 * one page; an unknown outcome pauses the queue until it is resolved explicitly.
 */
const KEY='lumen_link_conversations_v1',ALIASES='lumen_link_aliases_v1';
const STALE_SENDING_MS=120_000;
const MAX_CONVERSATIONS=300,MAX_ITEMS=50,MAX_TEXT=20000,KEEP_SENT=20;
const ID=/^[ct]_[A-Za-z0-9_-]{1,100}$/;
let listener=()=>{};
export function onConversationChanged(fn){listener=fn;}
let tail=Promise.resolve();
const serial=work=>{const p=tail.then(work);tail=p.catch(()=>{});return p;};
async function read(){return (await chrome.storage.local.get(KEY))[KEY]??{};}
async function write(all){
  const ids=Object.keys(all);
  if(ids.length>MAX_CONVERSATIONS){
    // Oldest idle chats with nothing queued go first.
    const removable=ids.filter(id=>!all[id].queue.some(i=>['pending','sending','unknown'].includes(i.state))&&all[id].task.state!=='running').sort((a,b)=>all[a].updatedAt-all[b].updatedAt);
    for(const id of removable.slice(0,ids.length-MAX_CONVERSATIONS))delete all[id];
  }
  await chrome.storage.local.set({[KEY]:all});
}
const blank=id=>({id,workspaceRoot:null,task:{state:'idle',since:Date.now(),source:null},queue:[],paused:false,pauseReason:null,nextRequested:false,updatedAt:Date.now()});
const check=id=>{if(!ID.test(String(id)))throw Error('Invalid conversation id');return String(id);};
const publish=c=>{try{listener(c);}catch{/* no listeners */}return c;};
const itemId=()=>'q_'+crypto.randomUUID().replace(/-/g,'').slice(0,20);

function mutate(id,fn){return serial(async()=>{
  const all=await read();const key=check(id);const c=all[key]??blank(key);
  const recovered=staleSending(c);
  const result=fn(c);
  if(recovered&&result?.unchanged)delete result.unchanged;
  // A refused claim or a repeated state is not a change: no write and no event (pages react to events).
  if(result?.unchanged){const {unchanged,...rest}=result;return {ok:true,conversation:c,...rest};}
  c.queue=c.queue.filter(i=>i.state!=='sent').concat(c.queue.filter(i=>i.state==='sent').slice(-KEEP_SENT));
  c.updatedAt=Date.now();all[key]=c;await write(all);publish(c);
  return {ok:true,conversation:c,...(result??{})};
});}

/**
 * A message left in `sending` by a closed tab or a restarted worker: its outcome is unknown. It becomes `unknown`
 * (queue paused) and is never resent automatically; QUEUE_RESOLVE decides.
 */
function staleSending(c,{tabId=null,all=false}={}){
  let changed=false;
  for(const item of c.queue)if(item.state==='sending'&&(all||(tabId!=null&&item.tabId===tabId)||Date.now()-(item.claimedAt??item.updatedAt)>STALE_SENDING_MS)){
    item.state='unknown';item.error='Вкладка или расширение закрылись во время отправки. Проверьте переписку и решите судьбу сообщения.';item.updatedAt=Date.now();
    c.paused=true;c.pauseReason='unknown_outcome';c.task={state:'idle',since:Date.now(),source:null};changed=true;
  }
  return changed;
}
export function recoverSending({tabId=null,all=false}={}){return serial(async()=>{
  const data=await read();let changed=false;
  for(const c of Object.values(data))if(staleSending(c,{tabId,all})){c.updatedAt=Date.now();changed=true;publish(c);}
  if(changed)await write(data);return {ok:true,changed};
});}
export function getConversation(id){return serial(async()=>{const all=await read();const key=check(id);const c=all[key]??blank(key);if(staleSending(c)){all[key]=c;await write(all);publish(c);}return {ok:true,conversation:c};});}
/** Temporary id → permanent id (and its chat URL), for work still in flight under the old id. */
export async function resolveAlias(id){if(id==null)return id;const aliases=(await chrome.storage.local.get(ALIASES))[ALIASES]??{};return aliases[id]?.to??id;}
export async function aliasOf(id){const aliases=(await chrome.storage.local.get(ALIASES))[ALIASES]??{};return aliases[id]??null;}
export const setWorkspaceCache=(id,workspaceRoot)=>mutate(id,c=>{c.workspaceRoot=workspaceRoot??null;});
/** Task = the whole agent chain started by a user message, not one model reply. */
export const setTask=(id,state,source=null)=>mutate(id,c=>{if(!['idle','running'].includes(state))throw Error('Invalid task state');if(c.task.state===state)return {unchanged:true};c.task={state,since:Date.now(),source};});

export const queueAdd=(id,text)=>mutate(id,c=>{
  const value=String(text??'').trim();if(!value)throw Error('Пустое сообщение');if(value.length>MAX_TEXT)throw Error('Сообщение слишком длинное');
  if(c.queue.filter(i=>i.state!=='sent').length>=MAX_ITEMS)throw Error('Очередь заполнена');
  const item={id:itemId(),text:value,state:'pending',createdAt:Date.now(),updatedAt:Date.now(),error:null,claimedBy:null};
  c.queue.push(item);return {item};
});
function editable(c,itemId){const item=c.queue.find(i=>i.id===itemId);if(!item)throw Error('Сообщение не найдено');if(!['pending','failed'].includes(item.state))throw Error('Сообщение уже отправляется или отправлено');return item;}
export const queueUpdate=(id,itemId,text)=>mutate(id,c=>{const item=editable(c,itemId);const value=String(text??'').trim();if(!value||value.length>MAX_TEXT)throw Error('Некорректный текст');item.text=value;item.state='pending';item.error=null;item.updatedAt=Date.now();return {item};});
export const queueMove=(id,itemId,index)=>mutate(id,c=>{const item=editable(c,itemId);const open=c.queue.filter(i=>i!==item);const target=Math.max(0,Math.min(Number(index)||0,open.length));open.splice(target,0,item);c.queue=open;return {item};});
export const queueRemove=(id,itemId)=>mutate(id,c=>{const item=c.queue.find(i=>i.id===itemId);if(!item)throw Error('Сообщение не найдено');if(item.state==='sending')throw Error('Сообщение сейчас отправляется');c.queue=c.queue.filter(i=>i!==item);return {item};});
/** Clearing the queue never touches an operation that is already running. */
export const queueClear=id=>mutate(id,c=>{c.queue=c.queue.filter(i=>['sending','sent'].includes(i.state));});
export const queuePause=(id,reason='user')=>mutate(id,c=>{c.paused=true;c.pauseReason=reason;});
export const queueResume=id=>mutate(id,c=>{if(c.queue.some(i=>i.state==='unknown'))throw Error('Сначала разберите сообщение с неизвестным исходом отправки');c.paused=false;c.pauseReason=null;});
/** Send the next message once, even while paused. */
export const queueNext=id=>mutate(id,c=>{c.nextRequested=true;});
/** Explicit decision about an item whose sending outcome is unknown. */
export const queueResolve=(id,itemId,outcome)=>mutate(id,c=>{
  const item=c.queue.find(i=>i.id===itemId);if(!item||!['unknown','failed'].includes(item.state))throw Error('Нечего разрешать');
  if(outcome==='sent')item.state='sent';else if(outcome==='retry'){item.state='pending';item.error=null;}else if(outcome==='drop')c.queue=c.queue.filter(i=>i!==item);else throw Error('Invalid outcome');
  item.updatedAt=Date.now();
});

/**
 * Atomic claim of the next message by one page. Refused while paused (unless one "next" was requested), while
 * another item is in flight or unresolved, or while the chat's task is running.
 */
export const queueClaim=(id,pageId,tabId=null)=>mutate(id,c=>{
  if(c.queue.some(i=>['sending','unknown'].includes(i.state)))return {item:null,reason:'busy',unchanged:true};
  if(c.task.state==='running')return {item:null,reason:'task',unchanged:true};
  if(c.paused&&!c.nextRequested)return {item:null,reason:'paused',unchanged:true};
  const item=c.queue.find(i=>i.state==='pending');if(!item)return {item:null,reason:'empty',unchanged:true};
  item.state='sending';item.claimedBy=String(pageId??'');item.tabId=tabId;item.claimedAt=Date.now();item.updatedAt=Date.now();c.nextRequested=false;
  c.task={state:'running',since:Date.now(),source:item.id};
  return {item};
});
/** Outcome of a claimed send: sent, failed (definitely not sent: kept, queue paused) or unknown (paused). */
export const queueOutcome=(id,itemId,outcome,error=null)=>mutate(id,c=>{
  const item=c.queue.find(i=>i.id===itemId);if(!item||item.state!=='sending')throw Error('Сообщение не отправлялось');
  item.updatedAt=Date.now();item.error=error?String(error).slice(0,500):null;
  if(outcome==='sent'){item.state='sent';item.sentAt=Date.now();}
  else{
    item.state=outcome==='unknown'?'unknown':'failed';
    c.paused=true;c.pauseReason=outcome==='unknown'?'unknown_outcome':'delivery_failed';
    c.task={state:'idle',since:Date.now(),source:null};
  }
  return {item};
});

/**
 * New chat got its permanent id: the temporary context is merged into it once (no duplicates); the permanent
 * context wins for scalar fields.
 */
export function renameConversation(from,to,chat=null){return serial(async()=>{
  const all=await read();const a=check(from),b=check(to);if(a===b)return {ok:true,conversation:all[b]??blank(b)};
  const aliases=(await chrome.storage.local.get(ALIASES))[ALIASES]??{};aliases[a]={to:b,chat,at:Date.now()};
  for(const [k,v] of Object.entries(aliases))if(Date.now()-v.at>7*86400_000)delete aliases[k];
  await chrome.storage.local.set({[ALIASES]:aliases});
  const old=all[a];if(!old)return {ok:true,conversation:all[b]??blank(b)};
  const target=all[b]??{...old,id:b};
  if(all[b]){const seen=new Set(target.queue.map(i=>i.id));target.queue.push(...old.queue.filter(i=>!seen.has(i.id)));if(!target.workspaceRoot)target.workspaceRoot=old.workspaceRoot;if(old.task.state==='running')target.task=old.task;}
  target.id=b;target.renamedFrom=a;target.updatedAt=Date.now();delete all[a];all[b]=target;await write(all);publish(target);
  return {ok:true,conversation:target};
});}
