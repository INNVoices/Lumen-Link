// Mock of the local component for UI acceptance (stand and packaged extension). Same API as
// scripts/native/native-client.js; no process, file system, network or SSH is touched. Data is invented and
// labelled as test data. Control from tests: globalThis.__lumenMock.
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const TOOLS=['project_snapshot','workspace_info','workspace_read_file','workspace_search','workspace_list_files','batch_read','git_status','git_diff','prepare_changes','apply_changes','run_job','job_wait','job_result','terminal_open','terminal_list','terminal_run','terminal_wait','terminal_read','terminal_status','terminal_interrupt','terminal_close','ssh_profiles','ssh_connect','ssh_list','ssh_run','ssh_read','ssh_status','ssh_interrupt','ssh_disconnect']
 .map(name=>({name,description:'Тестовый инструмент стенда',inputSchema:{type:'object',properties:{}}}));
const state=globalThis.__lumenMock={
 bindings:{},policy:{terminal:true,ssh:true,profiles:[{profile:'lab',host:'lab.example.test',user:'deploy',port:null}]},
 chooseRoot:'C:\\Projects\\Lumen Demo — очень длинное название тестового проекта',sessions:new Map(),
 delays:{default:350,run_job:2600},failBuild:true,notify:null,
};
const text=value=>({content:[{type:'text',text:typeof value==='string'?value:JSON.stringify(value)}]});
function snapshot(s){return {sessionId:s.id,conversation:s.conversation,kind:s.kind,title:s.title,state:s.state,cwd:s.cwd??null,target:s.kind==='ssh'?{profile:s.profile,host:s.host}:null,createdAt:s.createdAt,updatedAt:Date.now(),buffer:{start:0,end:s.out.length,dropped:0},command:s.command,error:s.error??null};}
function changed(s){state.notify?.('lumen/session_changed',{session:snapshot(s)});}
function write(s,chunk){s.out+=chunk;changed(s);}
function openSession(conversation,kind,extra){const s={id:'ses_'+Math.random().toString(16).slice(2,10).padEnd(16,'0'),conversation,kind,state:'ready',out:kind==='ssh'?'Connected to lab.example.test\r\n':'PowerShell (стенд)\r\n',command:null,createdAt:Date.now(),...extra};state.sessions.set(s.id,s);changed(s);return s;}
function runCommand(s,command,ms=1200){
 s.lastCommand=command;s.state='busy';s.command={commandId:'cmd_'+Date.now(),state:'running',startedAt:Date.now(),exitCode:null,success:null};write(s,(s.kind==='ssh'?'$ ':'PS> ')+command+'\r\n');
 if(/Start-Sleep/.test(command)){s.timer=null;return;}
 let n=0;const timer=setInterval(()=>{n++;write(s,`[${new Date().toLocaleTimeString('ru-RU')}] ${s.kind==='ssh'?'load average: 0.12, 0.08, 0.05':'Собрано модулей: '+(n*7)} (тестовые данные)\r\n`);if(n>=40&&s.state==='busy'){finish(s,0);}},Math.max(60,ms/8));
 s.timer=timer;
}
function finish(s,code){clearInterval(s.timer);s.state='ready';s.command={...s.command,state:'done',endedAt:Date.now(),exitCode:code,success:code===0};changed(s);}
async function call(conversation,name,args={}){
 await wait(state.delays[name]??state.delays.default);
 const root=state.bindings[conversation];
 switch(name){
 case 'project_snapshot':case 'workspace_info':return text({root,files:42,branch:'main',note:'тестовые данные стенда'});
 case 'workspace_read_file':return text({path:args.path,sha256:'0'.repeat(64),content:'// тестовый файл стенда\nexport const value = 1;\n'});
 case 'workspace_search':return text({query:args.query,matches:[{path:'src/parser.ts',line:48,text:'if (!emptyLine) return;'}]});
 case 'git_status':return text({branch:'main',clean:false,changed:['src/parser.ts']});
 case 'prepare_changes':return text({changeSetId:'5d1c0b8e-0000-4000-8000-000000000000',files:[{path:'src/parser.ts',operation:'replace'}],diff:'--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -48 +48 @@\n-  if (!line) return;\n+  if (line === undefined) return;'});
 case 'apply_changes':return text({applied:true,files:[{path:'src/parser.ts'}]});
 case 'run_job':{const build=(args.args??[]).includes('build');const fail=build&&state.failBuild;return text({jobId:'3f1c0b8e-0000-4000-8000-00000000000'+(fail?'1':'2'),program:args.program,state:fail?'failed':'completed',available:true,exitCode:fail?1:0,durationMs:2600,stdout:fail?'> tsc -p .':'Tests: 42 passed (тестовые данные)',stderr:fail?'src/parser.ts(48,7): error TS2367: This comparison appears to be unintentional.':''});}
 case 'terminal_open':{const s=openSession(conversation,'terminal',{title:'PowerShell',cwd:root});return text(snapshot(s));}
 case 'ssh_profiles':return text({profiles:state.policy.profiles});
 case 'ssh_connect':{const p=state.policy.profiles.find(x=>x.profile===args.profile);if(!p)return {...text('Неизвестный SSH-профиль'),isError:true};const s=openSession(conversation,'ssh',{title:p.profile,profile:p.profile,host:p.host});return text(snapshot(s));}
 case 'terminal_run':case 'ssh_run':{const s=state.sessions.get(args.sessionId);if(!s||s.conversation!==conversation)return {...text('Сессия не найдена в этом чате.'),isError:true};runCommand(s,args.command);await wait(Math.min(args.waitMs??600,1500));return text({...snapshot(s),output:s.out.slice(-400)});}
 case 'terminal_list':case 'ssh_list':return text({sessions:[...state.sessions.values()].filter(s=>s.conversation===conversation).map(snapshot)});
 default:return text({ok:true,tool:name,note:'тестовые данные стенда'});
 }
}
export class NativeClient{
 constructor(){this.tools=[];this.toolsByRoot=new Map();this.info={};this.status='disconnected';this.onNotification=null;this.port=null;this.pending=new Map();}
 connect(){}
 async ensure(){await wait(120);this.status='connected';state.notify=(method,params)=>this.onNotification?.(method,params);}
 async request(method,params={}){
  await this.ensure();const conversation=params?._lumen?.conversation??'__default';
  switch(method){
  case 'agent/status':return {version:'mock',workspaceRoot:state.bindings[conversation]??null,conversation,transport:'native'};
  case 'agent/policy':return {terminal:state.policy.terminal,ssh:state.policy.ssh,profiles:state.policy.ssh?state.policy.profiles:[]};
  case 'agent/conversation_rename':{const {from,to}=params;if(state.bindings[from]&&!state.bindings[to])state.bindings[to]=state.bindings[from];delete state.bindings[from];for(const s of state.sessions.values())if(s.conversation===from)s.conversation=to;return {ok:true};}
  case 'session/list':return {sessions:[...state.sessions.values()].filter(s=>s.conversation===conversation).map(snapshot)};
  case 'session/read':{const s=state.sessions.get(params.sessionId);if(!s||s.conversation!==conversation)throw Error('Сессия не найдена в этом чате.');const from=Math.max(0,params.from??0),max=params.maxChars??16000;const chunk=s.out.slice(from,from+max);return {...snapshot(s),from,next:from+chunk.length,end:s.out.length,dropped:0,text:chunk};}
  case 'session/status':return snapshot(state.sessions.get(params.sessionId));
  case 'session/interrupt':{const s=state.sessions.get(params.sessionId);if(s?.state==='busy'&&/Start-Sleep/.test(s.lastCommand??''))return {...snapshot(s),interrupted:false,reason:'Команда выполняется внутри самой оболочки. Её можно остановить только с force=true, что закроет сессию.'};if(s?.state==='busy'){write(s,'^C\r\n');finish(s,130);}return {...snapshot(s),interrupted:true};}
  case 'session/close':{const s=state.sessions.get(params.sessionId);if(s){clearInterval(s.timer);s.state='closed';changed(s);state.sessions.delete(s.id);}return {closed:true};}
  default:throw Error('mock: '+method);
  }
 }
 async conversation(conversation){return this.request('agent/status',{_lumen:{conversation}});}
 async toolsFor(conversation){await this.ensure();const root=state.bindings[conversation]??null;const tools=root?TOOLS:[];if(root)this.toolsByRoot.set(root,tools);this.tools=tools;return {tools,workspaceRoot:root};}
 async chooseWorkspace(conversation){await this.ensure();await wait(200);state.bindings[conversation]=state.chooseRoot;state.notify?.('lumen/conversation_changed',{conversation,workspaceRoot:state.chooseRoot});return {ok:true,workspaceRoot:state.chooseRoot,conversation};}
 async callTool(name,args,context){await this.ensure();return call(context?.conversation??'__default',name,args??{});}
 close(){this.status='disconnected';this.tools=[];this.toolsByRoot.clear();}
}
