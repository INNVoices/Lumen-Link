// The real local component (scripts/native/native-agent.mjs) over Native Messaging framing, in temporary folders.
// Projects, data and terminals are temporary; SSH uses tests/mock-ssh.mjs (no network, no real keys).
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const repo=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(path.join(os.tmpdir(),'lumen-link-agent-'));
const data=path.join(temp,'data'),one=path.join(temp,'project-one'),two=path.join(temp,'project-two'),sshLog=path.join(temp,'ssh.log');
for(const dir of [data,one,two])await mkdir(dir,{recursive:true});
await writeFile(path.join(one,'marker.txt'),'one');await writeFile(path.join(two,'marker.txt'),'two');
await writeFile(path.join(data,'policy.json'),JSON.stringify({terminal:{enabled:false},ssh:{enabled:true,profiles:{lab:{host:'lab.test',user:'deploy',port:2222},badkey:{host:'srv.badkey'},auth:{host:'srv.auth'}}}}));

class Agent{
  constructor({dataDir=data,nodeArgs=[]}={}){
    this.next=0;this.pending=new Map();this.notes=[];this.buf=Buffer.alloc(0);
    this.child=spawn(process.execPath,[...nodeArgs,path.join(repo,'scripts/native/native-agent.mjs')],{env:{...process.env,GPT_AGENT_DATA_DIR:dataDir,LUMEN_LINK_TEST_SSH:JSON.stringify([process.execPath,path.join(repo,'tests/mock-ssh.mjs')]),LUMEN_MOCK_SSH_LOG:sshLog},windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.stderr='';this.child.stderr.on('data',b=>this.stderr+=b);
    this.child.on('exit',code=>{for(const p of this.pending.values())p.reject(Error('agent exited '+code+' '+this.stderr));this.pending.clear();});
    this.child.stdout.on('data',chunk=>{this.buf=Buffer.concat([this.buf,chunk]);while(this.buf.length>=4){const n=this.buf.readUInt32LE(0);if(this.buf.length<4+n)break;const msg=JSON.parse(this.buf.subarray(4,4+n).toString('utf8'));this.buf=this.buf.subarray(4+n);
      if(msg.id==null){this.notes.push(msg);continue;}const p=this.pending.get(msg.id);if(!p)continue;this.pending.delete(msg.id);msg.error?p.reject(Object.assign(Error(msg.error.message),{code:msg.error.code})):p.resolve(msg.result);}});
  }
  request(method,params={}){const id=++this.next;const body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id,method,params}));const head=Buffer.alloc(4);head.writeUInt32LE(body.length);
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('timeout '+method+' '+this.stderr)),60000);this.pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});this.child.stdin.write(Buffer.concat([head,body]));});}
  tool(conversation,name,args={},workspaceRoot){return this.request('tools/call',{name,arguments:args,_lumen:{conversation,...(workspaceRoot!==undefined?{workspaceRoot}:{})}});}
  async json(conversation,name,args,root){const r=await this.tool(conversation,name,args,root);return {...JSON.parse(r.content[0].text),isError:r.isError===true};}
  close(){const exited=new Promise(r=>this.child.once('exit',r));this.child.stdin.end();return exited;}
}
const A='c_chat-a',B='c_chat-b';
let agent=new Agent();
test.after(async()=>{await agent.close().catch(()=>{});await rm(temp,{recursive:true,force:true}).catch(()=>{});});

test('1-2: two chats with different projects are isolated; a new chat inherits nothing',async()=>{
  await agent.request('agent/set_workspace',{root:one,_lumen:{conversation:A}});
  await agent.request('agent/set_workspace',{root:two,_lumen:{conversation:B}});
  const a=await agent.json(A,'workspace_read_file',{path:'marker.txt'},one),b=await agent.json(B,'workspace_read_file',{path:'marker.txt'},two);
  assert.match(a.content,/one/);assert.match(b.content,/two/);
  await assert.rejects(agent.tool(A,'workspace_read_file',{path:'marker.txt'},two),e=>e.code===-32010,'An operation registered for another project is refused, not redirected');
  const fresh=await agent.request('agent/status',{_lumen:{conversation:'t_newchat'}});
  assert.equal(fresh.workspaceRoot,null,'A new chat has no project');
  assert.deepEqual((await agent.request('tools/list',{_lumen:{conversation:'t_newchat'}})).tools,[]);
  await assert.rejects(agent.tool('t_newchat','workspace_info'),e=>e.code===-32010);
  assert.equal((await agent.request('agent/status',{_lumen:{conversation:A}})).executors.length,2,'One executor per project, reused');
});

