// Native Messaging framing, per-project stdio MCP executors and per-conversation context. No sockets, listeners or daemon.
//
// Conversation Context lives here, in the local component: each chat is bound to its own project (none by default),
// every tools/call names its conversation and the project it was registered with, and is refused if that is no
// longer the chat's project. One executor (MCP child) per project is reused by all chats bound to it; changing a
// chat's project never stops or redirects work already running in another executor.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {mkdir,readFile,rename,writeFile,stat} from 'node:fs/promises';
import {existsSync,watch} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {SessionManager,TERMINAL_TOOLS,SSH_TOOLS,isSessionTool,callSessionTool} from './native-sessions.mjs';
// Installed: <app>/native/native-agent.mjs. Source checkout (tests): <extension>/scripts/native/native-agent.mjs.
const here=path.dirname(fileURLToPath(import.meta.url));
const app=existsSync(path.join(here,'..','dist'))?path.resolve(here,'..'):path.resolve(here,'..','..');
const data=process.env.GPT_AGENT_DATA_DIR||path.join(process.env.LOCALAPPDATA,'INNVoices/GPT-Agent/native');
const bindingsFile=path.join(data,'conversations.json'),policyFile=path.join(data,'policy.json');
process.env.PATH=[path.join(app,'runtime'),path.join(app,'git/cmd'),process.env.PATH||''].join(path.delimiter);
const MAX_FRAME=1024*1024,MAX_EXECUTORS=6,MAX_BINDINGS=500,LEGACY='__default';
const VERSION='1.13.0';
const CONFLICT=-32010;
let input=Buffer.alloc(0),shuttingDown=false,bindings={},policy={terminal:{enabled:false},ssh:{enabled:false,profiles:{}}};
const executors=new Map(); // root -> {child, lines, pending:Set, ready, tools, lastUsed}
try{bindings=JSON.parse(await readFile(bindingsFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
try{policy={...policy,...JSON.parse(await readFile(policyFile,'utf8'))};}catch(e){if(e.code!=='ENOENT')throw e;}
// Earlier versions kept one global project; it stays available only to clients that do not name a conversation.
try{const legacy=JSON.parse(await readFile(path.join(data,'config.json'),'utf8'));if(legacy.workspaceRoot&&!bindings[LEGACY])bindings[LEGACY]={root:legacy.workspaceRoot,updatedAt:Date.now()};}catch{/* none */}

function send(message){let body=Buffer.from(JSON.stringify(message));if(body.length>MAX_FRAME){body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:message.id??null,error:{code:-32001,message:'Native result exceeds 1 MiB. Read a smaller range or request a bounded command result.'}}));}const size=Buffer.alloc(4);size.writeUInt32LE(body.length);process.stdout.write(Buffer.concat([size,body]));}
function error(id,message,code=-32000){send({jsonrpc:'2.0',id,error:{code,message}});}
const notify=(method,params)=>send({jsonrpc:'2.0',method,params});
async function atomicWrite(file,value){await mkdir(data,{recursive:true});const tmp=file+'.'+process.pid+'.tmp';await writeFile(tmp,JSON.stringify(value,null,2));await rename(tmp,file);}

const pendingSessionEvents=new Map();
const {minimalEnvironment}=await import(pathToFileURL(path.join(app,'dist/process/run-process.js')).href);
const sessions=new SessionManager({
  // Same minimal environment as run_job (no inherited secrets); OpenSSH finds ~/.ssh and ssh-agent through USERPROFILE.
  env:{...minimalEnvironment(),PATH:process.env.PATH,...(process.env.LUMEN_LINK_TEST_SSH&&process.env.LUMEN_MOCK_SSH_LOG?{LUMEN_MOCK_SSH_LOG:process.env.LUMEN_MOCK_SSH_LOG}:{})},
  policy:()=>({terminal:policy.terminal?.enabled===true,ssh:policy.ssh?.enabled===true,profiles:policy.ssh?.profiles??{}}),
  // Output arrives in many small chunks: one event per session at most every 250 ms (the UI reads output itself).
  onChange:session=>{const id=session.sessionId;const due=pendingSessionEvents.get(id);pendingSessionEvents.set(id,{session,timer:due?.timer??setTimeout(()=>{const last=pendingSessionEvents.get(id);pendingSessionEvents.delete(id);notify('lumen/session_changed',{session:last.session});},['closed','exited','failed','disconnected','host_key_rejected','auth_required'].includes(session.state)?0:250)});},
  ...(process.env.LUMEN_LINK_TEST_SSH?{ssh:JSON.parse(process.env.LUMEN_LINK_TEST_SSH)}:{}),
});

