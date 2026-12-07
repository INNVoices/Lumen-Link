// Browser acceptance of Lumen Link: the PACKAGED extension (from the last `npm run package:windows`) in an isolated
// Chromium profile. The local component is the mock from tests/acceptance (no processes, no network, no SSH).
//   FIXTURE  — https://chatgpt.com/* is served from tests/panel-preview.html (ChatGPT-like DOM, not ChatGPT).
//   LIVE UI  — the real chatgpt.com home page, logged out, observed only: nothing is typed or sent.
// Usage: node tests/acceptance/run.mjs [--no-live]   → screenshots and report in .packaging/acceptance/after/
import {createRequire} from 'node:module';
const {chromium} = createRequire(new URL('../../harness/package.json', import.meta.url))('playwright');
import {cpSync,mkdirSync,readFileSync,writeFileSync,existsSync,mkdtempSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..');
const out=path.join(root,'.packaging','acceptance','after');mkdirSync(out,{recursive:true});
const work=mkdtempSync(path.join(os.tmpdir(),'lumen-accept-'));const ext=path.join(work,'extension');
let staged;
if(process.argv.includes('--source')){
  // Iteration mode: the extension assembled from sources with the same rules as scripts/native/stage-package.mjs.
  staged='source';const vendor=path.join(root,'vendor','web-mcp-bridge');
  cpSync(vendor,ext,{recursive:true,filter:file=>{const rel=path.relative(vendor,file).split(path.sep).join('/');if(rel.split('/').some(p=>['server','editor','welcome'].includes(p)))return false;if(rel.startsWith('popup/'))return ['popup/popup.html','popup/gpt-agent.js'].includes(rel);if(rel.startsWith('background/'))return ['background/delivery-outbox.js','background/job-wait.js','background/operation-store.js','background/conversation-store.js','background/lease-watch.js'].includes(rel);if(rel.startsWith('content_scripts/adapters/'))return ['content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js'].includes(rel);return rel!=='shared/agent-connection.js';}});
  cpSync(path.join(root,'scripts','native','native-background.js'),path.join(ext,'background','background.js'));
  cpSync(path.join(root,'scripts','native','project-instructions.js'),path.join(ext,'background','project-instructions.js'));
  writeFileSync(path.join(ext,'background','build-info.js'),'export const revision="source";\n');
  const manifest=JSON.parse(readFileSync(path.join(vendor,'manifest.json'),'utf8'));manifest.permissions=['storage','nativeMessaging','alarms'];manifest.host_permissions=['https://chatgpt.com/*'];writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest,null,2));
  const constants=await import(pathToFileURL(path.join(vendor,'shared','constants.js')).href);
  writeFileSync(path.join(ext,'shared','constants.js'),`export const STORAGE_KEYS=${JSON.stringify(constants.STORAGE_KEYS)};
export const PERMISSIONS=${JSON.stringify(constants.PERMISSIONS)};
export const DEFAULT_SETTINGS=${JSON.stringify({...constants.DEFAULT_SETTINGS,language:'ru',autoDiscover:false})};
`);
}else{
  const build=JSON.parse(readFileSync(path.join(root,'.packaging','build-result.json'),'utf8').replace(/^﻿/,''));
  staged=path.join(build.stage,'extension');
  if(!existsSync(staged))throw Error('Run npm run package:windows first: '+staged);
  cpSync(staged,ext,{recursive:true});
}
cpSync(path.join(root,'tests','acceptance','mock-native-client.js'),path.join(ext,'background','native-client.js'));
const stand=readFileSync(path.join(root,'tests','panel-preview.html'),'utf8');
const results=[];const check=(name,ok,detail='')=>{results.push({name,ok:!!ok,detail});console.log((ok?'PASS ':'FAIL ')+name+(detail?' — '+detail:''));};
const context=await chromium.launchPersistentContext(path.join(work,'profile'),{channel:'chromium',headless:true,viewport:{width:1440,height:900},
  args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`]});
const isExtensionWorker = candidate => candidate.url().startsWith('chrome-extension://');
const worker = context.serviceWorkers().find(isExtensionWorker) ??
  await context.waitForEvent('serviceworker', {predicate: isExtensionWorker, timeout: 30000});
const deadline = Date.now() + 15000;
while (!await worker.evaluate(() => !!globalThis.chrome?.storage?.local && !!globalThis.__lumenMock).catch(() => false)) {
  if (Date.now() >= deadline) throw Error('Fixture extension worker did not initialize chrome.storage and its mock native client');
  await new Promise(resolve => setTimeout(resolve, 100));
}
const extensionId=new URL(worker.url()).host;
await worker.evaluate(async()=>{const s=(await chrome.storage.local.get('wmb_settings')).wmb_settings??{};await chrome.storage.local.set({wmb_settings:{...s,bridgeEnabled:true,defaultPermission:'allow',terminalPermission:'allow',sshPermission:'allow',responseDelayMs:0}});});
await context.route('https://chatgpt.com/**',route=>route.request().resourceType()==='document'?route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:stand}):route.fulfill({status:204,body:''}));
const page=context.pages()[0]??await context.newPage();
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const shot=(name,opts={})=>page.screenshot({path:path.join(out,name+'.png'),...opts});
const host=()=>page.locator('[data-gpt-agent-panel]');
const inPanel=(fn,...args)=>page.evaluate(([f,a])=>{const r=document.querySelector('[data-gpt-agent-panel]').shadowRoot;return new Function('r','a','return ('+f+')(r,a)')(r,a);},[fn.toString(),args]);
const signal=()=>page.evaluate(()=>document.querySelector('[data-gpt-agent-panel]')?.dataset.signal);
const visibleProtocol=()=>page.evaluate(()=>{const w=document.createTreeWalker(document.querySelector('#thread'),NodeFilter.SHOW_TEXT);let o='';for(let n=w.nextNode();n;n=w.nextNode()){const p=n.parentElement;if(p.closest('[data-lumen-hidden]'))continue;if(!p.getClientRects().length)continue;o+=n.nodeValue+'\n';}return (o.match(/GPT_AGENT_CONTEXT|LUMEN_PROJECT_CONTEXT|MCP_RESULT|GPT_AGENT_DELIVERY|mcp_call|\[WMB\]|Продолжи исходную задачу/)||[])[0]??null;});
const typeAndSend=async text=>{await page.click('#prompt-textarea');await page.keyboard.type(text,{delay:2});await page.keyboard.press('Enter');};
const until=async(fn,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return true;await page.waitForTimeout(150);}return false;};
const geometry=()=>page.evaluate(()=>{const h=document.querySelector('[data-gpt-agent-panel]'),f=document.querySelector('#composer');const r=h.shadowRoot.querySelector('.bar').getBoundingClientRect(),c=f.getBoundingClientRect(),s=h.shadowRoot.querySelector('.signal').getBoundingClientRect();return {bar:[r.left,r.top,r.right,r.bottom],composer:[c.left,c.top,c.right,c.bottom],signal:[s.left,s.top,s.width,s.height],scrollX:document.documentElement.scrollWidth>innerWidth};});

process.on('unhandledRejection',async e=>{try{await page.screenshot({path:path.join(out,'zz-failure.png')});}catch{}console.log('ABORT',String(e.message).split('\n')[0]);process.exit(1);});
// ───────── FIXTURE + PACKAGED ─────────
// Interaction goes through real Playwright clicks and keys (hit-tested); page.evaluate is used only to read state.
const P=sel=>page.locator('[data-gpt-agent-panel]').locator(sel);
const openPanel=async()=>{if(await P('.heading').getAttribute('aria-expanded')!=='true')await P('.heading').click();};
const closePanel=async()=>{if(await P('.heading').getAttribute('aria-expanded')==='true')await P('.heading').click();};
const logText=()=>page.evaluate(()=>[...document.querySelectorAll('[data-lumen-log]')].map(h=>h.shadowRoot.textContent).join(' '));
const threadText=()=>page.evaluate(()=>document.querySelector('#thread').textContent);
const hitTest=async locator=>{const box=await locator.boundingBox();if(!box)return false;return page.evaluate(([x,y])=>{let el=document.elementFromPoint(x,y);while(el?.shadowRoot){const inner=el.shadowRoot.elementFromPoint(x,y);if(!inner||inner===el)break;el=inner;}return el?.closest?.('button,select,summary,textarea')!=null;},[box.x+box.width/2,box.y+box.height/2]);};

await page.goto('https://chatgpt.com/?extension=1&clean&start');await page.waitForSelector('[data-gpt-agent-panel]',{timeout:15000});await page.waitForTimeout(1200);
await shot('01-start-new-chat');
check('new chat: no project, neutral state',/Выбрать проект/.test(await P('.chip').textContent())&&!/Ошибка/.test(await P('.bar').textContent()),await signal());
check('project chip is reachable by the pointer (hit test)',await hitTest(P('.chip')));
await P('.chip').click();
check('project chosen: calm Lumen Signal',await until(async()=>(await signal())==='ready'),await signal());
const g0=await geometry();
check('signal follows the composer exactly, no geometry change',Math.abs(g0.signal[0]-g0.composer[0])<1&&Math.abs(g0.signal[2]-(g0.composer[2]-g0.composer[0]))<1&&!g0.scrollX,JSON.stringify(g0));
await shot('02-ready-signal',{clip:{x:300,y:600,width:1140,height:300}});
await openPanel();
await P('details[data-disclosure="project-instructions"] > summary').click();
const projectRule='Работай офлайн. Не запускай игру или cook без отдельного разрешения.';
await P('details[data-disclosure="project-instructions"] textarea').fill(projectRule);
await P('[data-focus="project-instructions-save"]').click();
check('Project Instructions save to the selected workspace',await until(()=>worker.evaluate(async()=>Object.values((await chrome.storage.local.get('lumen_link_project_instructions_v1')).lumen_link_project_instructions_v1??{}).some(v=>v.text==='Работай офлайн. Не запускай игру или cook без отдельного разрешения.')),5000));
await closePanel();
await typeAndSend('#work Проверь проект, найди причину ошибки и исправь её.');
check('typed request gets the Lumen context and starts the agent',await until(async()=>(await signal())==='working'||(await page.locator('[data-lumen-log]').count())>0,15000));
let protocolSeen=null;for(let i=0;i<30&&!protocolSeen;i++){protocolSeen=await visibleProtocol();await page.waitForTimeout(100);}
check('no transport text visible while the agent works',!protocolSeen,protocolSeen??'');
const projectContextProof=await page.evaluate(()=>{const m=[...document.querySelectorAll('[data-message-author-role="user"]')].find(x=>x.textContent.includes('Проверь проект'));return {marker:m?.textContent.includes('[LUMEN_PROJECT_CONTEXT v=1]')??false,rule:m?.textContent.includes('Работай офлайн.')??false,visibleText:m?.querySelector('[data-lumen-context] [data-text]')?.textContent??''};});
check('manual send carries project instructions into model-visible context without exposing them as chat text',projectContextProof.marker&&projectContextProof.rule&&projectContextProof.visibleText.includes('Проверь проект'),JSON.stringify(projectContextProof));
await openPanel();
check('auto-follow control is part of the existing Lumen bar',await P('.follow').isVisible());
await page.waitForTimeout(1000);
await page.evaluate(()=>{const t=document.querySelector('#transcript');t.dispatchEvent(new WheelEvent('wheel',{deltaY:-180,bubbles:true}));t.scrollTop=0;t.dispatchEvent(new Event('scroll'));});
check('manual scroll-up pauses conversation auto-follow',await until(async()=>(await P('.follow').getAttribute('aria-pressed'))==='false',3000));
const pausedScroll=await page.evaluate(()=>{const t=document.querySelector('#transcript');const a=document.createElement('article');a.dataset.turn='assistant';const m=document.createElement('div');m.dataset.messageAuthorRole='assistant';m.dataset.messageId='follow-acceptance';m.textContent='Дополнительный потоковый текст';a.append(m);document.querySelector('#thread').append(a);return t.scrollTop;});
await page.waitForTimeout(250);
check('new content does not pull a manually paused reader to the bottom',await page.evaluate(before=>document.querySelector('#transcript').scrollTop===before,pausedScroll));
await page.evaluate(()=>{const t=document.querySelector('#transcript');t.scrollTop=t.scrollHeight;t.dispatchEvent(new Event('scroll'));});
check('returning to the bottom resumes auto-follow',await until(async()=>(await P('.follow').getAttribute('aria-pressed'))==='true',3000));
await closePanel();
await page.waitForTimeout(600);await shot('03-working');
// Queue: Enter while the task runs queues once; a second Enter adds nothing; an edited draft is kept.
await page.locator('#prompt-textarea').click();await page.keyboard.type('Потом обнови README');await page.keyboard.press('Enter');await page.keyboard.press('Enter');
check('Enter during a running task queues the draft once',await until(()=>page.evaluate(()=>{const q=document.querySelector('[data-gpt-agent-panel]').shadowRoot.querySelector('.queue');return !q.hidden&&q.querySelectorAll('.qitem').length===1;}),5000));
check('the composer is empty after queueing',await until(async()=>(await page.locator('#prompt-textarea').inputValue())==='',3000));
await page.keyboard.type('Второе поручение');await page.keyboard.press('Enter');await page.keyboard.type(' — дописано');
await page.waitForTimeout(800);
check('a draft changed while queueing is not cleared',/дописано/.test(await page.locator('#prompt-textarea').inputValue()),await page.locator('#prompt-textarea').inputValue());
await page.locator('#prompt-textarea').fill('');
await P('.queue-head [aria-label="Приостановить очередь"]').click();
check('queue pause',await until(()=>P('.queue-head').textContent().then(t=>/пауза/.test(t)),3000));
await P('.qitem').nth(1).hover();await P('.qitem').nth(1).locator('[aria-label="Выше"]').click();
check('queue reorder',await until(async()=>/Второе/.test(await P('.qitem').first().textContent()),3000));
await P('.qitem').first().hover();await P('.qitem').first().locator('[aria-label="Изменить"]').click();
await page.keyboard.press('End');await page.keyboard.press('Shift+Enter');await page.keyboard.type('вторая строка');await page.keyboard.press('Enter');
check('queue edit keeps several lines',await until(()=>worker.evaluate(async()=>Object.values((await chrome.storage.local.get('lumen_link_conversations_v1')).lumen_link_conversations_v1).some(c=>c.queue.some(i=>/поручение\nвторая строка/.test(i.text)))),3000));
await shot('04-queue',{clip:{x:300,y:520,width:1140,height:380}});
await P('.queue-head [aria-label="Продолжить очередь"]').click();
check('queue resume',await until(()=>P('.queue-head').textContent().then(t=>!/пауза/.test(t)),3000));
check('work log finishes and collapses',await until(async()=>/\d+ действ/.test(await logText()),40000));
check('queued messages are sent after the task, in order',await until(()=>page.evaluate(()=>{const t=[...document.querySelectorAll('[data-message-author-role=user]')].map(m=>m.textContent);const a=t.findIndex(x=>/Второе поручение/.test(x)),b=t.findIndex(x=>/Потом обнови README/.test(x));return a>=0&&b>a;}),45000));
check('queued sends also receive the active project instructions',await page.evaluate(()=>{const m=[...document.querySelectorAll('[data-message-author-role="user"]')].find(x=>x.textContent.includes('Потом обнови README'));return Boolean(m&&m.textContent.includes('[LUMEN_PROJECT_CONTEXT v=1]')&&m.textContent.includes('Работай офлайн.'));}));
check('no transport text after completion',!(await visibleProtocol()),await visibleProtocol()??'');
// Unknown send outcome: resolved explicitly, never resent by itself.
await worker.evaluate(async()=>{const all=(await chrome.storage.local.get('lumen_link_conversations_v1')).lumen_link_conversations_v1;const c=Object.values(all).find(x=>x.id.startsWith('t_'));c.queue.push({id:'q_unknownfixture000000',text:'Неясная отправка',state:'unknown',createdAt:Date.now(),updatedAt:Date.now(),error:'тест'});c.paused=true;c.pauseReason='unknown_outcome';await chrome.storage.local.set({lumen_link_conversations_v1:all});});
await page.reload();await page.waitForSelector('[data-gpt-agent-panel]');await page.waitForTimeout(1500);
check('unknown send is shown with explicit actions',await until(async()=>/исход неизвестен/.test(await P('.queue').textContent()),5000));
await shot('05-queue-unknown',{clip:{x:300,y:600,width:1140,height:300}});
await P('.qitem.unknown').locator('button',{hasText:'Отправлено'}).click();
check('"sent" resolves the unknown message without sending it',await until(async()=>await P('.queue').isHidden(),5000)&&!/Неясная отправка/.test(await threadText()));
await page.waitForTimeout(800);await shot('05-done');
// Error
await typeAndSend('#fail Собери проект.');
check('build error visible in the collapsed log',await until(async()=>/exit code 1/.test(await logText()),30000));
await page.waitForTimeout(2500);await shot('06-error');
// Persistence: expanded log survives reload
const errorHead=page.locator('[data-lumen-log]').last().locator('.head');await errorHead.click();
await page.waitForTimeout(300);await page.reload();await page.waitForSelector('[data-gpt-agent-panel]');await page.waitForTimeout(2000);
check('expanded history stays expanded after reload',await page.evaluate(()=>[...document.querySelectorAll('[data-lumen-log]')].some(h=>h.shadowRoot.querySelector('.head')?.getAttribute('aria-expanded')==='true'&&/exit code 1/.test(h.shadowRoot.textContent))));
// Terminal session: open by click, follow output, keep scroll and selection
await typeAndSend('#terminal Запусти сборку в режиме наблюдения.');
await until(async()=>/Терминал открыт/.test(await threadText()),25000);
await openPanel();await P('details[data-disclosure=sessions] > summary').click();
check('terminal session listed in the panel',await until(async()=>/PowerShell/.test(await P('.sessions').textContent()),10000));
await P('.session').first().click();await page.waitForTimeout(2500);
const term=await page.evaluate(()=>{const t=document.querySelector('[data-gpt-agent-panel]').shadowRoot.querySelector('.terminal');return t?{len:t.textContent.length,scroll:t.scrollTop,height:t.scrollHeight,client:t.clientHeight}:null;});
check('terminal output streams in chunks and follows the end',term&&term.len>100&&term.scroll+term.client>=term.height-10,JSON.stringify(term));
await shot('07-terminal');
const termBox=P('.terminal');await termBox.hover();await page.mouse.wheel(0,-2000);await page.waitForTimeout(400);
await termBox.click({position:{x:40,y:30},clickCount:3});const before=await page.evaluate(()=>String(document.getSelection()));
await page.waitForTimeout(1500);
const after=await page.evaluate(()=>({sel:String(document.getSelection()),scroll:document.querySelector('[data-gpt-agent-panel]').shadowRoot.querySelector('.terminal').scrollTop}));
check('new output keeps the user selection and scroll position',before.length>5&&after.sel===before&&after.scroll<60,JSON.stringify({before:before.slice(0,30),after}));
await page.reload();await page.waitForSelector('[data-gpt-agent-panel]');await page.waitForTimeout(1500);
await P('.heading').click();await page.waitForTimeout(1200);
check('selected session and its scroll position survive reload',await until(async()=>(await P('.terminal').count())>0&&await page.evaluate(()=>document.querySelector('[data-gpt-agent-panel]').shadowRoot.querySelector('.terminal').scrollTop<60),5000));
// Interrupt refused: reason shown
await P('[aria-label="Назад к панели"]').click();await closePanel();
await typeAndSend('#sleep Подожди в терминале.');
await until(async()=>/Ожидание запущено/.test(await threadText()),25000);
await openPanel();await page.waitForTimeout(400);if(process.env.LUMEN_DEBUG){await shot('zz-before-sleep');console.log('DBG',await P('.content').textContent().catch(e=>e.message));}
const sleepSession=P('.session');if((await P('details[data-disclosure=sessions]').getAttribute('open'))===null)await P('details[data-disclosure=sessions] > summary').click();await sleepSession.first().click();await page.waitForTimeout(800);
await P('button').filter({hasText:'Прервать'}).click();
check('a refused interrupt shows its reason',await until(async()=>/Команда не прервана: Команда выполняется внутри самой оболочки/.test(await P('.notice').textContent()),5000));
await shot('07b-interrupt-refused');
await P('[aria-label="Назад к панели"]').click();await closePanel();
// SSH session
await typeAndSend('#ssh Проверь, как работает сервер lab.');
await until(async()=>/работает 12 дней/.test(await threadText()),25000);
await openPanel();if((await P('details[data-disclosure=sessions]').getAttribute('open'))===null)await P('details[data-disclosure=sessions] > summary').click();const sshRow=P('.session').filter({hasText:'удалённо'});await sshRow.click();await page.waitForTimeout(1200);
check('SSH session names its server',/Удалённо: lab · lab\.example\.test/.test(await P('.where').textContent()));
await shot('08-ssh');
await P('[aria-label="Назад к панели"]').click();
// Approval with a native menu open
await P('#ll-permission').selectOption('ask');await closePanel();await page.waitForTimeout(400);
await typeAndSend('#approval Исправь найденную ошибку.');
const approve=page.locator('[data-lumen-log] .actions button',{hasText:'Разрешить'});
check('approval shown in the conversation',await until(async()=>(await approve.count())>0,20000));
await page.evaluate(()=>document.querySelector('#menu').click());await page.waitForTimeout(400);
check('ChatGPT menu stays usable while an approval waits',await page.evaluate(()=>{const m=document.querySelector('.native-menu').getBoundingClientRect();return !!document.elementFromPoint(m.left+20,m.top+20)?.closest('.native-menu');}));
await shot('09-approval-with-menu');
await page.keyboard.press('Escape');await page.evaluate(()=>document.querySelector('#menu').click());
check('approve buttons are reachable by the pointer',await hitTest(approve.first()));
check('approved change runs and the agent finishes',await until(async()=>{if(await approve.count())await approve.first().click().catch(()=>{});return /Исправил разбор/.test(await threadText());},40000));
await openPanel();await P('#ll-permission').selectOption('allow');await closePanel();
if(process.env.LUMEN_DEBUG){await page.waitForTimeout(3000);console.log('DBG2',JSON.stringify(await worker.evaluate(async()=>{const all=await chrome.storage.local.get(['lumen_link_conversations_v1','lumen_link_operations_v1','gpt_agent_outbox_v1']);return {conv:Object.values(all.lumen_link_conversations_v1??{}).map(c=>({id:c.id,task:c.task,q:c.queue.map(i=>i.state)})),ops:(all.lumen_link_operations_v1??[]).filter(o=>!['done','rejected','cancelled'].includes(o.state)||!['delivered',null].includes(o.delivery)).map(o=>o.name+':'+o.state+':'+o.delivery),outbox:(all.gpt_agent_outbox_v1??[]).map(e=>e.state)};})));}
// Ordinary JSON stays visible
await page.evaluate(()=>document.querySelector('#example').click());await page.waitForTimeout(800);
check('ordinary JSON stays visible',await page.evaluate(()=>{const pre=[...document.querySelectorAll('#thread pre')].at(-1);return !pre.closest('[data-lumen-hidden]')&&pre.getClientRects().length>0;}));
// Reduced motion
await page.emulateMedia({reducedMotion:'reduce'});
check('reduced motion: no Signal animation',await page.evaluate(()=>getComputedStyle(document.querySelector('[data-gpt-agent-panel]').shadowRoot.querySelector('.signal'),'::after').animationName==='none'));
await page.emulateMedia({reducedMotion:'no-preference'});
// Panel: keyboard and Escape
await P('.heading').focus();await page.keyboard.press('Enter');
check('panel opens from the keyboard',(await P('.heading').getAttribute('aria-expanded'))==='true');
await shot('16-panel',{clip:{x:300,y:300,width:1140,height:600}});
await page.keyboard.press('Escape');
check('Escape closes the panel',(await P('.heading').getAttribute('aria-expanded'))==='false');
// Viewports, zoom and dark theme on the finished conversation
const cdp=await context.newCDPSession(page);
for(const [w,h,dpr] of [[2560,1440,1],[1920,1080,1],[1280,720,1],[768,900,1],[390,844,1],[1152,720,1.25],[960,600,1.5]]){
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false});
  await page.waitForTimeout(500);const g=await geometry();
  check(`layout ${w}×${h}${dpr!==1?' zoom '+dpr*100+'%':''}: no horizontal scroll, row above composer`,!g.scrollX&&g.bar[3]<=g.composer[1]+1,JSON.stringify(g.bar));
  const png=await cdp.send('Page.captureScreenshot',{format:'png'});writeFileSync(path.join(out,`10-viewport-${w}x${h}${dpr!==1?'-zoom'+dpr*100:''}.png`),Buffer.from(png.data,'base64'));
}
await cdp.send('Emulation.clearDeviceMetricsOverride');await page.setViewportSize({width:1440,height:900});
await page.evaluate(()=>{document.querySelector('#sidebar-toggle').click();document.querySelector('#multiline').click();});await page.waitForTimeout(500);
const gm=await geometry();check('multiline composer: Signal follows the taller composer',Math.abs(gm.signal[3]-(gm.composer[3]-gm.composer[1]))<1,JSON.stringify(gm));
await shot('11-multiline-no-sidebar');
await page.locator('#prompt-textarea').fill('');await page.evaluate(()=>document.querySelector('#sidebar-toggle').click());
await page.emulateMedia({colorScheme:'dark'});await page.evaluate(()=>document.querySelector('#theme').click());await page.waitForTimeout(700);
await shot('12-dark');
check('dark theme: panel follows the composer colours',await page.evaluate(()=>document.querySelector('[data-gpt-agent-panel]').hasAttribute('data-dark')));
await page.evaluate(()=>document.querySelector('#theme').click());await page.emulateMedia({colorScheme:'light'});
// Composer remount
await page.evaluate(()=>document.querySelector('#remount').click());await page.waitForTimeout(700);
const gr=await geometry();check('composer remount: one panel, Signal re-attached to the new composer',await page.evaluate(()=>document.querySelectorAll('[data-gpt-agent-panel]').length===1)&&Math.abs(gr.signal[0]-gr.composer[0])<1&&Math.abs(gr.signal[1]-gr.composer[1])<1,JSON.stringify(gr));
// Chat switch inside the page: the previous project disappears at once
await page.evaluate(()=>{history.pushState(null,'','/c/switched-chat?extension=1&clean');document.querySelector('#thread').replaceChildren();});
await page.waitForTimeout(250);
check('chat switch: old project and activity are cleared at once',/Выбрать проект/.test(await P('.chip').textContent())&&!/Выполняю|работает/.test(await P('.bar').textContent()),await P('.chip').textContent());
// Another chat by navigation
await page.goto('https://chatgpt.com/c/other-chat?extension=1&clean');await page.waitForSelector('[data-gpt-agent-panel]');await page.waitForTimeout(1500);
check('another chat: no project, queue, sessions or activity of the first chat',/Выбрать проект/.test(await P('.chip').textContent())&&await P('.queue').isHidden()&&!/работает|Выполняю/.test(await P('.bar').textContent()));
await shot('13-other-chat');
// Long conversation cost
await page.evaluate(()=>document.querySelector('#long').click());await page.waitForTimeout(800);
const perf=await page.evaluate(async()=>{let long=0;const po=new PerformanceObserver(l=>{for(const e of l.getEntries())long+=e.duration;});po.observe({type:'longtask',buffered:false});const t=performance.now();for(let i=0;i<40;i++){window.fixture.answer('Дополнительный ответ '+i);await new Promise(r=>setTimeout(r,16));}await new Promise(r=>setTimeout(r,500));po.disconnect();return {ms:Math.round(performance.now()-t),longTasks:Math.round(long)};});
check('long conversation: no long tasks while messages stream in',perf.longTasks<200,JSON.stringify(perf));
// Stop: decoration removed; then start again
await page.goto('https://chatgpt.com/c/accept?extension=1&clean');await page.waitForSelector('[data-gpt-agent-panel]');await page.waitForTimeout(1200);
await openPanel();await P('[data-focus=toggle]').click();
check('stop: Signal removed',await until(async()=>(await signal())==='off'&&await page.evaluate(()=>getComputedStyle(document.querySelector('[data-gpt-agent-panel]').shadowRoot.querySelector('.signal')).opacity==='0'),8000),await signal());
await closePanel();await shot('14-stopped',{clip:{x:300,y:600,width:1140,height:300}});
await openPanel();await P('[data-focus=toggle]').click();await until(async()=>(await signal())!=='off',8000);await closePanel();
// Popup
const popup=await context.newPage();await popup.setViewportSize({width:340,height:220});await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);await popup.waitForTimeout(800);
await popup.screenshot({path:path.join(out,'15-popup.png')});check('popup shows the real connection state',/Подключён|Не подключён|Остановлен/.test(await popup.locator('#status').textContent()));await popup.close();
check('no page errors',errors.length===0,errors.slice(0,3).join(' | '));

// ───────── LIVE UI (observation only) ─────────
if(!process.argv.includes('--no-live')){
  await context.unroute('https://chatgpt.com/**');
  try{
    await page.setViewportSize({width:1440,height:900});await page.goto('https://chatgpt.com/',{waitUntil:'domcontentloaded',timeout:45000});
    const mounted=await page.waitForSelector('[data-gpt-agent-panel]',{timeout:30000}).then(()=>true,()=>false);
    await page.waitForTimeout(2500);await shot('20-live-chatgpt');
    if(mounted){
      const live=await page.evaluate(()=>{const h=document.querySelector('[data-gpt-agent-panel]');const input=document.querySelector('#prompt-textarea,#mobile-composer-prompt');const f=input?.closest('form');const b=h.shadowRoot.querySelector('.bar').getBoundingClientRect(),c=f?.getBoundingClientRect();return {bar:b.bottom,composer:c?.top,scrollX:document.documentElement.scrollWidth>innerWidth,signal:h.dataset.signal};});
      check('LIVE chatgpt.com: row mounted above the real composer, no horizontal scroll',live.composer!=null&&live.bar<=live.composer+1&&!live.scrollX,JSON.stringify(live));
      await page.locator('button[aria-label="Добавить файлы и другое"], button[data-composer-action]').first().click({timeout:5000}).then(async()=>{await page.waitForTimeout(600);await shot('21-live-native-menu');check('LIVE: native ChatGPT menu opens above Lumen',await page.evaluate(()=>{const m=[...document.querySelectorAll('nav,[role=menu],[popover]')].find(e=>{const r=e.getBoundingClientRect();return r.height>80&&getComputedStyle(e).boxShadow!=='none';});if(!m)return false;const r=m.getBoundingClientRect();return !!document.elementFromPoint(r.left+30,r.top+30)?.closest('nav,[role=menu],[popover]');}));await page.keyboard.press('Escape');},()=>check('LIVE: native menu',false,'button not found'));
    }else{const challenged=await page.evaluate(()=>/Cloudflare|Подтвердите, что вы человек|Verify you are human/i.test(document.body.innerText+document.documentElement.innerHTML.slice(0,20000)));check('LIVE chatgpt.com: row mounted',false,challenged?'chatgpt.com showed a Cloudflare human check to the automated browser; it is not bypassed':'composer not found');}
  }catch(e){check('LIVE chatgpt.com reachable',false,e.message.split('\n')[0]);}
}
writeFileSync(path.join(out,'report.json'),JSON.stringify({at:new Date().toISOString(),extension:staged,results},null,2));
await context.close();console.log('Temporary profile (not deleted automatically): '+work);
const failed=results.filter(r=>!r.ok);console.log(`\n${results.length-failed.length}/${results.length} passed`);process.exit(failed.length?1:0);