test('3: a temporary chat context moves to its permanent id once',async()=>{
  await agent.request('agent/set_workspace',{root:two,_lumen:{conversation:'t_draft'}});
  const moved=await agent.request('agent/conversation_rename',{from:'t_draft',to:'c_saved'});
  assert.equal(moved.workspaceRoot,two);
  const saved=JSON.parse(await readFile(path.join(data,'conversations.json'),'utf8'));
  assert.equal(saved.t_draft,undefined,'No duplicate binding left behind');assert.equal(saved.c_saved.root,two);
  assert.equal((await agent.request('agent/status',{_lumen:{conversation:'t_draft'}})).conversation,'c_saved','A call still in flight under the old id reaches the renamed chat');
  const again=await agent.request('agent/conversation_rename',{from:'t_draft',to:'c_saved'});assert.equal(again.workspaceRoot,two,'Repeated rename is harmless');
});

test('5: changing a chat project does not redirect a running command',async()=>{
  const script="setTimeout(()=>require('fs').writeFileSync('done.txt','finished'),2500)";
  const job=await agent.json(A,'run_job',{program:'node',args:['-e',script],waitMs:0},one);
  assert.equal(job.available,false);
  await agent.request('agent/set_workspace',{root:two,_lumen:{conversation:A}});
  await assert.rejects(agent.tool(A,'workspace_read_file',{path:'marker.txt'},one),e=>e.code===-32010,'Calls registered for the old project are refused');
  await new Promise(r=>setTimeout(r,3500));
  assert.equal(await readFile(path.join(one,'done.txt'),'utf8'),'finished','The command finished in its own project');
  assert.equal(existsSync(path.join(two,'done.txt')),false);
  await agent.request('agent/set_workspace',{root:one,_lumen:{conversation:A}});
});

test('terminal tools need their own local policy',async()=>{
  assert.equal((await agent.request('tools/list',{_lumen:{conversation:A}})).tools.some(t=>t.name==='terminal_open'),false);
  await assert.rejects(agent.tool(A,'terminal_open',{},one),e=>e.code===-32010);
  await agent.request('agent/policy_set',{terminal:true});
  assert.ok((await agent.request('tools/list',{_lumen:{conversation:A}})).tools.some(t=>t.name==='terminal_open'));
});

const requiresWindows={skip:process.platform!=='win32'&&'requires Windows PowerShell and taskkill'};

test('9-10: persistent terminal keeps folder, environment and shell variables between commands',requiresWindows,async()=>{
  const opened=await agent.json(A,'terminal_open',{},one);
  assert.match(opened.sessionId,/^ses_[0-9a-f]{16}$/);assert.equal(opened.state,'ready');assert.equal(opened.cwd,one);
  const id=opened.sessionId;
  await mkdir(path.join(one,'sub'),{recursive:true});
  await agent.json(A,'terminal_run',{sessionId:id,command:'cd sub; $env:LUMEN_T = "значение"; $counter = 41'},one);
  const r=await agent.json(A,'terminal_run',{sessionId:id,command:'(Get-Location).Path; $env:LUMEN_T; $counter + 1'},one);
  assert.equal(r.command.state,'done');assert.match(r.output,/sub/);assert.match(r.output,/значение/);assert.match(r.output,/42/);
  const code=await agent.json(A,'terminal_run',{sessionId:id,command:'node -e "process.exit(3)"'},one);
  assert.equal(code.command.exitCode,3);assert.equal(code.command.success,false);
  const ps=await agent.json(A,'terminal_run',{sessionId:id,command:'Write-Output ok'},one);
  assert.equal(ps.command.exitCode,null,'No invented exit code for a cmdlet');assert.equal(ps.command.success,true);
  // 6: a page reload is just another client request; the session is still listed for the chat.
  assert.ok((await agent.request('session/list',{_lumen:{conversation:A}})).sessions.some(s=>s.sessionId===id));
});

