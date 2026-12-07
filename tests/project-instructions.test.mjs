import assert from 'node:assert/strict';
import test from 'node:test';

const data={};
globalThis.chrome={storage:{local:{
  async get(key){return structuredClone({[key]:data[key]});},
  async set(values){Object.assign(data,structuredClone(values));}
}}};
const store=await import('../scripts/native/project-instructions.js?test='+Date.now());

test('project instructions are keyed by canonical workspace identity, not chat id',async()=>{
  const text='Сначала изучай исходники.\nНе запускай cook.';
  await store.setProjectInstructions('C:\\Repository\\L2UE5.8',text);
  const same=await store.getProjectInstructions('c:/repository/l2ue5.8/');
  const repeatedSeparators=await store.getProjectInstructions('C://Repository//L2UE5.8//');
  assert.equal(same.text,text);
  assert.equal(same.hasInstructions,true);
  assert.equal(repeatedSeparators.text,text);
  assert.equal((await store.getProjectInstructions('D:\\OtherProject')).text,'');
});

test('instructions preserve formatting and clear without deleting the project binding',async()=>{
  await store.setProjectInstructions('C:\\Projects\\Alpha','  first line\n\n second line  ');
  const saved=await store.getProjectInstructions('c:/projects/alpha');
  assert.equal(saved.text,'  first line\n\n second line  ');
  await store.setProjectInstructions('C:\\Projects\\Alpha','   \n ');
  assert.deepEqual(await store.getProjectInstructions('C:/Projects/Alpha'),{text:'',updatedAt:null,hasInstructions:false});
  assert.equal((await store.getProjectInstructions('C:/Projects/Beta')).text,'');
});

test('oversized and invalid values are rejected without overwriting the last valid value',async()=>{
  await store.setProjectInstructions('C:\\Projects\\Limit','valid');
  await assert.rejects(()=>store.setProjectInstructions('C:\\Projects\\Limit','x'.repeat(store.MAX_PROJECT_INSTRUCTIONS+1)),/8000/);
  await assert.rejects(()=>store.setProjectInstructions(null,'text'),/выберите проект/i);
  assert.equal((await store.getProjectInstructions('C:\\Projects\\Limit')).text,'valid');
});

test('concurrent updates are serialized and the last completed update is retained',async()=>{
  await Promise.all([
    store.setProjectInstructions('C:\\Projects\\Concurrent','one'),
    store.setProjectInstructions('c:/projects/concurrent/','two'),
    store.setProjectInstructions('C:\\Projects\\Concurrent','three')
  ]);
  assert.equal((await store.getProjectInstructions('c:/projects/concurrent')).text,'three');
});
