import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { ChangeSetManager } from "../src/workspace/change-set-manager.js";
import { WorkspaceService } from "../src/workspace/workspace-service.js";
test("Previewed file move/delete preserves CRLF/BOM, requires hash and rejects stale/colliding changes",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"gpt-agent-file-life-"));
 try{
  const ws=await WorkspaceService.create(root,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:8192});
  const manager=new ChangeSetManager(ws.guard,{maxFileBytes:1e6,maxTotalBytes:2e6,maxFiles:20,ttlMs:60000});
  const content="\ufeffline 1\r\nline 2\r\n";await writeFile(path.join(root,"old.txt"),content);
  const file=await ws.readFile("old.txt");assert.equal(file.content,content);
  await assert.rejects(()=>manager.prepare([{path:"old.txt",content:null}]),/Read .* first/);
  const move=await manager.prepare([{path:"new.txt",content:file.content},{path:"old.txt",content:null,expectedSha256:file.sha256}]);
  assert.match(String(move.diff),/new.txt/);await manager.apply(String(move.changeSetId));
  assert.equal(await readFile(path.join(root,"new.txt"),"utf8"),content);await assert.rejects(()=>readFile(path.join(root,"old.txt")));
  const next=await ws.readFile("new.txt");const del=await manager.prepare([{path:"new.txt",content:null,expectedSha256:next.sha256}]);
  await writeFile(path.join(root,"new.txt"),"concurrent edit");await assert.rejects(()=>manager.apply(String(del.changeSetId)),/changed after preview/);
  await assert.rejects(()=>manager.prepare([{path:"new.txt",content:"collision"}]),/Read .* first/);
  const current=await ws.readFile("new.txt");const deletion=await manager.prepare([{path:"new.txt",content:null,expectedSha256:current.sha256}]);
  await manager.apply(String(deletion.changeSetId));await assert.rejects(()=>readFile(path.join(root,"new.txt")));
  await assert.rejects(()=>manager.prepare([{path:"missing.txt",content:null}]),/missing file/);
  await assert.rejects(()=>manager.prepare([{path:".env",content:null}]),/sensitive/i);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("A later apply failure restores a previously deleted file without overwriting concurrent content",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"gpt-agent-rollback-"));
 try{
  const ws=await WorkspaceService.create(root,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:8192});
  const manager=new ChangeSetManager(ws.guard,{maxFileBytes:1e6,maxTotalBytes:2e6,maxFiles:20,ttlMs:60000});
  await writeFile(path.join(root,"first.txt"),"restore me\n");await writeFile(path.join(root,"second.txt"),"keep me\n");
  const a=await ws.readFile("first.txt"),b=await ws.readFile("second.txt");
  const preview=await manager.prepare([{path:a.path,content:null,expectedSha256:a.sha256},{path:b.path,content:"new\n",expectedSha256:b.sha256}]);
  const resolve=ws.guard.resolveWrite.bind(ws.guard);let visits=0;
  ws.guard.resolveWrite=async relative=>{if(relative===b.path&&++visits===2)throw new Error("fixture: disk write denied");return resolve(relative);};
  await assert.rejects(()=>manager.apply(String(preview.changeSetId)),/rolled back/);
  assert.equal(await readFile(path.join(root,"first.txt"),"utf8"),a.content);
  assert.equal(await readFile(path.join(root,"second.txt"),"utf8"),b.content);
 }finally{await rm(root,{recursive:true,force:true});}
});