test('11: long command is interrupted; the shell survives',requiresWindows,async()=>{
  const id=(await agent.request('session/list',{_lumen:{conversation:A}})).sessions[0].sessionId;
  const started=await agent.json(A,'terminal_run',{sessionId:id,command:'node -e "setTimeout(()=>{},60000)"',waitMs:500},one);
  assert.equal(started.command.state,'running');assert.equal(started.state,'busy');
  const second=await agent.tool(A,'terminal_run',{sessionId:id,command:'Write-Output second'},one);
  assert.equal(second.isError,true,'A second command is refused while busy');assert.match(second.content[0].text,/занята/);
  const stopped=await agent.json(A,'terminal_interrupt',{sessionId:id},one);
  assert.equal(stopped.interrupted,true);assert.equal(stopped.command.state,'done');
  const after=await agent.json(A,'terminal_run',{sessionId:id,command:'$env:LUMEN_T'},one);
  assert.match(after.output,/значение/,'State survives the interrupt');
  const inShell=await agent.json(A,'terminal_run',{sessionId:id,command:'Start-Sleep -Seconds 60',waitMs:300},one);
  assert.equal(inShell.command.state,'running');
  const refused=await agent.json(A,'terminal_interrupt',{sessionId:id},one);
  assert.equal(refused.interrupted,false,'A cmdlet inside the shell is not reported as interrupted');
  const forced=await agent.json(A,'terminal_interrupt',{sessionId:id,force:true},one);
  assert.equal(forced.interrupted,true);assert.notEqual(forced.state,'ready');assert.equal(forced.command.state,'unknown','No invented result for a killed command');
  await agent.json(A,'terminal_close',{sessionId:id},one);
  assert.equal((await agent.request('session/list',{_lumen:{conversation:A}})).sessions.length,0);
});

test('12: large output is bounded and read in chunks',requiresWindows,async()=>{
  const id=(await agent.json(A,'terminal_open',{},one)).sessionId;
  const r=await agent.json(A,'terminal_run',{sessionId:id,command:'node -e "process.stdout.write(\'x\'.repeat(3000000))"',waitMs:20000},one);
  assert.equal(r.command.state,'done');
  assert.ok(r.output.length<=4200,'The model receives a bounded slice');
  const status=await agent.json(A,'terminal_status',{sessionId:id},one);
  assert.ok(status.buffer.dropped>=1_900_000,'Old output is dropped from memory');
  assert.ok(status.buffer.end-status.buffer.start<=1_000_000);
  const chunk=await agent.json(A,'terminal_read',{sessionId:id,from:status.buffer.start,maxChars:5000},one);
  assert.equal(chunk.text.length,5000);assert.equal(chunk.next,status.buffer.start+5000);
  const old=await agent.json(A,'terminal_read',{sessionId:id,from:0,maxChars:10},one);
  assert.equal(old.dropped,status.buffer.start,'Reading dropped output reports what was lost');
  await agent.json(A,'terminal_close',{sessionId:id},one);
});

test('13: terminals of different chats never mix input or output',requiresWindows,async()=>{
  await agent.request('agent/set_workspace',{root:two,_lumen:{conversation:B}});
  const a=(await agent.json(A,'terminal_open',{},one)).sessionId,b=(await agent.json(B,'terminal_open',{},two)).sessionId;
  const [ra,rb]=await Promise.all([agent.json(A,'terminal_run',{sessionId:a,command:'Write-Output from-a; (Get-Location).Path'},one),agent.json(B,'terminal_run',{sessionId:b,command:'Write-Output from-b; (Get-Location).Path'},two)]);
  assert.match(ra.output,/from-a/);assert.doesNotMatch(ra.output,/from-b/);assert.match(ra.output,/project-one/);
  assert.match(rb.output,/from-b/);assert.doesNotMatch(rb.output,/from-a/);assert.match(rb.output,/project-two/);
  const foreign=await agent.tool(B,'terminal_run',{sessionId:a,command:'Write-Output hijack'},two);
  assert.equal(foreign.isError,true,'A chat cannot use another chat\'s session');
  assert.ok((await agent.request('session/list',{_lumen:{conversation:B}})).sessions.every(s=>s.sessionId!==a));
  await agent.json(A,'terminal_close',{sessionId:a},one);await agent.json(B,'terminal_close',{sessionId:b},two);
});

