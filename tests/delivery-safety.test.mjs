import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';
const source=await readFile(new URL('../vendor/web-mcp-bridge/content_scripts/core_bridge.js',import.meta.url),'utf8');
function actual(name,context){const normalized=source.replace(/\r\n/g,'\n');const start=normalized.indexOf('  async function '+name+'(');assert.ok(start>=0);const end=normalized.indexOf('\n  }\n',start)+5;return vm.runInNewContext('('+normalized.slice(start,end).trim()+')',context);}
test('Slow model or failed result delivery never repeats a local action or accepted result',async()=>{
 const logs=[];let submissions=0,executions=0;
 const context={state:{settings:{autoSend:true}},epoch:0,waitForReaction:async()=> 'timeout',widget:{log:(...args)=>logs.push(args)},adapter:{async sendToolResult(){submissions++;return {ok:true};}},processCall:async()=>{executions++;},queue:Promise.resolve()};
 const supervise=actual('superviseDelivery',context);
 await supervise({message:'a result',sentOk:true});await supervise({message:'an unsent result',sentOk:false});
 assert.equal(submissions,0);assert.equal(executions,0);assert.equal(logs.length,2);
});
test('Retry only a definitely unsent request; an unknown outcome is not replayed',async()=>{
 for(const sent of [true,undefined,false]){
  let calls=0,reconnects=0;
  const context={TOOL_TIMEOUT_MS:1000,CONN_ERR:/disconnected/,guarded:async p=>p,send:async msg=>{
   if(msg.type==='RECONNECT'){reconnects++;return {ok:true};}
   calls++;return calls===1?{ok:false,error:'disconnected',...(sent===undefined?{}:{sent})}:{ok:true};
  },WMB:{t:()=>''},widget:{log(){}},waitConnected:async()=>true};
  await actual('callWithRetry',context)({slug:'gpt_agent',id:'fixture'},{name:'git_push',arguments:{}},'timeout');
  assert.equal(calls,sent===false?2:1);assert.equal(reconnects,sent===false?1:0);
 }
});
