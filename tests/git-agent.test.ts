import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WorkspaceService } from "../src/workspace/workspace-service.js";
import { GitService } from "../src/workspace/git-service.js";

function git(cwd: string, ...args: string[]): string {
  const r=spawnSync("git", args,{cwd,encoding:"utf8",windowsHide:true});
  assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout.trim();
}
function setup(dir: string): void {
  git(dir,"config","user.name","GPT-Agent Fixture");git(dir,"config","user.email","fixture@example.invalid");
  git(dir,"config","core.autocrlf","false");git(dir,"config","commit.gpgSign","false");git(dir,"config","core.hooksPath",path.join(dir,"no-hooks"));
}
test("Git fixture: select paths, preserve staged work, branch, fetch, pull, push, divergence and dirty protection",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"gpt-agent-git-flow-"));
  let api: GitService|undefined;
  try{
    const remote=path.join(root,"remote.git"),local=path.join(root,"local"),peer=path.join(root,"peer");
    git(root,"init","--bare","--initial-branch=main",remote);git(root,"clone",remote,local);setup(local);
    await writeFile(path.join(local,"code.txt"),"base\n");git(local,"add","code.txt");git(local,"commit","-m","base");git(local,"push","-u","origin","main");
    git(root,"clone",remote,peer);setup(peer);
    const ws=await WorkspaceService.create(local,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:262144});
    api=new GitService(ws,262144);
    assert.deepEqual((await api.overview()).remotes,["origin"]);
    await writeFile(path.join(peer,"code.txt"),"upstream\n");git(peer,"commit","-am","upstream");git(peer,"push");
    await api.fetch();await api.pull();assert.equal(await readFile(path.join(local,"code.txt"),"utf8"),"upstream\n");
    await writeFile(path.join(local,"dirty.txt"),"keep");await assert.rejects(()=>api!.pull(),/not clean/);await assert.rejects(()=>api!.switchBranch("feature",true),/not clean/);
    await rm(path.join(local,"dirty.txt"));await api.switchBranch("feature",true);
    await writeFile(path.join(local,"selected[1].txt"),"selected\n");await writeFile(path.join(local,"other.txt"),"staged by user\n");git(local,"add","other.txt");
    await ws.gitCommit("selected only",["selected[1].txt"]);
    assert.equal(git(local,"diff","--cached","--name-only"),"other.txt");
    assert.equal(git(local,"show","--format=","--name-only","HEAD"),"selected[1].txt");
    await api.push("origin","feature",true);assert.equal(git(root,"--git-dir",remote,"rev-parse","feature"),git(local,"rev-parse","HEAD"));
    git(local,"restore","--staged","other.txt");await rm(path.join(local,"other.txt"));await api.switchBranch("main");
    await writeFile(path.join(local,"local.txt"),"local\n");await ws.gitCommit("local divergence",["local.txt"]);
    await writeFile(path.join(peer,"remote.txt"),"remote\n");git(peer,"add","remote.txt");git(peer,"commit","-m","remote divergence");git(peer,"push");
    const before=git(local,"rev-parse","HEAD");await assert.rejects(()=>api!.pull(),/fast-forward|diverg|fatal/i);assert.equal(git(local,"rev-parse","HEAD"),before);
    await assert.rejects(()=>api!.push(),/rejected|fetch first|non-fast-forward/i);
    for(const name of ["--force","https://example.invalid/repo","origin:main"])await assert.rejects(()=>api!.fetch(name),/remote name|not configured/);
    await assert.rejects(()=>api!.push("origin","different"),/current branch/);
    for(const branch of ["--detach","@{-1}","refs/heads/main"])await assert.rejects(()=>api!.switchBranch(branch),/branch|invalid/i);
  }finally{api?.close();await rm(root,{recursive:true,force:true});}
});

test("Git commit failure is reported and never creates a commit",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"gpt-agent-git-failure-"));
  try{
    git(root,"init");setup(root);await mkdir(path.join(root,"hooks"));
    await writeFile(path.join(root,"hooks","pre-commit"),"#!/bin/sh\nexit 1\n",{mode:0o755});git(root,"config","core.hooksPath",path.join(root,"hooks"));
    await writeFile(path.join(root,"code.txt"),"work\n");
    const ws=await WorkspaceService.create(root,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:262144});
    await assert.rejects(()=>ws.gitCommit("must fail",["code.txt"]));assert.equal(await readFile(path.join(root,"code.txt"),"utf8"),"work\n");
  }finally{await rm(root,{recursive:true,force:true});}
});

test("Review diff works in a repository before its first commit",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"gpt-agent-unborn-"));
 try{
  git(root,"init");setup(root);await writeFile(path.join(root,"new.txt"),"first code\n");git(root,"add","new.txt");
  const ws=await WorkspaceService.create(root,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:262144});
  const diff=await ws.gitDiff();assert.match(diff.diff,/first code/);assert.deepEqual(diff.files,["new.txt"]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("Agent commits are signed INNVoices-GPT by default, keep the Git e-mail, and the name is configurable",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"gpt-agent-author-"));
 try{
  git(root,"init");setup(root);
  await writeFile(path.join(root,"a.txt"),"a\n");
  const ws=await WorkspaceService.create(root,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:262144});
  await ws.gitCommit("default signature",["a.txt"]);
  assert.equal(git(root,"log","-1","--format=%an|%ae|%cn|%ce"),"INNVoices-GPT|fixture@example.invalid|INNVoices-GPT|fixture@example.invalid");
  await writeFile(path.join(root,"b.txt"),"b\n");
  const named=await WorkspaceService.create(root,{readMaxBytes:1e6,searchMaxFiles:100,maxSearchBytes:1e6,maxOutputBytes:262144,commitAuthorName:"Other-Agent"});
  await named.gitCommit("configured signature",["b.txt"]);
  assert.equal(git(root,"log","-1","--format=%an|%cn"),"Other-Agent|Other-Agent");
  assert.equal(git(root,"config","user.name"),"GPT-Agent Fixture","Git config is never rewritten");
 }finally{await rm(root,{recursive:true,force:true});}
});