test('14: SSH session lifecycle through the fixed OpenSSH command line (mock ssh, no network)',async()=>{
  const profiles=await agent.json(A,'ssh_profiles',{},one);
  assert.deepEqual(profiles.profiles.map(p=>p.profile).sort(),['auth','badkey','lab']);
  const unknown=await agent.tool(A,'ssh_connect',{profile:'prod -oProxyCommand=calc'},one);
  assert.equal(unknown.isError,true,'Only owner-approved profiles');
  const s=await agent.json(A,'ssh_connect',{profile:'lab'},one);
  assert.equal(s.state,'ready');assert.deepEqual(s.target,{profile:'lab',host:'lab.test'});
  const args=JSON.parse((await readFile(sshLog,'utf8')).split('\n')[0]).args;
  assert.deepEqual(args.slice(-2),['--','lab.test']);
  for(const required of ['-tt','BatchMode=yes','StrictHostKeyChecking=yes','-p','2222','-l','deploy'])assert.ok(args.includes(required),required);
  await agent.json(A,'ssh_run',{sessionId:s.sessionId,command:'export APP=lumen'},one);
  const echoed=await agent.json(A,'ssh_run',{sessionId:s.sessionId,command:'echo $APP'},one);
  assert.match(echoed.output,/lumen/);assert.equal(echoed.command.exitCode,0);assert.match(echoed.untrusted,/данные/);
  const failed=await agent.json(A,'ssh_run',{sessionId:s.sessionId,command:'false'},one);assert.equal(failed.command.exitCode,1);
  const slow=await agent.json(A,'ssh_run',{sessionId:s.sessionId,command:'sleep 30',waitMs:300},one);assert.equal(slow.command.state,'running');
  const ctrlc=await agent.json(A,'ssh_interrupt',{sessionId:s.sessionId},one);assert.equal(ctrlc.interrupted,true);assert.equal(ctrlc.command.exitCode,130);
  assert.equal((await agent.tool(A,'terminal_run',{sessionId:s.sessionId,command:'echo x'},one)).isError,true,'SSH sessions only through ssh_* tools');
  const closed=await agent.json(A,'ssh_disconnect',{sessionId:s.sessionId},one);assert.equal(closed.state,'closed');
});

test('15: unknown or changed host key, auth and a dropped connection fail safely without replay',async()=>{
  const key=await agent.json(A,'ssh_connect',{profile:'badkey'},one);
  assert.equal(key.state,'host_key_rejected');assert.equal(key.isError,true);assert.match(key.error,/вручную/);
  const auth=await agent.json(A,'ssh_connect',{profile:'auth'},one);
  assert.equal(auth.state,'auth_required');assert.doesNotMatch(JSON.stringify(auth),/password/i);
  const s=await agent.json(A,'ssh_connect',{profile:'lab'},one);
  const before=(await readFile(sshLog,'utf8')).split('\n').filter(l=>l.includes('"drop"')).length;
  const dropped=await agent.json(A,'ssh_run',{sessionId:s.sessionId,command:'drop'},one);
  assert.equal(dropped.state,'disconnected');assert.equal(dropped.command.state,'unknown','Outcome unknown, not invented');
  await new Promise(r=>setTimeout(r,500));
  const after=(await readFile(sshLog,'utf8')).split('\n').filter(l=>l.includes('"drop"')).length;
  assert.equal(after-before,1,'The command was sent once and never repeated');
  assert.equal((await agent.tool(A,'ssh_run',{sessionId:s.sessionId,command:'echo again'},one)).isError,true,'No automatic reconnect');
  await agent.json(A,'ssh_disconnect',{sessionId:s.sessionId},one);
});

test('a running job follows a draft chat to its permanent id',async()=>{
  const draft='t_job_rename',saved='c_job_rename';
  await agent.request('agent/set_workspace',{root:one,_lumen:{conversation:draft}});
  const job=await agent.json(draft,'run_job',{program:'node',args:['-e',"console.log('renamed-job')"],waitMs:0},one);
  await agent.request('agent/conversation_rename',{from:draft,to:saved});
  const {workspaceRoot}=await agent.request('agent/conversation_rename',{from:saved,to:saved});
  assert.equal(workspaceRoot,one);
  const result=await agent.json(saved,'job_wait',{jobId:job.jobId,waitMs:5000},one);
  assert.equal(result.exitCode,0);assert.match(result.stdout,/renamed-job/);
});

