import assert from 'node:assert/strict';
import test from 'node:test';
const data={};
globalThis.chrome={storage:{local:{async get(key){return structuredClone({[key]:data[key]});},async set(value){Object.assign(data,structuredClone(value));}}}};
const url=new URL('../vendor/web-mcp-bridge/background/operation-store.js',import.meta.url);
const outbox=await import(new URL('../vendor/web-mcp-bridge/background/delivery-outbox.js',import.meta.url).href);
const store=await import(url.href);
const op=(id,extra={})=>({id,chat:'https://chatgpt.com/c/one',messageId:'m1',index:0,server:'gpt_agent',name:'run_job',args:{program:'npm',args:['test']},pageId:'page-1',...extra});
const ok=result=>({ok:true,result:{content:[{type:'text',text:JSON.stringify(result)}]}});

test('an operation id runs once across tabs and reloads; the result is in the outbox before the page sees it',async()=>{
 const [a,b]=await Promise.all([store.beginOperation(op('op_once_1'),{tab:{id:1}}),store.beginOperation(op('op_once_1'),{tab:{id:2}})]);
 assert.equal([a,b].filter(r=>r.created).length,1,'Only one tab registers the operation');
 let runs=0;const msg={operationId:'op_once_1',server:'gpt_agent',name:'run_job',arguments:{},context:{chat:'c',workspace:'w',turn:'t'}};
 const first=await store.executeOperation(msg,async()=>{runs++;return ok({exitCode:1,stdout:'',stderr:'fail',durationMs:4200});});
 assert.equal(runs,1);assert.equal(first.entry.id,'op_once_1');
 assert.equal((await outbox.readOutbox()).some(e=>e.id==='op_once_1'),true,'Saved before returning to the content script');
 const again=await store.executeOperation(msg,async()=>{runs++;return ok({});});
 assert.equal(runs,1);assert.equal(again.duplicate,true);
 assert.equal((await store.beginOperation(op('op_once_1'))).created,false,'A reloaded page cannot register it again');
 const [saved]=(await store.listOperations({ids:['op_once_1']})).operations;
 assert.equal(saved.state,'done');assert.equal(saved.summary.exitCode,1);assert.equal(saved.delivery,'ready');
 await store.claimDelivery('op_once_1');await store.ackDelivery('op_once_1');
 assert.equal((await store.listOperations({ids:['op_once_1']})).operations[0].delivery,'delivered','Execution and delivery are tracked separately');
 const deliveredAt=(await store.listOperations({ids:['op_once_1']})).operations[0].deliveredAt;
 await new Promise(resolve=>setTimeout(resolve,10));
 await store.ackDelivery('op_once_1');await store.deliveryState('op_once_1','unknown');
 const final=(await store.listOperations({ids:['op_once_1']})).operations[0];
 assert.equal(final.delivery,'delivered','A late timeout cannot undo a receipt');
 assert.equal(final.deliveredAt,deliveredAt,'Another tab acknowledging the same bubble preserves the first timestamp');
});

test('a definitely unsent call may be retried under the same id; an unknown outcome is never retried',async()=>{
 await store.beginOperation(op('op_retry_1'));
 const msg={operationId:'op_retry_1',server:'gpt_agent',name:'git_push',arguments:{}};
 const unsent=await store.executeOperation(msg,async()=>({ok:false,sent:false,error:'disconnected'}));
 assert.equal(unsent.sent,false);
 let runs=0;await store.executeOperation(msg,async()=>{runs++;return {ok:false,sent:true,error:'port closed'};});
 assert.equal(runs,1);
 const [saved]=(await store.listOperations({ids:['op_retry_1']})).operations;assert.equal(saved.state,'unknown');
 await store.executeOperation(msg,async()=>{runs++;return ok({});});assert.equal(runs,1);
});

test('worker restart marks in-flight work unknown; a reloaded page cancels its old approvals',async()=>{
 await store.beginOperation(op('op_run_1'));
 const hung=store.executeOperation({operationId:'op_run_1',server:'g',name:'run_job'},()=>new Promise(()=>{}));void hung;
 await new Promise(r=>setTimeout(r,20));
 await store.recoverOperations();
 assert.equal((await store.listOperations({ids:['op_run_1']})).operations[0].state,'unknown');
 await store.beginOperation(op('op_wait_1',{pageId:'old'}),{tab:{id:7}});await store.updateOperation('op_wait_1',{state:'approval'});
 await store.listOperations({chat:'x',pageId:'new'},{tab:{id:7}});
 const [cancelled]=(await store.listOperations({ids:['op_wait_1']})).operations;
 assert.equal(cancelled.state,'cancelled');
 assert.equal((await store.executeOperation({operationId:'op_wait_1'},async()=>ok({}))).ok,false,'A cancelled approval can never run');
});

test('invalid transitions and ids are refused',async()=>{
 await assert.rejects(()=>store.beginOperation({id:'../x'}),/Invalid/);
 await store.beginOperation(op('op_state_1'));
 assert.equal((await store.updateOperation('op_state_1',{state:'done'})).ok,false,'Only execution can mark an operation done');
});
