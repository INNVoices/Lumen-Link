import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { batchRead } from "../src/workspace/read-batch.js";
import { JobManager } from "../src/jobs/job-manager.js";

test("batch preserves order, partial errors, concurrency and serialized output budget",async()=>{
 let active=0,peak=0;
 const run=async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,15));active--;return "ok";};
 const calls=Array.from({length:8},(_,i)=>({callId:String(i),name:i===3?'git_push':'read',arguments:{}}));
 const result=await batchRead(calls,{read:run});
 assert.deepEqual(result.results.map(r=>r.callId),calls.map(c=>c.callId));assert.equal(result.results[3]!.status,'error');assert.equal(peak,4);
 const large=await batchRead([{callId:'large',name:'read'}],{read:async()=>({content:'x'.repeat(50000),sha256:'a'.repeat(64)})},4000);
 assert.equal(large.truncated,true);assert.equal(large.results[0]!.status,'truncated');assert.ok(JSON.stringify(large,null,2).length<=4000);
 await assert.rejects(()=>batchRead([{callId:'x',name:'read'},{callId:'x',name:'read'}],{read:run}),/unique/);
 const fresh=await batchRead([{callId:'new',name:'read'}],{read:async()=>Date.now()});assert.equal(fresh.results[0]!.status,'ok');
});
test("run wait returns immediately on completion, retains running ID and supports cancellation",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'gpt-agent-wait-'));
 const jobs=new JobManager({maxConcurrentJobs:1,maxQueuedJobs:4,maxOutputBytes:4096,defaultTimeoutMs:10000,maxTimeoutMs:10000});
 try{
  const start=Date.now();const fast=jobs.start(process.execPath,['-e',"console.log('fast-ok')"],root);
  const done=await jobs.wait(String(fast.jobId),3000);assert.equal(done.exitCode,0);assert.equal(done.available,true);assert.ok(Date.now()-start<2500);assert.match(String(done.stdout),/fast-ok/);
  const slow=jobs.start(process.execPath,['-e','setInterval(()=>{},1000)'],root);
  const running=await jobs.wait(String(slow.jobId),30);assert.equal(running.jobId,slow.jobId);assert.equal(running.available,false);
  jobs.cancel(String(slow.jobId));const cancelled=await jobs.wait(String(slow.jobId),5000);assert.equal(cancelled.state,'cancelled');
  const failed=jobs.start(process.execPath,['-e','process.exit(7)'],root);assert.equal((await jobs.wait(String(failed.jobId),3000)).exitCode,7);
 }finally{jobs.close();await rm(root,{recursive:true,force:true});}
});

test("batch deadline returns explicit per-call timeout and queued cancellation is terminal",async()=>{
 const result=await batchRead([{callId:'slow',name:'read'}],{read:async()=>new Promise(resolve=>setTimeout(()=>resolve('late'),80))},10000,4,10);
 assert.equal(result.results[0]!.status,'error');assert.match(String(result.results[0]!.error),/deadline/);
 const root=await mkdtemp(path.join(os.tmpdir(),'gpt-agent-queue-cancel-'));
 const jobs=new JobManager({maxConcurrentJobs:1,maxQueuedJobs:4,maxOutputBytes:4096,defaultTimeoutMs:10000,maxTimeoutMs:10000});
 try{
  const blocker=jobs.start(process.execPath,['-e','setInterval(()=>{},1000)'],root);
  const queued=jobs.start(process.execPath,['-e','process.exit(9)'],root);jobs.cancel(String(queued.jobId));
  const cancelled=await jobs.wait(String(queued.jobId),1000);assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.available,true);
  jobs.cancel(String(blocker.jobId));await jobs.wait(String(blocker.jobId),5000);
 }finally{jobs.close();await rm(root,{recursive:true,force:true});}
});