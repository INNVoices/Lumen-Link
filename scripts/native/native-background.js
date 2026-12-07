import {revision} from './build-info.js';
import '../shared/i18n.js';
import {DEFAULT_SETTINGS,STORAGE_KEYS as KEYS,PERMISSIONS} from '../shared/constants.js';
import {NativeClient} from './native-client.js';
import {getProjectInstructions,setProjectInstructions} from './project-instructions.js';
import {callWithLocalWait,describeWaitMode} from './job-wait.js';
import {observeBridgeWrite,onLeaseAlarm} from './lease-watch.js';
import {readOutbox,assertResultCapacity,renameOutbox} from './delivery-outbox.js';
import {beginOperation,updateOperation,executeOperation,queueOperationResult,claimDelivery,deliveryState,ackDelivery,listOperations,recoverOperations,onOperationChanged,activeOperations,renameOperations,setContextResolver} from './operation-store.js';
import {getConversation,setWorkspaceCache,setTask,queueAdd,queueUpdate,queueMove,queueRemove,queueClear,queuePause,queueResume,queueNext,queueResolve,queueClaim,queueOutcome,renameConversation,onConversationChanged,recoverSending,resolveAlias,aliasOf} from './conversation-store.js';
const client=new NativeClient();
// A long local wait keeps the worker alive with an extension API call between steps (each step is <=30 s).
const keepAlive=()=>chrome.runtime.getPlatformInfo().catch(()=>{});
const busy=new Map(); // operation id -> conversation of a running tool call (renames move it with the chat)
const busyTotal=()=>busy.size;
const busyIn=conversation=>[...busy.values()].filter(c=>c===conversation).length;
const CONVERSATION=/^[ct]_[A-Za-z0-9_-]{1,100}$/;
const PROJECT_LOCKS='lumen_link_project_context_locks_v1';
const projectTails=new Map();
function projectSerial(conversation,work){
 const previous=projectTails.get(conversation)??Promise.resolve();
 const current=previous.catch(()=>{}).then(work);
 projectTails.set(conversation,current);
 return current.finally(()=>{if(projectTails.get(conversation)===current)projectTails.delete(conversation);});
}
async function projectLocks(){return (await chrome.storage.local.get(PROJECT_LOCKS))[PROJECT_LOCKS]??{};}
async function activeProjectLock(conversation){
 const all=await projectLocks(),lock=all[conversation];
 if(lock&&lock.expiresAt>Date.now())return lock;
 if(lock){delete all[conversation];await chrome.storage.local.set({[PROJECT_LOCKS]:all});}
 return null;
}
async function requireProjectUnlocked(conversation){
 const lock=await activeProjectLock(conversation);
 if(lock)throw Error('Сейчас формируется сообщение с контекстом проекта. Повторите действие после отправки.');
}
const checkId=id=>{if(id==null)return null;if(!CONVERSATION.test(String(id)))throw Error('Invalid conversation id');return String(id);};
/** A message still naming a renamed temporary chat is applied to the chat it became. */
const conversationOf=async msg=>{const id=checkId(msg?.conversation);return id?resolveAlias(id):null;};
setContextResolver(async context=>{if(!context?.conversation)return context;const alias=await aliasOf(context.conversation);return alias?{...context,conversation:alias.to,...(alias.chat?{chat:alias.chat}:{})}:context;});
// A closed tab or a restarted worker leaves no message in `sending` forever: it becomes unknown, never resent.
void recoverSending({all:true}).catch(()=>{});
async function settings(){return {...DEFAULT_SETTINGS,language:'ru',...(await chrome.storage.local.get(KEYS.settings))[KEYS.settings]};}
async function broadcast(message={type:'STATE_CHANGED'}){for(const tab of await chrome.tabs.query({url:'https://chatgpt.com/*'}))chrome.tabs.sendMessage(tab.id,message).catch(()=>{});}
// Events go to every ChatGPT tab: the same chat may be open twice; pages keep only their own conversation.
onOperationChanged(op=>{void broadcast({type:'OPERATION_CHANGED',op}).catch(()=>{});});
onConversationChanged(conversation=>{void broadcast({type:'CONVERSATION_CHANGED',conversation}).catch(()=>{});});
client.onNotification=(method,params)=>{
 // Settings changed on disk: pages re-read their tools now instead of on the next heartbeat.
 if(method==='lumen/tools_changed')void broadcast().catch(()=>{});
 if(method==='lumen/session_changed')void broadcast({type:'SESSION_CHANGED',session:params.session}).catch(()=>{});
 if(method==='lumen/conversation_changed'&&params.conversation&&CONVERSATION.test(params.conversation)){
  void setWorkspaceCache(params.conversation,params.workspaceRoot??null).catch(()=>{});
  void broadcast().catch(()=>{});
 }
};
void recoverOperations().catch(()=>{});
// Registered synchronously at startup so a fired alarm wakes this worker.
chrome.alarms?.onAlarm.addListener(alarm=>{void onLeaseAlarm(alarm,queueAdd).catch(()=>{});});
async function update(values){const current=await settings();const next={...current,...values};await chrome.storage.local.set({[KEYS.settings]:next});if(!next.bridgeEnabled||next.defaultPermission==='deny')client.close();await broadcast();return next;}
async function ensureNeeded(){const s=await settings();if(!s.bridgeEnabled||s.defaultPermission==='deny'||!(await chrome.tabs.query({url:'https://chatgpt.com/*'})).length){client.close();throw Error('Откройте ChatGPT и включите Lumen Link.');}await client.ensure();const current=await settings();if(!current.bridgeEnabled||current.defaultPermission==='deny'||!(await chrome.tabs.query({url:'https://chatgpt.com/*'})).length){client.close();throw Error('Lumen Link остановлен.');}}
/** State of one conversation: its own project and its own running work. Nothing is inherited from another chat. */
async function snapshot(conversation,chat=null){
 const s=await settings();
 // Saved results of this chat only (legacy entries without a conversation are matched by their chat URL).
 const pending=(await readOutbox()).filter(e=>e.context?.conversation?e.context.conversation===conversation:chat!=null&&e.context?.chat===chat).length;
 const connected=client.status==='connected';
 let workspaceRoot=null,tools=0,workspaceResolved=false;
 if(connected&&conversation){try{workspaceRoot=(await client.conversation(conversation)).workspaceRoot??null;workspaceResolved=true;}catch{/* use cached binding only if native lookup failed */}}
 if(!workspaceResolved&&conversation){try{workspaceRoot=(await getConversation(conversation)).conversation.workspaceRoot??null;}catch{/* no project binding yet */}}
 if(workspaceResolved&&conversation){try{const cached=(await getConversation(conversation)).conversation.workspaceRoot??null;if(cached!==workspaceRoot)await setWorkspaceCache(conversation,workspaceRoot);}catch{/* snapshot remains usable */}}
 const projectInstructions=workspaceRoot?await getProjectInstructions(workspaceRoot):{text:'',updatedAt:null,hasInstructions:false};
 if(workspaceRoot&&connected)tools=client.toolsByRoot.get(workspaceRoot)?.length??0;
 const running=conversation?busyIn(conversation):0;
 return {ok:true,version:'1.13.0',settings:s,pendingResults:pending,notices:{items:[],unread:0},max:1,conversation,projectInstructions,
  bridge:{online:connected,launcherOnline:true,canControl:true,transport:'native',workspaceRoot,activeJob:running?{state:'running'}:null,error:null},
  servers:[{id:'gpt-agent-native',name:'Lumen Link',slug:'gpt_agent',url:'native://gpt-agent',enabled:s.bridgeEnabled,permission:s.defaultPermission,status:connected?'connected':'disconnected',error:null,toolCount:tools}]};
}
/** One snapshot for a future UI: conversation, queue, operations and sessions of a chat. */
async function uiSnapshot(conversation){
 const [{conversation:c},ops]=await Promise.all([getConversation(conversation),listOperations({conversation})]);
 let sessions=[];if(client.status==='connected'){try{sessions=(await client.request('session/list',{_lumen:{conversation}},10000)).sessions??[];}catch{/* offline */}}
 return {ok:true,conversation:c,queue:c.queue,operations:ops.operations,sessions};
}
export async function handleMessage(msg,sender={}){
 // Only our extension pages or ChatGPT content scripts can reach the native host.
 const own=sender.url?.startsWith(chrome.runtime.getURL(''));
 if(sender.id!==chrome.runtime.id||(!own&&!sender.url?.startsWith('https://chatgpt.com/')))throw Error('Untrusted message sender');
 const conversation=await conversationOf(msg);
 switch(msg.type){
 case 'GET_STATE':{const url=sender.url?new URL(sender.url):null;return snapshot(conversation,url?url.origin+url.pathname:null);}
 case 'GET_ACTIVE_TOOLS':{const s=await settings();if(!s.bridgeEnabled||s.defaultPermission==='deny')return {ok:true,tools:[],disabled:true};try{await ensureNeeded();}catch{return {ok:true,tools:[],sig:'offline'};}
  if(!conversation)return {ok:true,tools:[],sig:'no-conversation'};
  const listed=await client.toolsFor(conversation);const tools=listed.tools.map(t=>({...describeWaitMode(t),server:'gpt_agent',serverLabel:'Lumen Link'}));const sig=JSON.stringify([listed.workspaceRoot,tools]);return msg.since===sig?{ok:true,unchanged:true,sig}:{ok:true,tools,sig,workspaceRoot:listed.workspaceRoot};}
 case 'CALL_TOOL':{const s=await settings();if(!s.bridgeEnabled||s.defaultPermission==='deny')return {ok:false,sent:false,error:'Lumen Link отключён.'};if(!msg.operationId)return {ok:false,sent:false,error:'Вызов без операции не выполняется.'};await assertResultCapacity();try{await ensureNeeded();}catch(e){return {ok:false,sent:false,error:e.message};}
  return executeOperation(msg,async(onProgress,op)=>{
   // The operation keeps the chat and project it was registered with; the local component re-checks both.
   const context={conversation:op.conversation??conversation,workspaceRoot:op.workspace??null,operationId:op.id};
   busy.set(op.id,context.conversation??'');void broadcast();
   try{const result=await callWithLocalWait(client,msg.name,msg.arguments,{onProgress,context,keepAlive});
    // Agent Bridge lease warning: remembered locally from the call's own result, never by polling the bridge.
    if(msg.name==='upstream_call_write')await observeBridgeWrite(context.conversation,msg.arguments,result).catch(()=>{});
    return {ok:true,result};}
   // Only a refusal before the command started means "not executed"; after it started the outcome is unknown.
   catch(e){const refused=e.code===-32010&&!e.afterStart;return {ok:false,sent:!refused,conflict:refused,error:e.message};}
   finally{busy.delete(op.id);void broadcast();}
  });}
 case 'OPERATION_BEGIN':return beginOperation({...msg.op,conversation:msg.op?.conversation??conversation},sender);
 case 'OPERATION_UPDATE':return updateOperation(msg.id,msg.patch);
 case 'OPERATION_LIST':return listOperations(msg,sender);
 case 'BRIDGE_GLOBAL':{if(!['start','stop','restart'].includes(msg.action))throw Error('Invalid action');if(msg.action!=='start')client.close();await update({bridgeEnabled:msg.action!=='stop'});if(msg.action!=='stop')await ensureNeeded();return {ok:true};}
 case 'PROJECT_CONTEXT_BEGIN':{
  if(!conversation)throw Error('Чат не определён.');
  return projectSerial(conversation,async()=>{
   if(await activeProjectLock(conversation))return {ok:false,error:'В этом чате уже готовится отправка сообщения.'};
   let workspaceRoot=null,workspaceResolved=false;if(client.status==='connected'){try{workspaceRoot=(await client.conversation(conversation)).workspaceRoot??null;workspaceResolved=true;}catch{/* use saved binding only on lookup failure */}}
   if(!workspaceResolved)workspaceRoot=(await getConversation(conversation)).conversation.workspaceRoot??null;
   const projectInstructions=workspaceRoot?await getProjectInstructions(workspaceRoot):{text:'',updatedAt:null,hasInstructions:false};
   const leaseId=crypto.randomUUID();
   const all=await projectLocks();all[conversation]={leaseId,expiresAt:Date.now()+90000};
   await chrome.storage.local.set({[PROJECT_LOCKS]:all});
   return {ok:true,leaseId,workspaceRoot,projectInstructions};
  });
 }
 case 'PROJECT_CONTEXT_END':{
  if(!conversation||!msg.leaseId)return {ok:true,released:false};
  return projectSerial(conversation,async()=>{
   const all=await projectLocks(),lock=all[conversation];
   if(!lock||lock.leaseId!==msg.leaseId)return {ok:true,released:false};
   delete all[conversation];await chrome.storage.local.set({[PROJECT_LOCKS]:all});return {ok:true,released:true};
  });
 }
 case 'PROJECT_INSTRUCTIONS_SET':{
  if(!conversation)throw Error('Чат не определён.');
  return projectSerial(conversation,async()=>{
   await requireProjectUnlocked(conversation);
   let workspaceRoot=null,workspaceResolved=false;if(client.status==='connected'){try{workspaceRoot=(await client.conversation(conversation)).workspaceRoot??null;workspaceResolved=true;}catch{/* use saved binding only on lookup failure */}}
   if(!workspaceResolved)workspaceRoot=(await getConversation(conversation)).conversation.workspaceRoot??null;
   if(!workspaceRoot)return {ok:false,error:'Сначала выберите папку проекта для этого чата.'};
   const projectInstructions=await setProjectInstructions(workspaceRoot,msg.text);
   void broadcast({type:'PROJECT_INSTRUCTIONS_CHANGED',workspaceRoot}).catch(()=>{});
   return {ok:true,workspaceRoot,projectInstructions};
  });
 }
 // Binding a project changes only this chat; work already running elsewhere keeps its project.
 case 'CHOOSE_WORKSPACE':{
  if(!conversation)throw Error('Чат не определён.');
  return projectSerial(conversation,async()=>{
   await ensureNeeded();await requireProjectUnlocked(conversation);
   const result=await client.chooseWorkspace(conversation);
   if(!result.cancelled)await setWorkspaceCache(conversation,result.workspaceRoot);
   await broadcast();return {ok:true,...result};
  });
 }
 case 'CONVERSATION_RENAME':{const to=checkId(msg.to),from=checkId(msg.from);if(!from||!to)throw Error('Invalid conversation id');
  const chat=typeof msg.chat==='string'&&msg.chat.startsWith('https://chatgpt.com/')?msg.chat:null;
  // Everything of the temporary chat moves: binding and sessions (local component), operations, queue, outbox, busy.
  if(client.status==='connected')await client.request('agent/conversation_rename',{from,to},10000);
  const renamed=await renameConversation(from,to,chat);await renameOperations(from,to);await renameOutbox(from,to,chat);
  const locks=await projectLocks();if(locks[from]&&!locks[to])locks[to]=locks[from];delete locks[from];await chrome.storage.local.set({[PROJECT_LOCKS]:locks});
  for(const [id,c] of busy)if(c===from)busy.set(id,to);
  return renamed;}
 case 'CONVERSATION_GET':return getConversation(conversation);
 case 'CONVERSATION_TASK':{if(msg.state==='idle'){const active=await activeOperations(conversation);if(active.length)return {ok:true,busy:true,...await getConversation(conversation)};}return setTask(conversation,msg.state,msg.source??null);}
 case 'LUMEN_SNAPSHOT':return uiSnapshot(conversation);
 case 'QUEUE_ADD':return queueAdd(conversation,msg.text);
 case 'QUEUE_LIST':{const r=await getConversation(conversation);return {ok:true,queue:r.conversation.queue,paused:r.conversation.paused,pauseReason:r.conversation.pauseReason};}
 case 'QUEUE_UPDATE':return queueUpdate(conversation,msg.itemId,msg.text);
 case 'QUEUE_MOVE':return queueMove(conversation,msg.itemId,msg.index);
 case 'QUEUE_REMOVE':return queueRemove(conversation,msg.itemId);
 case 'QUEUE_CLEAR':return queueClear(conversation);
 case 'QUEUE_PAUSE':return queuePause(conversation);
 case 'QUEUE_RESUME':return queueResume(conversation);
 case 'QUEUE_NEXT':return queueNext(conversation);
 case 'QUEUE_RESOLVE':return queueResolve(conversation,msg.itemId,msg.outcome);
 case 'QUEUE_CLAIM':{if((await activeOperations(conversation)).length)return {ok:true,item:null,reason:'operations'};return queueClaim(conversation,msg.pageId,sender.tab?.id??null);}
 case 'QUEUE_OUTCOME':return queueOutcome(conversation,msg.itemId,msg.outcome,msg.error);
 // Sessions for a future UI: read, status, interrupt and close of this chat's sessions only.
 case 'SESSION_LIST':case 'SESSION_READ':case 'SESSION_STATUS':case 'SESSION_INTERRUPT':case 'SESSION_CLOSE':{
  if(!conversation)throw Error('Чат не определён.');await ensureNeeded();
  const method={SESSION_LIST:'session/list',SESSION_READ:'session/read',SESSION_STATUS:'session/status',SESSION_INTERRUPT:'session/interrupt',SESSION_CLOSE:'session/close'}[msg.type];
  return {ok:true,...await client.request(method,{_lumen:{conversation},sessionId:msg.sessionId,from:msg.from,maxChars:msg.maxChars,force:msg.force===true},30000)};}
 case 'SESSION_POLICY':await ensureNeeded();return {ok:true,...await client.request('agent/policy',{},10000)};
 case 'UPDATE_SETTINGS':{const clean={};for(const key of ['bridgeEnabled','autoSend','autoInject','reminder'])if(typeof msg.settings?.[key]==='boolean')clean[key]=msg.settings[key];for(const key of ['language','theme'])if(typeof msg.settings?.[key]==='string')clean[key]=msg.settings[key];for(const key of ['terminalPermission','sshPermission'])if(PERMISSIONS.includes(msg.settings?.[key]))clean[key]=msg.settings[key];if(Number.isFinite(msg.settings?.responseDelayMs))clean.responseDelayMs=Math.min(60000,Math.max(0,msg.settings.responseDelayMs));await update(clean);return {ok:true};}
 case 'SET_PERMISSION':case 'SET_ALL_PERMISSIONS':if(!PERMISSIONS.includes(msg.permission))throw Error('Invalid permission');await update({defaultPermission:msg.permission});return {ok:true};
 case 'PENDING_RESULTS':return {ok:true,entries:await readOutbox()};
 case 'QUEUE_RESULT':return {ok:true,entry:await queueOperationResult(msg.entry)};
 case 'RESULT_STATE':return deliveryState(msg.id,msg.state);
 case 'CLAIM_RESULT':return claimDelivery(msg.id);
 case 'ACK_RESULT':return ackDelivery(msg.id);
 case 'SLEEP':await new Promise(r=>setTimeout(r,Math.max(0,Math.min(30000,Number(msg.ms)||0))));return {ok:true};
 case 'RECONNECT':client.close();await ensureNeeded();return {ok:true};
 // The extension never switches tabs or windows by itself (old focusFallback settings included).
 case 'FOCUS_TAB':case 'RESTORE_FOCUS':return {ok:false,prev:null,error:'Переключение вкладок отключено.'};
 case 'DISCOVER':return {ok:true};
 default:return {ok:false,error:'Unsupported extension action'};
 }
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{handleMessage(msg,sender).then(reply,e=>reply({ok:false,error:e.message}));return true;});
let reloadPending=false;
async function closeWithoutChats(){
 if((await chrome.tabs.query({url:'https://chatgpt.com/*'})).length)return;
 client.close();
 // Reload only with no live ChatGPT content scripts. Drafts and running conversations
 // are never reloaded by the extension, and persisted delivery records stay intact.
 if(busyTotal()||reloadPending)return;
 try{const response=await fetch(chrome.runtime.getURL('build-info.json'),{cache:'no-store'});if(!response.ok)return;const installed=await response.json();if(!/^[a-f0-9]{64}$/.test(installed.revision)||installed.revision===revision)return;
  const liveTabs=await chrome.tabs.query({url:'https://chatgpt.com/*'});if(reloadPending||busyTotal()||liveTabs.length)return;
  reloadPending=true;chrome.runtime.reload();
 }catch{reloadPending=false; /* Installer may still be swapping the directory. */}
}
chrome.tabs.onRemoved.addListener(tabId=>{void recoverSending({tabId}).catch(()=>{});void closeWithoutChats();});
chrome.tabs.onUpdated.addListener((_id,change)=>{if(change.url)void closeWithoutChats();});
// No startup/autostart hook: an active page or explicit Start owns the lifetime.