test('6: the local wait of a started command reaches its original project after the chat switched',async()=>{
  const C='c_chat-c';await agent.request('agent/set_workspace',{root:one,_lumen:{conversation:C}});
  const ctx=root=>({_lumen:{conversation:C,workspaceRoot:root,operationId:'op_wait_follow'}});
  const started=await agent.request('tools/call',{name:'run_job',arguments:{program:'node',args:['-e',"setTimeout(()=>console.log('original-project-done'),1500)"],waitMs:0},...ctx(one)});
  const job=JSON.parse(started.content[0].text);assert.equal(job.available,false);
  await agent.request('agent/set_workspace',{root:two,_lumen:{conversation:C}});
  const waited=JSON.parse((await agent.request('tools/call',{name:'job_wait',arguments:{jobId:job.jobId,waitMs:10000},...ctx(one)})).content[0].text);
  assert.equal(waited.exitCode,0);assert.match(waited.stdout,/original-project-done/,'Result read from the executor that runs the command');
  // After the local wait budget the model asks again in a new operation: the job is found by its owner.
  const later=JSON.parse((await agent.request('tools/call',{name:'job_result',arguments:{jobId:job.jobId},_lumen:{conversation:C,workspaceRoot:two,operationId:'op_wait_later'}})).content[0].text);
  assert.match(later.stdout,/original-project-done/,'job_result of a new operation reaches the executor that owns the job');
  const foreign=await agent.tool(B,'job_result',{jobId:job.jobId},two).catch(e=>({rejected:e}));
  assert.ok(foreign.rejected||foreign.isError,'Another chat cannot reach the job');
  // Same project, other chat: refused before the executor (which knows the job) is asked.
  const E='c_chat-e';await agent.request('agent/set_workspace',{root:one,_lumen:{conversation:E}});
  await assert.rejects(agent.tool(E,'job_result',{jobId:job.jobId},one),e=>e.code===-32010&&/не найдена в этом чате/.test(e.message),'A chat of the same project cannot read the job of another chat');
  assert.doesNotMatch(JSON.stringify(foreign),/original-project-done/);
  await assert.rejects(agent.tool(C,'workspace_read_file',{path:'marker.txt'},one),e=>e.code===-32010,'Other new operations still follow the chat binding');
});

test('8: concurrent first calls for one project start one executor',async()=>{
  const three=path.join(temp,'project-three');await mkdir(three,{recursive:true});
  const D='c_chat-d';await agent.request('agent/set_workspace',{root:three,_lumen:{conversation:D}});
  const before=(await agent.request('agent/status',{_lumen:{conversation:D}})).executorStarts;
  await Promise.all(Array.from({length:4},()=>agent.request('tools/list',{_lumen:{conversation:D}})));
  assert.equal((await agent.request('agent/status',{_lumen:{conversation:D}})).executorStarts-before,1);
});

