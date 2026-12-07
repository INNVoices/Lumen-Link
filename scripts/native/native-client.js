// One Native Messaging port per browser. Everything conversation-specific travels in params._lumen and is checked by
// the local component; this client only keeps a per-project tools cache.
export class NativeClient {
 constructor(){this.port=null;this.pending=new Map();this.next=1;this.tools=[];this.toolsByRoot=new Map();this.info={};this.ready=null;this.status='disconnected';this.onNotification=null;}
 connect(){if(this.port)return;const port=chrome.runtime.connectNative('com.innvoices.gpt_agent');this.port=port;
  port.onMessage.addListener(msg=>{if(this.port!==port)return;if(msg.id==null&&msg.method){try{this.onNotification?.(msg.method,msg.params??{});}catch{/* listener */}return;}const item=this.pending.get(msg.id);if(!item)return;this.pending.delete(msg.id);clearTimeout(item.timer);msg.error?item.reject(Object.assign(Error(msg.error.message),{code:msg.error.code})):item.resolve(msg.result);});
  port.onDisconnect.addListener(()=>{if(this.port!==port)return;const raw=chrome.runtime.lastError?.message||'';const reason=/not found/i.test(raw)?'Локальный компонент не найден. Запустите установщик Lumen Link.':/forbidden/i.test(raw)?'Версии приложения и расширения не совпадают. Обновите Lumen Link.':raw||'Соединение с Lumen Link закрыто. Операция не повторяется автоматически.';this.port=null;this.ready=null;this.tools=[];this.toolsByRoot.clear();this.status='disconnected';for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(Error(reason));}this.pending.clear();});
 }
 request(method,params={},timeout=120000){this.connect();return new Promise((resolve,reject)=>{const id=this.next++;const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Превышено время ожидания. Проверьте исход операции перед повтором.'));},timeout);this.pending.set(id,{resolve,reject,timer});try{this.port.postMessage({jsonrpc:'2.0',id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}});}
 async ensure(){
  if(this.ready)return this.ready;
  this.connect();
  const port=this.port;
  const assertCurrent=()=>{if(this.port!==port)throw Error('Соединение с Lumen Link закрыто.');};
  const handshake=(async()=>{
   const info=await this.request('agent/status',{},10000);
   assertCurrent();
   await this.request('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'gpt-agent-extension',version:'1.13.0'}});
   assertCurrent();
   port.postMessage({jsonrpc:'2.0',method:'notifications/initialized'});
   this.info=info;this.status='connected';
  })();
  this.ready=handshake;
  try{await handshake;}catch(e){if(this.ready===handshake)this.ready=null;throw e;}
 }
 /** Project bound to a conversation (none by default). */
 async conversation(conversation){await this.ensure();return this.request('agent/status',{_lumen:{conversation}},10000);}
 /** Tools of the conversation's project; empty while the chat has no project. */
 async toolsFor(conversation){await this.ensure();const result=await this.request('tools/list',{_lumen:{conversation}});const tools=result.tools??[];if(result.workspaceRoot)this.toolsByRoot.set(result.workspaceRoot,tools);this.tools=tools;return {tools,workspaceRoot:result.workspaceRoot??null};}
 /** Tool availability of one project (the cache of its last tools/list); never another chat's project. */
 hasTool(root,name){const tools=root?this.toolsByRoot.get(root):this.tools;return !!tools?.some(t=>t.name===name);}
 async chooseWorkspace(conversation){await this.ensure();return this.request('agent/choose_workspace',{_lumen:{conversation}},600000);}
 async callTool(name,args,context){await this.ensure();return this.request('tools/call',{name,arguments:args??{},_lumen:context&&typeof context==='object'?context:{}},1800000);}
 close(){const port=this.port;this.port=null;this.ready=null;this.tools=[];this.toolsByRoot.clear();this.status='disconnected';for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(Error('Lumen Link остановлен.'));}this.pending.clear();port?.disconnect();}
}
