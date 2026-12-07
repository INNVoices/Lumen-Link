import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {pathToFileURL,fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const {NativeClient}=await import(pathToFileURL(root+'scripts/native/native-client.js'));
function runtime(){const listeners={};const posted=[];let disconnects=0;const port={onMessage:{addListener:f=>listeners.message=f},onDisconnect:{addListener:f=>listeners.disconnect=f},postMessage:msg=>posted.push(msg),disconnect(){disconnects++;listeners.disconnect?.();}};globalThis.chrome={runtime:{connectNative:()=>port}};return {posted,listeners,get disconnects(){return disconnects;}};}
test('native transport sends one command and rejects outstanding work on disconnect without replay',async()=>{const stub=runtime(),client=new NativeClient();const call=client.request('tools/call',{name:'git_push'});assert.equal(stub.posted.length,1);stub.listeners.disconnect();await assert.rejects(call,/закрыто/);assert.equal(stub.posted.length,1);assert.equal(client.pending.size,0);assert.equal(client.port,null);});
test('native Stop closes the port and rejects every in-flight request',async()=>{const stub=runtime(),client=new NativeClient();const a=client.request('one'),b=client.request('two');client.close();await assert.rejects(a,/остановлен/);await assert.rejects(b,/остановлен/);assert.equal(stub.disconnects,1);assert.equal(client.pending.size,0);});
test('native requests correlate out of order and remove their timers',async()=>{const stub=runtime(),client=new NativeClient();const first=client.request('one'),second=client.request('two');stub.listeners.message({id:stub.posted[1].id,result:'second'});stub.listeners.message({id:stub.posted[0].id,result:'first'});assert.equal(await first,'first');assert.equal(await second,'second');assert.equal(client.pending.size,0);client.close();});
test('native installation transport contains no socket client, HTTP probe, startup timer or autostart hook',async()=>{const source=await readFile(root+'scripts/native/native-background.js','utf8');assert.doesNotMatch(source.replaceAll("fetch(chrome.runtime.getURL('build-info.json'),{cache:'no-store'})", "readPackagedRevision()"),/new WebSocket|fetch\(|setInterval|onStartup|alarms\.create/);assert.match(source,/tabs\.onRemoved/);assert.match(source,/tabs\.onUpdated/);});

test('a disconnected handshake cannot reset the replacement port or deliver stale notifications',async()=>{
  const first=runtime(),client=new NativeClient();
  let notifications=0;
  client.onNotification=()=>{notifications++;};
  const oldHandshake=client.ensure();
  first.listeners.disconnect();
  const second=runtime();
  const replacement=client.ensure();
  try{
    await assert.rejects(oldHandshake);
    assert.ok(client.ready,'Replacement handshake still owns the ready promise');
    first.listeners.message({method:'lumen/tools_changed',params:{}});
    assert.equal(notifications,0);
    second.listeners.message({id:second.posted[0].id,result:{version:'fixture'}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(second.posted[1].method,'initialize');
    second.listeners.message({id:second.posted[1].id,result:{}});
    await replacement;
    assert.equal(client.status,'connected');
    assert.deepEqual(second.posted.map(msg=>msg.method),['agent/status','initialize','notifications/initialized']);
  }finally{client.close();await replacement.catch(()=>{});}
});
