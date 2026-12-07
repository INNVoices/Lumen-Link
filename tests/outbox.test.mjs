import assert from 'node:assert/strict';
import test from 'node:test';
const data={};globalThis.chrome={storage:{local:{async get(key){return structuredClone({[key]:data[key]});},async set(value){Object.assign(data,structuredClone(value));}}}};
const url=new URL('../vendor/web-mcp-bridge/background/delivery-outbox.js',import.meta.url);
test('outbox persists result/state across worker reload; ACK does not execute tools',async()=>{
 const first=await import(url.href+'?first');const entry={id:'fixture',context:{chat:'/c/one',workspace:'workspace',turn:'one'},payload:{result:{text:'already executed'}}};
 await first.queueResult(entry);await first.updateResult(entry.id,'sending');
 const restarted=await import(url.href+'?restarted');assert.equal((await restarted.readOutbox())[0].state,'sending');
 await assert.rejects(()=>restarted.queueResult({...entry,payload:{result:{text:'changed'}}}),/mismatch/);
 await restarted.ackResult(entry.id);assert.equal((await restarted.readOutbox()).length,0);
});

test('only one concurrent dispatcher can claim the same result',async()=>{
 const box=await import(url.href+'?claim-test');const entry={id:'claim',context:{chat:'c'},payload:{text:'one'}};
 await box.queueResult(entry);const claims=await Promise.all([box.claimResult(entry.id),box.claimResult(entry.id),box.claimResult(entry.id)]);
 assert.equal(claims.filter(r=>r.ok).length,1);await box.ackResult(entry.id);
});

test('extension waits locally without re-executing the command',async()=>{
 const {callWithLocalWait}=await import('../vendor/web-mcp-bridge/background/job-wait.js');const names=[];
 const conn={tools:[{name:'job_wait'}],async callTool(name,args){names.push(name);return {content:[{type:'text',text:JSON.stringify(names.length<3?{jobId:'one',state:'running',available:false}:{jobId:'one',state:'completed',available:true,exitCode:0,stdout:'ok'})}]};}};
 const result=await callWithLocalWait(conn,'run_job',{});assert.deepEqual(names,['run_job','job_wait','job_wait']);assert.equal(JSON.parse(result.content[0].text).exitCode,0);
});
test('legacy backlog above twelve is preserved and does not block new results',async()=>{
 const box=await import(url.href+'?backlog');
 for(let i=0;i<20;i++)await box.queueResult({id:'old-'+i,state:'unknown',context:{chat:'old'},payload:{text:'saved'}});
 await box.assertResultCapacity();
 await box.queueResult({id:'new',context:{chat:'new'},payload:{text:'new result'}});
 assert.equal((await box.readOutbox()).length,21);
 for(const entry of await box.readOutbox())await box.ackResult(entry.id);
});
test('storage pressure is detected before another command can start; results stay intact',async()=>{
 const box=await import(url.href+'?pressure');
 await box.queueResult({id:'large',context:{chat:'one'},payload:{text:'x'.repeat(5_100_000)}});
 await assert.rejects(()=>box.assertResultCapacity(),/Команда не запускалась/);
 assert.equal((await box.readOutbox())[0].id,'large');
 await box.ackResult('large');
});
