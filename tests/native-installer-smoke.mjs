import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,stat,unlink} from 'node:fs/promises';
import path from 'node:path';
const exec=promisify(execFile),base=process.env.GPT_AGENT_SMOKE_ROOT||process.cwd(),root=path.join(base,'work/native-install-fixture'),data=path.join(base,'work/native-data-fixture'),project=path.join(base,'work/native-project-fixture-'+Date.now());
const installer=process.env.GPT_AGENT_INSTALLER||path.join(base,'outputs/GPT-Agent-Setup.exe');
const events=[];
async function setup(remove=false){const {stderr}=await exec(installer,['--silent','--test-mode','--root',root,...(remove?['--uninstall']:[])],{windowsHide:true});return stderr;}
class Session {
 constructor(){this.ids=0;this.pending=new Map();this.buf=Buffer.alloc(0);this.child=spawn(path.join(root,'app/GPT-Agent.NativeHost.exe'),['chrome-extension://niijahghpcnnpfpfegabgmkigfbhkmkd/'],{env:{...process.env,PATH:path.join(process.env.SystemRoot,'System32'),GPT_AGENT_DATA_DIR:data},windowsHide:true,stdio:['pipe','pipe','pipe']});this.stderr='';this.child.stderr.on('data',b=>this.stderr+=b);this.child.stdout.on('data',b=>{this.buf=Buffer.concat([this.buf,b]);while(this.buf.length>=4){const size=this.buf.readUInt32LE();if(this.buf.length<4+size)break;const msg=JSON.parse(this.buf.subarray(4,4+size));this.buf=this.buf.subarray(4+size);const p=this.pending.get(msg.id);if(p){clearTimeout(p.timer);this.pending.delete(msg.id);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result);}}});this.child.on('exit',()=>{for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('Host exited: '+this.stderr));}this.pending.clear();});}
 request(method,params={}){return new Promise((resolve,reject)=>{const id=++this.ids,body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id,method,params})),header=Buffer.alloc(4);header.writeUInt32LE(body.length);const timer=setTimeout(()=>reject(Error('timeout '+method+' '+this.stderr)),30000);this.pending.set(id,{resolve,reject,timer});this.child.stdin.write(Buffer.concat([header,body]));});}
 async tool(name,args={}){const result=await this.request('tools/call',{name,arguments:args});assert.notEqual(result.isError,true,JSON.stringify(result));try{return JSON.parse(result.content[0].text);}catch{return result.content[0].text;}}
 async initialize(){await this.request('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'native-fixture',version:'1'}});return this.request('tools/list');}
 async close(abrupt=false){const exited=new Promise(r=>this.child.once('exit',r));if(abrupt)this.child.kill();else this.child.stdin.end();await exited;}
}
async function gone(pid){for(let i=0;i<30;i++){try{process.kill(pid,0);}catch{return;}await new Promise(r=>setTimeout(r,100));}throw Error('Orphan process remains: '+pid);}
await mkdir(data,{recursive:true});await mkdir(project,{recursive:true});
await setup();events.push('isolated install: PASS');
const packagedManifest=JSON.parse(await readFile(path.join(root,'extension/manifest.json'),'utf8'));assert.ok(packagedManifest.permissions.includes('nativeMessaging'));assert.ok(!packagedManifest.host_permissions.some(p=>p.includes('localhost')||p.includes('127.0.0.1')));
const host=new Session();const status=await host.request('agent/status');assert.equal(status.transport,'native');const nativePid=status.pid;
await host.request('agent/set_workspace',{root:project});const tools=await host.initialize();assert.ok(tools.tools.some(t=>t.name==='git_push'));events.push('real native framing / MCP discovery: PASS');
// Conversation context through the real host: each chat has its own project; a call for another project is refused.
const other=project+'-other';await mkdir(other,{recursive:true});
await host.request('agent/set_workspace',{root:project,_lumen:{conversation:'c_smoke_a'}});await host.request('agent/set_workspace',{root:other,_lumen:{conversation:'c_smoke_b'}});
const infoA=JSON.parse((await host.request('tools/call',{name:'workspace_info',arguments:{},_lumen:{conversation:'c_smoke_a',workspaceRoot:project}})).content[0].text);
const infoB=JSON.parse((await host.request('tools/call',{name:'workspace_info',arguments:{},_lumen:{conversation:'c_smoke_b',workspaceRoot:other}})).content[0].text);
assert.equal(infoA.root.toLowerCase(),project.toLowerCase());assert.equal(infoB.root.toLowerCase(),other.toLowerCase());
await assert.rejects(host.request('tools/call',{name:'workspace_info',arguments:{},_lumen:{conversation:'c_smoke_a',workspaceRoot:other}}),/изменился|timeout/);
assert.equal((await host.request('agent/status',{_lumen:{conversation:'c_smoke_new'}})).workspaceRoot,null);
events.push('per-chat project binding and context check through the native host: PASS');
await exec(path.join(root,'app/git/cmd/git.exe'),['init',project],{windowsHide:true});
await exec(path.join(root,'app/git/cmd/git.exe'),['-C',project,'config','user.name','GPT-Agent Fixture'],{windowsHide:true});await exec(path.join(root,'app/git/cmd/git.exe'),['-C',project,'config','user.email','fixture@example.invalid'],{windowsHide:true});
const preview=await host.tool('prepare_changes',{changes:[{path:'sample.txt',content:'native fixture\n'}]});assert.match(preview.diff,/native fixture/);await host.tool('apply_changes',{changeSetId:preview.changeSetId});assert.equal(await readFile(path.join(project,'sample.txt'),'utf8'),'native fixture\n');
const result=await host.tool('run_job',{program:'node',args:['-e','console.log("native job ok")'],waitMs:3000});assert.equal(result.exitCode,0);assert.match(result.stdout,/native job ok/);events.push('preview / apply / bundled Node job: PASS');
const commit=await host.tool('git_commit',{message:'test: native messaging fixture',paths:['sample.txt']});events.push('bundled Git / commit: PASS');
const remote=project+'-remote.git';const git=path.join(root,'app/git/cmd/git.exe');await exec(git,['init','--bare',remote],{windowsHide:true});await exec(git,['-C',project,'remote','add','origin',remote],{windowsHide:true});await host.tool('git_push',{remote:'origin',setUpstream:true});await host.tool('git_fetch',{remote:'origin'});const localSha=(await exec(git,['-C',project,'rev-parse','HEAD'],{windowsHide:true})).stdout.trim();assert.ok((await exec(git,['-C',project,'ls-remote','origin','HEAD'],{windowsHide:true})).stdout.startsWith(localSha));events.push('bundled Git / push and fetch / exact remote SHA: PASS');
const pidsFile=path.join(project,'processes.json');
const script=`const{spawn}=require('child_process');const fs=require('fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});fs.writeFileSync(${JSON.stringify(pidsFile)},JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000);`;
const running=await host.tool('run_job',{program:'node',args:['-e',script],waitMs:0});assert.equal(running.available,false);
let pids;for(let i=0;i<50;i++){try{pids=JSON.parse(await readFile(pidsFile,'utf8'));break;}catch{await new Promise(r=>setTimeout(r,100));}}assert.equal(pids.length,2);
await host.close(true);for(const pid of [nativePid,...pids])await gone(pid);events.push('abrupt host death kills command and grandchild: PASS');
const reopen=new Session();await reopen.initialize();assert.equal((await reopen.tool('workspace_info')).root.toLowerCase(),project.toLowerCase());const pid2=(await reopen.request('agent/status')).pid;await reopen.close();await gone(pid2);events.push('EOF shutdown / saved project across reconnect: PASS');
const active=new Session();await active.initialize();const activeNode=(await active.request('agent/status')).pid;
const activeExited=new Promise(r=>active.child.once('exit',r));await setup();await activeExited;await gone(activeNode);events.push('upgrade stops previous native host and preserves settings: PASS');
// Force the second backup move to fail after the application has already moved.
const conflict=path.join(root,'extension.previous');await writeFile(conflict,'fixture collision');
await assert.rejects(setup());
await stat(path.join(root,'app/GPT-Agent.NativeHost.exe'));await stat(path.join(root,'extension/manifest.json'));
await assert.rejects(stat(path.join(root,'app.previous')));await unlink(conflict);
const recovered=new Session();await recovered.initialize();assert.equal((await recovered.tool('workspace_info')).root.toLowerCase(),project.toLowerCase());await recovered.close();
events.push('failed second backup move restores first directory and working host: PASS');
await setup(true);await assert.rejects(stat(path.join(root,'app')));await assert.rejects(stat(path.join(root,'extension')));const bindings=JSON.parse(await readFile(path.join(data,'conversations.json'),'utf8'));assert.equal(bindings.__default.root.toLowerCase(),project.toLowerCase());assert.equal(bindings.c_smoke_b.root.toLowerCase(),other.toLowerCase());events.push('uninstall removes app/extension and preserves user data: PASS');
await writeFile(path.join(base,'outputs/GPT-Agent-installer-smoke.json'),JSON.stringify({events,commit,tools:tools.tools.length},null,2));console.log(events.join('\n'));
