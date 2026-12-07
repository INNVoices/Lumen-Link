import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {JSDOM} from 'jsdom';

const source=new URL('../vendor/web-mcp-bridge/content_scripts/scroll-follow.js',import.meta.url);
function makeScroller(window,{top=800,height=400,content=1200}={}) {
  const node=window.document.createElement('main');
  node.style.overflowY='auto';
  let scrollTop=top,scrollHeight=content;
  Object.defineProperties(node,{
    clientHeight:{get:()=>height},
    scrollHeight:{get:()=>scrollHeight},
    scrollTop:{get:()=>scrollTop,set:value=>{scrollTop=value;}},
    getBoundingClientRect:{value:()=>({top:100,bottom:100+height,left:0,right:800,width:800,height})}
  });
  node.setMetrics=(value)=>{scrollHeight=value;};
  return node;
}
async function fixture(options={}) {
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://chatgpt.com/c/fixture',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;
  const container=makeScroller(w,options);
  const conversationId=options.conversationId??'fixture';
  const storageId=conversationId.startsWith('c_')||conversationId.startsWith('t_')?conversationId:'c_'+conversationId;
  if (typeof options.savedFollow === 'boolean') w.sessionStorage.setItem('lumen:scroll-follow:v1:'+storageId,options.savedFollow?'1':'0');
  const message=w.document.createElement('article');
  message.dataset.messageAuthorRole='assistant';
  message.textContent='ответ';
  container.append(message);w.document.body.append(container);
  let current=conversationId;
  const adapter={conversationId:()=>current,messages:()=>[{role:'assistant',el:message}],watch:()=>()=>{}};
  w.WMB={};
  w.eval(await readFile(source,'utf8'));
  const changes=[];
  const controller=new w.WMB.ScrollFollow(adapter,{onChange:value=>changes.push(value)});
  return {dom,w,container,message,adapter,controller,changes,setConversation:value=>{current=value;}};
}
const wait=async(w,ms=50)=>new Promise(resolve=>w.setTimeout(resolve,ms));

test('auto-follow tracks new content while the reader remains at the bottom',async()=>{
  const f=await fixture();
  try{
    assert.equal(f.controller.following,true);
    f.container.setMetrics(1500);f.controller.schedule();await wait(f.w);
    assert.equal(f.container.scrollTop,1100);
    assert.equal(f.changes.at(-1).following,true);
  }finally{f.controller.destroy();f.dom.window.close();}
});

test('manual scroll-up pauses following; returning to the bottom resumes it',async()=>{
  const f=await fixture();
  try{
    f.w.document.dispatchEvent(new f.w.WheelEvent('wheel',{deltaY:-140,bubbles:true}));
    f.container.scrollTop=420;f.container.dispatchEvent(new f.w.Event('scroll'));
    assert.equal(f.controller.following,false);
    f.container.setMetrics(1500);f.controller.schedule();await wait(f.w);
    assert.equal(f.container.scrollTop,420,'New streamed content must not pull the reader back down');
    f.container.scrollTop=1100;f.container.dispatchEvent(new f.w.Event('scroll'));
    assert.equal(f.controller.following,true);
    f.container.setMetrics(1700);f.controller.schedule();await wait(f.w);
    assert.equal(f.container.scrollTop,1300);
  }finally{f.controller.destroy();f.dom.window.close();}
});

test('saved follow preference is per tab, not shared between tabs',async()=>{
  const first=await fixture({top:800,savedFollow:false});
  const second=await fixture({top:400,savedFollow:true});
  try{
    assert.equal(first.controller.following,false);
    assert.equal(second.controller.following,true);
    assert.equal(second.container.scrollTop,800,'A saved follow preference reconciles a tab to the bottom');
    first.container.setMetrics(1600);first.controller.schedule();await wait(first.w);
    assert.equal(first.container.scrollTop,800);
    second.container.setMetrics(1600);second.controller.schedule();await wait(second.w);
    assert.equal(second.container.scrollTop,1200);
  }finally{first.controller.destroy();second.controller.destroy();first.dom.window.close();second.dom.window.close();}
});

test('controller rebinds after ChatGPT replaces the scroll container and catches up on resume',async()=>{
  const f=await fixture();
  try{
    const replacement=makeScroller(f.w,{top:300,height:400,content:1400});
    const message=f.w.document.createElement('article');message.dataset.messageAuthorRole='assistant';message.textContent='новый ответ';
    replacement.append(message);f.container.replaceWith(replacement);
    f.adapter.messages=()=>[{role:'assistant',el:message}];
    f.controller.schedule();await wait(f.w);
    assert.equal(f.controller.container,replacement);
    assert.equal(replacement.scrollTop,1000);
    Object.defineProperty(f.w.document,'hidden',{configurable:true,value:true});
    replacement.setMetrics(1600);
    Object.defineProperty(f.w.document,'hidden',{configurable:true,value:false});
    f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
    assert.equal(replacement.scrollTop,1200);
  }finally{f.controller.destroy();f.dom.window.close();}
});


test('temporary chat follow preference migrates to the permanent conversation id',async()=>{
  const f=await fixture({conversationId:'t_draft',top:800,savedFollow:false});
  try{
    assert.equal(f.controller.following,false);
    f.setConversation('c_permanent');f.controller.reconcile();
    assert.equal(f.controller.following,false);
    assert.equal(f.w.sessionStorage.getItem('lumen:scroll-follow:v1:c_permanent'),'0');
    assert.equal(f.w.sessionStorage.getItem('lumen:scroll-follow:v1:t_draft'),null);
  }finally{f.controller.destroy();f.dom.window.close();}
});
\ntest('follow control can be paused and resumed without changing browser focus',async()=>{
  const f=await fixture();
  try{
    let focused=0;f.w.focus=()=>{focused++;};
    f.controller.toggle();
    assert.equal(f.controller.following,false);
    f.controller.toggle();
    assert.equal(f.controller.following,true);
    assert.equal(focused,0);
  }finally{f.controller.destroy();f.dom.window.close();}
});