const aliases=new Map(); // temporary id → permanent id (this process)
const conversationOf=params=>{const value=params?._lumen?.conversation;if(value==null)return LEGACY;if(!/^[A-Za-z0-9_:.-]{1,120}$/.test(String(value)))throw Error('Invalid conversation id');return aliases.get(String(value))??String(value);};
const rootOf=conversation=>bindings[conversation]?.root??null;
async function saveBindings(){
  const entries=Object.entries(bindings).sort((a,b)=>b[1].updatedAt-a[1].updatedAt).slice(0,MAX_BINDINGS);
  bindings=Object.fromEntries(entries);await atomicWrite(bindingsFile,bindings);
}

async function executable(name){
 const candidates=[...(name==='cargo'?[path.join(process.env.USERPROFILE||'','.cargo/bin/cargo.exe')]:[]),...(process.env.PATH||'').split(path.delimiter).flatMap(dir=>[path.join(dir,name+'.exe'),path.join(dir,name+'.cmd')])];
 for(const candidate of candidates){try{if((await stat(candidate)).isFile())return candidate;}catch{}}
 return null;
}
// Owner-edited settings next to policy.json (never written by the extension or the model):
//   upstreams.json  {upstreams:[...], allowUpstreamWrites}  — remote MCP servers (IDA over HTTP, Agent Bridge over OpenSSH stdio)
//   limits.json     {maxCommandMs, maxOutputBytes, ...}      — limits of run_job and file tools
// Tokens live in Windows Credential Manager (tokenKey), not in these files.
const upstreamsFile=path.join(data,'upstreams.json'),limitsFile=path.join(data,'limits.json');
async function readOwnerJson(file){try{const value=JSON.parse((await readFile(file,'utf8')).replace(/^﻿/,''));return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch(e){if(e.code==='ENOENT')return {};throw Error(`${path.basename(file)}: ${e.message}`);}}
const LIMIT_KEYS=['maxCommandMs','maxOutputBytes','maxConcurrentJobs','maxQueuedJobs','readMaxBytes','searchMaxFiles','maxSearchBytes'];
async function buildConfig(root){
 const commands={node:process.execPath};
 const names=['python','npm','pnpm','dotnet','cmake','ninja','cargo','rustc'];
 const found=await Promise.all(names.map(executable));
 names.forEach((name,index)=>{if(found[index])commands[name]=found[index];});
 const remote=await readOwnerJson(upstreamsFile),limits=await readOwnerJson(limitsFile);
 // Builds of a large project take longer than the generic 10 minutes; output keeps head and tail (1 MiB).
 const config={profile:'chatgpt-business',workspaceRoot:root,allowGitCommit:true,allowGitNetwork:true,commandAllowlist:commands,maxCommandMs:3*3600_000,maxOutputBytes:1024*1024,
  upstreams:Array.isArray(remote.upstreams)?remote.upstreams:[],allowUpstreamWrites:remote.allowUpstreamWrites===true};
 for(const key of LIMIT_KEYS)if(Number.isFinite(limits[key]))config[key]=limits[key];
 return config;
}
async function validateRoot(root){
 if(!path.isAbsolute(root)||!(await stat(root)).isDirectory())throw Error('Выберите существующую папку проекта.');
 // Use the existing guard rather than inventing a separate path policy.
 const {WorkspaceGuard}=await import(pathToFileURL(path.join(app,'dist/security/path-guard.js')).href);
 await WorkspaceGuard.create(root);
 return path.resolve(root);
}

/**
 * One MCP child per project, started lazily, initialized by the agent itself and reused by every chat bound to it.
 * Concurrent first calls share one start: the entry is registered before anything is awaited.
 */
const starting=new Map();let executorStarts=0,reservedSlots=0;
function executor(root){
 const ex=executors.get(root);
 // An executor started with older settings is replaced as soon as it is idle.
 if(ex&&ex.stale)return retireStale().then(()=>{if(executors.get(root)!==ex)return executor(root);ex.lastUsed=Date.now();return ex.ready.then(()=>ex);});
 if(ex){ex.lastUsed=Date.now();return ex.ready.then(()=>ex);}
 if(!starting.has(root))starting.set(root,startExecutor(root).finally(()=>starting.delete(root)));
 return starting.get(root);
}
async function startExecutor(root){
 // Reserve a slot before configuration I/O: concurrent first calls for different roots share the same limit.
 if(executors.size+reservedSlots>=MAX_EXECUTORS){
  const candidates=[...executors.values()].sort((a,b)=>a.lastUsed-b.lastUsed);
  for(const idle of candidates){
   if(Date.now()-idle.lastUsed>10*60_000&&await executorIdle(idle)&&canStop(idle)&&Date.now()-idle.lastUsed>10*60_000)stopExecutor(idle.root);
   if(executors.size+reservedSlots<MAX_EXECUTORS)break;
  }
  if(executors.size+reservedSlots>=MAX_EXECUTORS)throw Object.assign(Error('Открыто слишком много проектов одновременно. Дождитесь завершения работы в других чатах.'),{code:CONFLICT});
 }
 reservedSlots++;
 let child,ex;
 try{
  const configFile=path.join(data,'executors',createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,16)+'.json');
  await mkdir(path.dirname(configFile),{recursive:true});await atomicWrite(configFile,await buildConfig(root));
  child=spawn(process.execPath,[path.join(app,'dist/cli.js'),'--config',configFile],{cwd:app,windowsHide:true,stdio:['pipe','pipe','pipe'],env:process.env});
  ex={root,child,pending:new Map(),internal:new Map(),activeJobs:new Set(),lastUsed:Date.now(),tools:[]};
  executors.set(root,ex);executorStarts++;
 }finally{reservedSlots--;}
 const lines=createInterface({input:child.stdout});
 lines.on('line',line=>{let packet;try{packet=JSON.parse(line);}catch{return;}
  if(packet.id!=null&&ex.internal.has(packet.id)){const w=ex.internal.get(packet.id);ex.internal.delete(packet.id);packet.error?w.reject(Error(packet.error.message)):w.resolve(packet.result);return;}
  if(packet.id!=null&&ex.pending.has(packet.id)){const call=ex.pending.get(packet.id);ex.pending.delete(packet.id);if(call.name==='run_job'||JOB_TOOLS.has(call.name))rememberJob(packet.result,ex,call);send({...packet,id:call.outer});if(ex.stale&&!ex.pending.size)void retireStale().catch(()=>{});}
 });
 child.stderr.on('data',()=>{}); // stdout is protocol-only; no unbounded log accumulation.
 const fail=message=>{for(const call of ex.pending.values())error(call.outer,message);ex.pending.clear();for(const w of ex.internal.values())w.reject(Error(message));ex.internal.clear();};
 child.stdin.on('error',e=>fail(e.message));
 child.on('error',e=>fail(e.message));
 child.on('close',()=>{if(executors.get(root)===ex)executors.delete(root);fail('Локальный исполнитель завершился. Исход операции проверьте перед повтором.');});
 let next=0;
 ex.call=(method,params)=>new Promise((resolve,reject)=>{const id='lumen-'+(++next);ex.internal.set(id,{resolve,reject});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
 ex.ready=(async()=>{
  await ex.call('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'lumen-link-native',version:VERSION}});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  ex.tools=(await ex.call('tools/list',{})).tools??[];
 })();
 try{await ex.ready;}catch(e){stopExecutor(root);throw e;}
 return ex;
}
function stopExecutor(root){const ex=executors.get(root);if(!ex)return;executors.delete(root);try{ex.child.stdin.end();ex.child.kill();}catch{}}
// Jobs belong to the executor that started them, for the chat that started them: job_wait/status/result/cancel
// reach it even after the chat changed projects or the local wait budget ended.
const jobOwners=new Map();
const JOB_TOOLS=new Set(['job_wait','job_status','job_result','job_cancel']);
function rememberJob(result,ex,call){
 if(!call.conversation||result?.isError||(call.name!=='run_job'&&!JOB_TOOLS.has(call.name)))return;
 let job;try{job=JSON.parse(result?.content?.find(c=>c.type==='text')?.text??'');}catch{return;}
 if(typeof job?.jobId!=='string'||!/^[0-9a-f-]{36}$/i.test(job.jobId))return;
 if(['completed','failed','cancelled'].includes(job.state))ex.activeJobs.delete(job.jobId);
 if(call.name!=='run_job')return;
 if(['queued','running'].includes(job.state))ex.activeJobs.add(job.jobId);
 jobOwners.set(job.jobId,{root:ex.root,conversation:call.conversation});
 if(jobOwners.size>2000){
  for(const [id,owner] of jobOwners)if(!executors.get(owner.root)?.activeJobs.has(id)){jobOwners.delete(id);break;}
 }
}
let outerSeq=0;
function forward(ex,packet,conversation=null){
 if(executors.get(ex.root)!==ex||!ex.child.stdin.writable)return error(packet.id,'Исполнитель уже закрыт. Операция не выполнялась.',CONFLICT);
 const inner='c'+(++outerSeq);ex.pending.set(inner,{outer:packet.id,conversation,name:packet.params?.name});ex.lastUsed=Date.now();
 const {_lumen,...params}=packet.params??{};
 ex.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:inner,method:packet.method,params})+'\n');
}
const sessionTools=()=>[...(policy.terminal?.enabled===true?TERMINAL_TOOLS:[]),...(policy.ssh?.enabled===true?SSH_TOOLS:[])];

