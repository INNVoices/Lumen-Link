import assert from 'node:assert/strict';
import test from 'node:test';
const data={};
globalThis.chrome={storage:{local:{async get(key){return structuredClone({[key]:data[key]});},async set(value){Object.assign(data,structuredClone(value));}}}};
const store=await import(new URL('../vendor/web-mcp-bridge/background/conversation-store.js',import.meta.url).href);
const ops=await import(new URL('../vendor/web-mcp-bridge/background/operation-store.js',import.meta.url).href);
const texts=async id=>(await store.getConversation(id)).conversation.queue.map(i=>i.text);

test('queue API: add, edit, reorder, remove, pause/resume, next; chats are independent',async()=>{
  const a=(await store.queueAdd('c_one','первое')).item,b=(await store.queueAdd('c_one','второе')).item;
  await store.queueAdd('c_two','другой чат');
  await store.queueUpdate('c_one',b.id,'второе исправлено');
  await store.queueMove('c_one',b.id,0);
  assert.deepEqual(await texts('c_one'),['второе исправлено','первое']);
  assert.deepEqual(await texts('c_two'),['другой чат']);
  await store.queuePause('c_one');
  assert.equal((await store.queueClaim('c_one','page')).item,null,'Paused queue does not send');
  await store.queueNext('c_one');
  const once=(await store.queueClaim('c_one','page')).item;assert.equal(once.id,b.id,'"Next" sends one message while paused');
  await store.queueOutcome('c_one',once.id,'sent');await store.setTask('c_one','idle');
  assert.equal((await store.queueClaim('c_one','page')).item,null,'Back to paused after one');
  await store.queueResume('c_one');
  await store.queueRemove('c_one',a.id);
  assert.deepEqual((await store.getConversation('c_one')).conversation.queue.filter(i=>i.state==='pending'),[]);
});

test('4/7: one page claims a message; the next waits until the task is finished',async()=>{
  for(const t of ['a','b','c'])await store.queueAdd('c_seq',t);
  const claims=await Promise.all([store.queueClaim('c_seq','tab-1'),store.queueClaim('c_seq','tab-2')]);
  assert.equal(claims.filter(c=>c.item).length,1,'Two tabs never send the same message');
  const first=claims.find(c=>c.item).item;assert.equal(first.text,'a');
  await store.queueOutcome('c_seq',first.id,'sent');
  assert.equal((await store.queueClaim('c_seq','tab-1')).reason,'task','A finished reply is not a finished task');
  await store.setTask('c_seq','idle');
  assert.equal((await store.queueClaim('c_seq','tab-2')).item.text,'b');
});

test('8: a failed or unknown send keeps the message, pauses, and needs an explicit decision',async()=>{
  await store.queueAdd('c_fail','важное');
  const item=(await store.queueClaim('c_fail','tab')).item;
  await store.queueOutcome('c_fail',item.id,'unknown','не подтверждено');
  let c=(await store.getConversation('c_fail')).conversation;
  assert.equal(c.queue[0].state,'unknown');assert.equal(c.paused,true);assert.equal(c.pauseReason,'unknown_outcome');
  await assert.rejects(()=>store.queueResume('c_fail'),/неизвестным исходом/);
  assert.equal((await store.queueClaim('c_fail','tab')).item,null,'Nothing is resent automatically');
  await store.queueResolve('c_fail',item.id,'retry');await store.queueResume('c_fail');
  const again=(await store.queueClaim('c_fail','tab')).item;assert.equal(again.id,item.id,'Same message, no duplicate');
  await store.queueOutcome('c_fail',again.id,'failed','поле занято');
  c=(await store.getConversation('c_fail')).conversation;
  assert.equal(c.queue.filter(i=>i.text==='важное').length,1);assert.equal(c.queue[0].state,'failed');
  await store.queueClear('c_fail');assert.equal((await store.getConversation('c_fail')).conversation.queue.length,0);
});

test('clearing the queue never touches a message being sent',async()=>{
  await store.queueAdd('c_clear','x');await store.queueAdd('c_clear','y');
  const sending=(await store.queueClaim('c_clear','tab')).item;
  await store.queueClear('c_clear');
  assert.deepEqual((await store.getConversation('c_clear')).conversation.queue.map(i=>i.id),[sending.id]);
});

test('3: temporary context merges into the permanent one once, operations follow',async()=>{
  await store.queueAdd('t_new','из нового чата');await store.setWorkspaceCache('t_new','C:/p');
  await ops.beginOperation({id:'op_rename_1',conversation:'t_new',chat:'x'});
  await store.renameConversation('t_new','c_real');await ops.renameOperations('t_new','c_real');
  await store.renameConversation('t_new','c_real');
  const c=(await store.getConversation('c_real')).conversation;
  assert.deepEqual(c.queue.map(i=>i.text),['из нового чата']);assert.equal(c.workspaceRoot,'C:/p');
  assert.equal((await store.getConversation('t_new')).conversation.queue.length,0,'No duplicate under the old id');
  assert.equal((await ops.listOperations({conversation:'c_real'})).operations.length,1);
  assert.equal((await ops.listOperations({conversation:'t_new'})).operations.length,0);
});
