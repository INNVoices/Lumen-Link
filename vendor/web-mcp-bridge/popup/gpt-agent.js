let running=false;
const send=msg=>chrome.runtime.sendMessage(msg);
const $=id=>document.getElementById(id);
$('mark').append(globalThis.WMB.ui.icon('lumen',{size:20}));
$('restart').append(globalThis.WMB.ui.icon('restart',{size:18}));
async function refresh(){
 const s=await send({type:'GET_STATE'});
 running=!!s?.bridge?.online&&s.settings?.bridgeEnabled!==false;
 const enabled=s?.settings?.bridgeEnabled!==false;
 $('status').textContent=!s?.ok?(s?.error??'Нет связи с расширением'):running?'Подключён':enabled?'Не подключён: откройте ChatGPT':'Остановлен';
 document.body.classList.toggle('on',running);document.body.classList.toggle('failed',!s?.ok);
 $('toggle').textContent=running?'Остановить':'Запустить';$('toggle').classList.toggle('primary',!running);
 $('restart').disabled=!running;
}
async function act(action){document.querySelectorAll('button').forEach(b=>b.disabled=true);try{const r=await send({type:'BRIDGE_GLOBAL',action});if(!r.ok)throw Error(r.error);await refresh();}catch(e){$('status').textContent=e.message;document.body.classList.add('failed');}finally{document.querySelectorAll('button').forEach(b=>b.disabled=false);if(!running)$('restart').disabled=true;}}
$('toggle').onclick=()=>act(running?'stop':'start');
$('restart').onclick=()=>act('restart');
refresh();setInterval(refresh,3000);
