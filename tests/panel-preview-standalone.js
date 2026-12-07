// Standalone stand: the real extension worker (native-background.js with the real stores) and the real content
// scripts run inside this page; only the local component is the mock from tests/acceptance. chrome.* is a small
// in-page fake (storage persisted in localStorage so a reload keeps state).
const listeners=[],store=JSON.parse(localStorage.getItem('lumen-stand-storage')||'{}');
const persist=()=>{try{localStorage.setItem('lumen-stand-storage',JSON.stringify(store));}catch{/* quota */}};
const sender={id:'stand',url:'https://chatgpt.com/c/stand',tab:{id:1,windowId:1}};
let worker=null;
globalThis.chrome={
 runtime:{id:'stand',getURL:p=>new URL('../vendor/web-mcp-bridge/'+(p||''),location.href).href,reload(){},
  onMessage:{addListener:fn=>listeners.push(fn)},
  sendMessage:async msg=>structuredClone(await worker.handleMessage(structuredClone(msg),sender)),
  connectNative(){throw Error('stand: no native host');}},
 storage:{local:{async get(key){const keys=Array.isArray(key)?key:[key];return Object.fromEntries(keys.map(k=>[k,structuredClone(store[k])]));},async set(values){Object.assign(store,structuredClone(values));persist();},async remove(key){delete store[key];persist();}}},
 tabs:{async query(){return [{id:1,url:'https://chatgpt.com/c/stand'}];},async sendMessage(_id,msg){for(const fn of listeners){try{fn(structuredClone(msg),{id:'stand'},()=>{});}catch{/* listener */}}},onRemoved:{addListener(){}},onUpdated:{addListener(){}},async update(){},},
 windows:{async update(){}},
};
// The worker (ES module graph mapped by the import map of panel-preview.html).
worker=await import('../scripts/native/native-background.js');
await worker.handleMessage({type:'SET_PERMISSION',permission:'ask'},sender);
await worker.handleMessage({type:'UPDATE_SETTINGS',settings:{responseDelayMs:0}},sender);
const files=['shared/i18n.js','content_scripts/utils.js','content_scripts/mcp_parser.js','content_scripts/prompt_builder.js','content_scripts/tool_catalog.js','content_scripts/agent-protocol.js','content_scripts/lumen-ui.js','content_scripts/ui_widget.js','content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js','content_scripts/work-log.js'];
for(const f of files)await new Promise((ok,fail)=>{const s=document.createElement('script');s.src='../vendor/web-mcp-bridge/'+f;s.onload=ok;s.onerror=fail;document.head.append(s);});
// The stand runs on localhost: use the ChatGPT adapter as the page adapter.
const chatgpt=globalThis.WMB.adapters.find(a=>a.id==='chatgpt');globalThis.WMB.findAdapter=()=>chatgpt;
await new Promise((ok,fail)=>{const s=document.createElement('script');s.src='../vendor/web-mcp-bridge/content_scripts/core_bridge.js';s.onload=ok;s.onerror=fail;document.head.append(s);});
globalThis.__lumenStand={worker,store,reset(){localStorage.removeItem('lumen-stand-storage');location.reload();}};
