import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {JSDOM} from 'jsdom';
const root=new URL('../vendor/web-mcp-bridge/',import.meta.url);
async function setup(){
 const dom=new JSDOM('<main></main><form><textarea id="prompt-textarea"></textarea></form>',{url:'https://chatgpt.com/c/receipt',runScripts:'outside-only'});
 const w=dom.window;w.chrome={runtime:{id:'test'}};
 for(const file of ['shared/i18n.js','content_scripts/utils.js','content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js'])w.eval(await readFile(new URL(file,root),'utf8'));
 w.WMB.waitFor=async fn=>fn();return dom;
}
test('successful delivery is confirmed when ChatGPT omits message role attributes',async()=>{
 const dom=await setup();const w=dom.window;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com');const input=w.document.querySelector('textarea');
  const text='[MCP_RESULT server="g" tool="workspace_info" status="ok"]\n[GPT_AGENT_DELIVERY:fixture-id]\n{}\n[/MCP_RESULT]';
  w.WMB.dom.setText=async(el,value)=>{el.value=value;return true;};
  adapter.submit=async()=>{const bubble=w.document.createElement('div');bubble.className='user-bubble';bubble.textContent=input.value;w.document.querySelector('main').append(bubble);input.value='';return true;};
  const result=await adapter.sendToolResult(text,{deliveryId:'fixture-id'});assert.equal(result.ok,true,'Visible submitted receipt must confirm delivery without role selectors');
 }finally{w.close();}
});
test('receipt in composer, script or unrelated id never confirms delivery',async()=>{
 const dom=await setup();const w=dom.window;
 try{
  const input=w.document.querySelector('textarea');input.value='[GPT_AGENT_DELIVERY:private]';
  const edit=w.document.createElement('div');edit.setAttribute('contenteditable','true');edit.textContent='[GPT_AGENT_DELIVERY:private]';w.document.body.append(edit);
  const script=w.document.createElement('script');script.textContent='[GPT_AGENT_DELIVERY:private]';w.document.body.append(script);
  assert.equal(w.WMB.deliveryReceipt?.('private'),false);
  const quote=w.document.createElement('div');quote.dataset.messageAuthorRole='assistant';quote.textContent='[GPT_AGENT_DELIVERY:quoted]';w.document.querySelector('main').append(quote);
  const loose=w.document.createElement('p');loose.textContent='[GPT_AGENT_DELIVERY:loose]';w.document.querySelector('main').append(loose);
  assert.equal(w.WMB.deliveryReceipt('quoted'),false,'An assistant quoting a marker is not a delivery');
  assert.equal(w.WMB.deliveryReceipt('loose'),false,'Text outside a user message is not a delivery');
  const bubble=w.document.createElement('div');bubble.dataset.messageAuthorRole='user';bubble.innerHTML='<p><span>[GPT_AGENT_</span><span>DELIVERY:actual]</span></p>';w.document.querySelector('main').append(bubble);
  assert.equal(w.WMB.deliveryReceipt('actual'),true);assert.equal(w.WMB.deliveryReceipt('private'),false);
 }finally{w.close();}
});

test('a posted receipt finishes delivery while React still shows the result in the composer',async()=>{
 const dom=await setup();const w=dom.window;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com'),input=w.document.querySelector('textarea');
  const text='[MCP_RESULT server="g" tool="apply_changes" status="ok"]\n[GPT_AGENT_DELIVERY:fixture-lag]\n{}\n[/MCP_RESULT]';
  let attempts=0;
  w.WMB.dom.setText=async(el,value)=>{el.value=value;return true;};
  w.WMB.sleep=async()=>{throw Error('Retry after the receipt was already visible');};
  adapter.submit=async()=>{
   attempts+=1;
   const bubble=w.document.createElement('div');bubble.dataset.messageAuthorRole='user';bubble.textContent=input.value;
   w.document.querySelector('main').append(bubble);
   return true;
  };
  assert.equal((await adapter.sendToolResult(text,{deliveryId:'fixture-lag'})).ok,true);
  assert.equal(input.value,'','An accepted result no longer blocks the next delivery');
  input.value='Новый черновик';
  assert.equal((await adapter.sendToolResult(text,{deliveryId:'fixture-lag'})).ok,true);
  assert.equal(input.value,'Новый черновик');
  assert.equal(attempts,1);
 }finally{w.close();}
});
test('transport text is never displayed in the composer; a user draft is never masked',async()=>{
 const dom=await setup();const w=dom.window;
 try{
  const adapter=w.WMB.findAdapter('chatgpt.com');const input=w.document.querySelector('textarea');let maskedWhileWriting=null;
  w.WMB.dom.setText=async(el,value)=>{maskedWhileWriting=el.hasAttribute('data-lumen-transport');el.value=value;return true;};
  adapter.submit=async()=>{const bubble=w.document.createElement('div');bubble.dataset.messageAuthorRole='user';bubble.textContent=input.value;w.document.querySelector('main').append(bubble);input.value='';return true;};
  const result=await adapter.sendToolResult('[MCP_RESULT server="g" tool="git_status" status="ok"]\n[GPT_AGENT_DELIVERY:mask-id]\n{}\n[/MCP_RESULT]',{deliveryId:'mask-id'});
  assert.equal(result.ok,true);assert.equal(maskedWhileWriting,true,'Result text is written into a masked composer');
  assert.equal(input.hasAttribute('data-lumen-transport'),false,'Mask is removed after sending');
  input.value='черновик пользователя';const deferred=await adapter.sendToolResult('x');
  assert.equal(deferred.deferred,true);assert.equal(input.hasAttribute('data-lumen-transport'),false,'A draft stays visible');
 }finally{w.close();}
});

test('an edit during the contenteditable cleanup survives the delayed fallback',async()=>{
 const dom=await setup();const w=dom.window;
 try{
  const field=w.document.createElement('div');
  field.setAttribute('contenteditable','true');field.textContent='accepted result';
  w.document.body.append(field);
  w.document.execCommand=()=>true;
  w.WMB.sleep=async()=>{field.textContent='my new draft';};
  assert.equal(await w.WMB.dom.clear(field,'accepted result'),false);
  assert.equal(field.textContent,'my new draft');
 }finally{w.close();}
});