test('concurrent project starts respect the pool limit and a detached job survives idle eviction and settings reload',async(t)=>{
  const pool=path.join(temp,'pool'),poolData=path.join(pool,'data');
  const clock=path.join(pool,'clock.mjs'),advance=path.join(pool,'advance'),release=path.join(pool,'release');
  const projects=Array.from({length:7},(_,i)=>path.join(pool,'p'+i));
  await Promise.all([poolData,...projects].map(p=>mkdir(p,{recursive:true})));
  // Only the native host's clock advances. Its six MCP children and the command use real time.
  await writeFile(clock,`import {existsSync} from 'node:fs'; const now=Date.now; Date.now=()=>now()+(existsSync(${JSON.stringify(advance)})?660000:0);`);
  await writeFile(path.join(poolData,'limits.json'),JSON.stringify({maxConcurrentJobs:2}));
  const host=new Agent({dataDir:poolData,nodeArgs:['--import',pathToFileURL(clock).href]});
  t.after(async()=>{await writeFile(release,'done');await host.close();});
  for(const [i,root] of projects.entries())await host.request('agent/set_workspace',{root,_lumen:{conversation:'c_pool'+i}});
  const command=`const fs=require('fs'); const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(t);console.log('detached finished')}},50)`;
  const job=await host.json('c_pool0','run_job',{program:'node',args:['-e',command],waitMs:0},projects[0]);
  assert.equal(job.state,'running');
  // For old native hosts, this job falls outside the most recent 50 entries during settings retirement.
  for(let i=0;i<51;i++){
    const result=await host.json('c_pool0','run_job',{program:'node',args:['-e',''],waitMs:10000},projects[0]);
    assert.equal(result.exitCode,0);
  }
  const requests=await Promise.allSettled(projects.slice(1).map((root,i)=>host.tool('c_pool'+(i+1),'workspace_info',{},root)));
  assert.equal(requests.filter(r=>r.status==='fulfilled').length,5);
  const rejected=requests.findIndex(r=>r.status==='rejected');
  assert.equal(requests[rejected].reason.code,-32010);
  await writeFile(advance,'eleven minutes');
  const next=rejected+1;
  const opened=await host.json('c_pool'+next,'workspace_info',{},projects[next]);
  assert.equal(opened.root,await realpath(projects[next]));
  const status=await host.request('agent/status');
  assert.equal(status.executors.length,6);
  assert.ok(status.executors.includes(projects[0]),'The oldest project has a running job and stays alive');
  const marks=host.notes.length;
  await writeFile(path.join(poolData,'limits.json'),JSON.stringify({maxConcurrentJobs:2,maxQueuedJobs:7}));
  const deadline=Date.now()+10000;
  while(!host.notes.slice(marks).some(m=>m.method==='lumen/tools_changed')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
  assert.ok(host.notes.slice(marks).some(m=>m.method==='lumen/tools_changed'),'Settings actually reloaded');
  assert.deepEqual((await host.request('agent/status')).executors,[projects[0]],'Only the project with active work survives settings retirement');
  await writeFile(release,'done');
  const finished=await host.json('c_pool0','job_wait',{jobId:job.jobId,waitMs:5000},projects[0]);
  assert.equal(finished.exitCode,0);assert.match(finished.stdout,/detached finished/);
});

test('7: closing a session waits for the real exit; nested command states reach the Operation Store',requiresWindows,async()=>{
  const opened=await agent.json(A,'terminal_open',{},one);const pid=opened.pid;
  const r=await agent.tool(A,'terminal_run',{sessionId:opened.sessionId,command:'node -e "process.exit(4)"'},one);
  const {summarize}=await import(new URL('../vendor/web-mcp-bridge/background/operation-store.js',import.meta.url).href);
  const summary=summarize('terminal_run',r);
  assert.equal(summary.exitCode,4);assert.equal(summary.success,false);assert.equal(summary.commandState,'done');
  const closed=await agent.json(A,'terminal_close',{sessionId:opened.sessionId},one);
  assert.equal(closed.closed,true);
  assert.throws(()=>process.kill(pid,0),'The shell process is gone when the session reports closed');
});

test('6: bindings survive a restart of the local component; sessions are not replayed',async()=>{
  const opened=process.platform==='win32'?await agent.json(A,'terminal_open',{},one):await agent.json(A,'ssh_connect',{profile:'lab'},one);
  assert.equal(opened.state,'ready');const id=opened.sessionId;
  await agent.close();agent=new Agent();
  assert.equal((await agent.request('agent/status',{_lumen:{conversation:A}})).workspaceRoot,one);
  assert.equal((await agent.request('agent/status',{_lumen:{conversation:B}})).workspaceRoot,two);
  assert.equal((await agent.request('session/list',{_lumen:{conversation:A}})).sessions.some(s=>s.sessionId===id),false,'A new process starts no old session and repeats no command');
});

test('7: a failed taskkill is reported and the session is not reported closed',requiresWindows,async()=>{
  const {SessionManager}=await import(new URL('../scripts/native/native-sessions.mjs',import.meta.url).href);
  const m=new SessionManager({policy:()=>({terminal:true,ssh:false,profiles:{}})});
  const s=await m.openTerminal('c_kill',{cwd:temp});
  const realKill=m.kill.bind(m);m.kill=async()=>({ok:false,error:'Access is denied.'});
  const child=m.sessions.get(s.sessionId).child;const end=child.stdin.end.bind(child.stdin);child.stdin.end=()=>{};
  const result=await m.close('c_kill',s.sessionId);
  assert.equal(result.closed,false);assert.match(result.error,/Access is denied/);
  assert.equal(m.list('c_kill').length,1,'Still listed: the process is alive');
  m.kill=realKill;child.stdin.end=end;assert.equal((await m.close('c_kill',s.sessionId)).closed,true);
});
