import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const store={};let receiver;let running=true;const requests=[];
globalThis.chrome={
  storage:{local:{async get(keys){return Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,store[k]]));},async set(data){Object.assign(store,data);},async remove(){}},onChanged:{addListener(){}}},
  runtime:{getManifest:()=>({version:'1.8.1'}),onMessage:{addListener(fn){receiver=fn;}},onInstalled:{addListener(){}},async sendMessage(){}},
  action:{async setBadgeText(){},async setBadgeBackgroundColor(){},async setTitle(){}},
  alarms:{create(){},onAlarm:{addListener(){}}},tabs:{async query(){return [];},async sendMessage(){}},
};
globalThis.fetch=async (url,options)=>{
  requests.push(url);assert.ok(new URL(url).hostname==='127.0.0.1','Unexpected external request');
  assert.ok('X-GPT-Agent-Token' in options.headers,'Missing paired authentication header');
  const route=new URL(url).pathname;
  if(['/start','/stop','/restart'].includes(route))running=route!=='/stop';
  const status=route==='/servers'&&!running?503:200;
  return {status,async json(){return {ok:status===200,launcher:true,paused:!running,bridge:running,version:'1.8.0',pid:10,servers:[]};}};
};
await import(new URL('../vendor/web-mcp-bridge/background/background.js',import.meta.url));
await new Promise(resolve=>setTimeout(resolve,100));
const send=message=>new Promise(resolve=>receiver(message,{},resolve));
const state=await send({type:'GET_STATE'});
assert.equal(state.ok,true,JSON.stringify(state));assert.equal(state.bridge.canControl,true);
assert.equal(state.settings.defaultPermission,'ask');
assert.equal((await send({type:'BRIDGE_GLOBAL',action:'stop'})).ok,true);
assert.equal((await send({type:'GET_STATE'})).settings.bridgeEnabled,false);
assert.equal((await send({type:'BRIDGE_GLOBAL',action:'start'})).ok,true);
assert.equal((await send({type:'GET_STATE'})).settings.bridgeEnabled,true);
assert.ok(requests.some(u=>u.endsWith('/status')));
console.log('PASS: extension worker startup, authenticated controls, Start/Stop, no external feeds, approval default retained');
process.exit(0);