async function receive(packet){
 if(!packet||packet.jsonrpc!=='2.0'||typeof packet.method!=='string')return;
 const reply=result=>send({jsonrpc:'2.0',id:packet.id,result});
 const conversation=conversationOf(packet.params);
 switch(packet.method){
 case 'agent/status':return reply({version:VERSION,workspaceRoot:rootOf(conversation),conversation,pid:process.pid,transport:'native',active:executors.size>0,executors:[...executors.keys()],executorStarts,policy:{terminal:policy.terminal?.enabled===true,ssh:policy.ssh?.enabled===true}});
 case 'agent/set_workspace':{
  const root=packet.params?.root;if(!root)return reply({cancelled:true,workspaceRoot:rootOf(conversation)});
  const resolved=await validateRoot(root);
  bindings[conversation]={root:resolved,updatedAt:Date.now()};await saveBindings();
  notify('lumen/conversation_changed',{conversation,workspaceRoot:resolved});
  return reply({ok:true,workspaceRoot:resolved,conversation});
 }
 case 'agent/clear_workspace':{delete bindings[conversation];await saveBindings();notify('lumen/conversation_changed',{conversation,workspaceRoot:null});return reply({ok:true,workspaceRoot:null,conversation});}
 case 'agent/conversation_rename':{
  // A new chat gets its permanent id: its temporary context moves once; an existing permanent binding wins.
  const from=String(packet.params?.from??''),to=conversationOf({_lumen:{conversation:packet.params?.to}});
  if(!/^[A-Za-z0-9_:.-]{1,120}$/.test(from))throw Error('Invalid conversation id');
  if(from===to)return reply({ok:true,workspaceRoot:rootOf(to),conversation:to});
  if(bindings[from]&&!bindings[to])bindings[to]={...bindings[from],updatedAt:Date.now()};
  delete bindings[from];aliases.set(from,to);await saveBindings();sessions.rename(from,to);
  notify('lumen/conversation_changed',{conversation:to,workspaceRoot:rootOf(to),renamedFrom:from});
  return reply({ok:true,conversation:to,workspaceRoot:rootOf(to)});
 }
 case 'agent/policy':return reply({terminal:policy.terminal?.enabled===true,ssh:policy.ssh?.enabled===true,profiles:sessions.profiles()});
 case 'agent/policy_set':{
  // Enables or disables the session kinds. SSH profiles are edited by the owner in policy.json only.
  for(const kind of ['terminal','ssh'])if(typeof packet.params?.[kind]==='boolean')policy[kind]={...(policy[kind]??{}),enabled:packet.params[kind]};
  await atomicWrite(policyFile,policy);return reply({terminal:policy.terminal?.enabled===true,ssh:policy.ssh?.enabled===true});
 }
 case 'session/list':return reply({sessions:sessions.list(conversation)});
 case 'session/read':return reply(sessions.read(conversation,packet.params?.sessionId,{from:packet.params?.from,max:packet.params?.maxChars??16000}));
 case 'session/status':return reply(sessions.status(conversation,packet.params?.sessionId));
 case 'session/interrupt':return reply(await sessions.interrupt(conversation,packet.params?.sessionId,{force:packet.params?.force===true}));
 case 'session/close':return reply(await sessions.close(conversation,packet.params?.sessionId));
 case 'initialize':return reply({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'lumen-link-native',version:VERSION}});
 case 'notifications/initialized':return;
 case 'ping':return reply({});
 case 'tools/list':{
  const root=rootOf(conversation);if(!root)return reply({tools:[],workspaceRoot:null});
  const ex=await executor(root);return reply({tools:[...ex.tools,...sessionTools()],workspaceRoot:root});
 }
 case 'tools/call':{
  // A job belongs to the chat that started it: its id is checked here, before any executor sees the call, so two
  // chats of the same project never reach each other's jobs.
  if(JOB_TOOLS.has(packet.params?.name)){
   const job=jobOwners.get(String(packet.params?.arguments?.jobId??''));
   if(!job||(aliases.get(job.conversation)??job.conversation)!==conversation)return error(packet.id,'Команда с таким jobId не найдена в этом чате. Операция не выполнялась.',CONFLICT);
   const owner=executors.get(job.root);
   if(!owner)return error(packet.id,'Исполнитель этой команды уже закрыт. Операция не выполнялась.',CONFLICT);
   return forward(owner,packet,conversation);
  }
  const root=rootOf(conversation),expected=packet.params?._lumen?.workspaceRoot;
  if(!root)return error(packet.id,'У этого чата не выбран проект. Операция не выполнялась.',CONFLICT);
  if(expected!==undefined&&path.resolve(String(expected??''))!==root)return error(packet.id,'Проект чата изменился после регистрации операции. Операция не выполнялась.',CONFLICT);
  const name=packet.params?.name;
  if(isSessionTool(name)){
   if(!sessionTools().some(t=>t.name===name))return error(packet.id,'Инструмент сессий отключён политикой Lumen Link. Операция не выполнялась.',CONFLICT);
   try{return reply(await callSessionTool(sessions,{conversation,workspaceRoot:root},name,packet.params?.arguments??{}));}
   catch(e){return reply({content:[{type:'text',text:e.message}],isError:true});}
  }
  const ex=await executor(root);
  return forward(ex,packet,conversation);
 }
 case 'notifications/cancelled':for(const ex of executors.values())ex.child.stdin.write(JSON.stringify(packet)+'\n');return;
 default:throw Error('Unsupported native MCP method');
 }
}
// Owner settings changed on disk (Lumen Link.exe or an editor) apply without restarting Chrome:
// policy.json at once; upstreams.json/limits.json — idle executors are retired now and the next call starts one with the
// new settings, busy ones as soon as their calls and jobs end. The extension is told to re-read the tool list.
const POLICY_DEFAULT=()=>({terminal:{enabled:false},ssh:{enabled:false,profiles:{}}});
let settingsSig=null,reloadTimer=null;
async function settingsSignature(){const read=f=>readOwnerJson(f).catch(e=>String(e.message));return JSON.stringify([await read(upstreamsFile),await read(limitsFile)]);}
function canStop(ex){return executors.get(ex.root)===ex&&!starting.has(ex.root)&&!ex.pending.size&&!ex.internal.size&&!ex.activeJobs.size;}
async function executorIdle(ex){
 if(starting.has(ex.root)||ex.pending.size||ex.internal.size)return false;
 for(const jobId of ex.activeJobs){
  try{
   const result=await ex.call('tools/call',{name:'job_status',arguments:{jobId}});
   const text=result?.content?.find(c=>c.type==='text')?.text;
   if(result?.isError){
    if(text!==`Unknown job id: ${jobId}`)return false;
   }else if(!['completed','failed','cancelled'].includes(JSON.parse(text).state))return false;
   ex.activeJobs.delete(jobId);
  }catch{return false;}
 }
 return canStop(ex);
}
async function retireStale(){for(const ex of [...executors.values()])if(ex.stale&&await executorIdle(ex)&&canStop(ex))stopExecutor(ex.root);}
async function reloadSettings(){
 try{policy={...POLICY_DEFAULT(),...JSON.parse((await readFile(policyFile,'utf8')).replace(/^﻿/,''))};}
 catch(e){if(e.code==='ENOENT')policy=POLICY_DEFAULT();/* a half-written file keeps the previous policy */}
 const sig=await settingsSignature();
 if(sig!==settingsSig){settingsSig=sig;for(const ex of executors.values())ex.stale=true;await retireStale();}
 send({jsonrpc:'2.0',method:'lumen/tools_changed',params:{}});
}
settingsSig=await settingsSignature();
try{await mkdir(data,{recursive:true});watch(data,(event,name)=>{if(!['policy.json','upstreams.json','limits.json'].includes(String(name)))return;clearTimeout(reloadTimer);reloadTimer=setTimeout(()=>void reloadSettings().catch(()=>{}),300);}).on('error',()=>{});}catch{/* settings then apply on the next start */}
let control=Promise.resolve();
process.stdin.on('data',chunk=>{
 input=Buffer.concat([input,chunk]);
 while(input.length>=4){const size=input.readUInt32LE(0);if(!size||size>MAX_FRAME){process.exit(2);return;}if(input.length<4+size)break;
  let packet;try{packet=JSON.parse(input.subarray(4,4+size).toString('utf8'));}catch{process.exit(2);return;}input=input.subarray(4+size);
  // Control methods stay ordered; tool calls and session I/O run concurrently so a long command never blocks other chats.
  const run=()=>receive(packet).catch(e=>error(packet.id??null,e.message,e.code??-32000));
  if(['tools/call','session/read','session/status','session/interrupt','session/close'].includes(packet.method))control.then(run);
  else control=control.then(run);
 }
});
async function shutdown(){if(shuttingDown)return;shuttingDown=true;for(const root of [...executors.keys()])stopExecutor(root);await sessions.closeAll();process.exit(0);}
process.stdin.on('end',shutdown);process.stdin.on('error',shutdown);process.stdout.on('error',shutdown);process.on('SIGTERM',shutdown);
