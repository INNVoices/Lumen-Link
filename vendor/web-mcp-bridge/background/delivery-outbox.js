/** Local durable delivery queue. A result can be delivered again; its tool is never re-executed here. */
const KEY='gpt_agent_outbox_v1';
const MAX_RESULTS=128, MAX_BYTES=6_000_000;
const bytes=value=>new TextEncoder().encode(JSON.stringify(value)).length;
export async function assertResultCapacity(reserveBytes=1_000_000){
  const entries=await readOutbox();
  if(entries.length>=MAX_RESULTS || bytes(entries)+reserveBytes>MAX_BYTES)throw Error('Очередь результатов заполнена. Команда не запускалась; сохранённые результаты доступны в панели.');
}
let tail=Promise.resolve();
const serial=work=>{const p=tail.then(work);tail=p.catch(()=>{});return p;};
export async function readOutbox(){return (await chrome.storage.local.get(KEY))[KEY]??[];}
export function queueResult(entry){return serial(async()=>{
  const entries=await readOutbox();
  const existing=entries.find(e=>e.id===entry.id);
  if(existing){if(JSON.stringify({payload:existing.payload,context:existing.context})!==JSON.stringify({payload:entry.payload,context:entry.context}))throw Error('Delivery ID payload mismatch');return existing;}
  if(entries.length>=MAX_RESULTS||bytes([...entries,entry])>MAX_BYTES)throw Error('Очередь результатов заполнена. Старые результаты сохранены.');
  const value={...entry,state:'ready',createdAt:Date.now()};entries.push(value);await chrome.storage.local.set({[KEY]:entries});return value;
});}
export function updateResult(id,state){return serial(async()=>{const entries=await readOutbox();const entry=entries.find(e=>e.id===id);if(entry)entry.state=state;await chrome.storage.local.set({[KEY]:entries});return {ok:true};});}
export function ackResult(id){return serial(async()=>{const entries=await readOutbox();await chrome.storage.local.set({[KEY]:entries.filter(e=>e.id!==id)});return {ok:true};});}

/** New chat got its permanent id: undelivered results follow it (conversation and chat URL). */
export function renameOutbox(from,to,chat){return serial(async()=>{const entries=await readOutbox();let changed=false;for(const e of entries)if(e.context?.conversation===from){e.context={...e.context,conversation:to,...(chat?{chat}:{})};changed=true;}if(changed)await chrome.storage.local.set({[KEY]:entries});return {ok:true,changed};});}
export function claimResult(id){return serial(async()=>{const entries=await readOutbox();const entry=entries.find(e=>e.id===id);if(!entry||entry.state!=='ready')return {ok:false};entry.state='sending';await chrome.storage.local.set({[KEY]:entries});return {ok:true};});}