"""Real WebSocket -> upstream bridge -> compiled GPT-Agent regression."""
import asyncio, importlib.util, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error
from pathlib import Path
import websockets

REPO = Path(__file__).resolve().parent.parent
if not (REPO / 'dist/cli.js').exists():
    raise RuntimeError('Build GPT-Agent before running this integration test')
NODE = shutil.which('node')
assert NODE, 'Node.js is required'
BRIDGE = REPO / 'vendor/web-mcp-bridge/server/mcp_ws_bridge.py'
ORIGIN = 'chrome-extension://' + 'a' * 32
TOKEN = 'test-pairing-token-not-a-real-credential'
def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]

async def run(scratch, ws_port, ctl_port):
    base = f'http://127.0.0.1:{ctl_port}'
    def http(route, origin=None, token=None, method='GET'):
        headers={}
        if origin: headers['Origin']=origin
        if token: headers['X-GPT-Agent-Token']=token
        try:
            with urllib.request.urlopen(urllib.request.Request(base+route,headers=headers,method=method),timeout=3) as response:
                return response.status,json.load(response)
        except urllib.error.HTTPError as error: return error.code,None
    assert http('/health')[0] == 200
    assert http('/servers')[0] == 403
    assert http('/servers',ORIGIN)[0] == 403
    assert http('/servers',None,TOKEN)[0] == 200  # Chrome extension fetch may omit Origin.
    assert http('/servers','https://chatgpt.com',TOKEN)[0] == 403
    assert http('/servers','chrome-extension://'+'b'*32,TOKEN)[0] == 403
    assert http('/servers',ORIGIN,TOKEN)[0] == 200
    assert http('/config',ORIGIN,TOKEN,'POST')[0] == 403
    for denied in [None,'https://chatgpt.com','chrome-extension://'+'b'*32,ORIGIN+'.evil']:
        try:
            async with websockets.connect(f'ws://127.0.0.1:{ws_port}?token={TOKEN}',origin=denied) as ws:
                await asyncio.wait_for(ws.recv(),2)
            raise AssertionError('Untrusted Origin accepted')
        except websockets.exceptions.ConnectionClosed: pass
    try:
        async with websockets.connect(f'ws://127.0.0.1:{ws_port}?token=wrong',origin=ORIGIN) as ws:
            await asyncio.wait_for(ws.recv(),2)
        raise AssertionError('Wrong token accepted')
    except websockets.exceptions.ConnectionClosed: pass
    async with websockets.connect(f'ws://127.0.0.1:{ws_port}?token={TOKEN}',origin=ORIGIN) as ws:
        request_id=0
        async def rpc(method,params):
            nonlocal request_id
            request_id+=1
            await ws.send(json.dumps({'jsonrpc':'2.0','id':request_id,'method':method,'params':params}))
            while True:
                reply=json.loads(await asyncio.wait_for(ws.recv(),10))
                if reply.get('id')==request_id:
                    assert 'error' not in reply,reply
                    return reply['result']
        async def call(name,args={}):
            reply=await rpc('tools/call',{'name':name,'arguments':args})
            assert not reply.get('isError'),reply
            text=reply['content'][0]['text']
            try: return json.loads(text)
            except ValueError: return text
        await rpc('initialize',{'protocolVersion':'2025-03-26','capabilities':{},'clientInfo':{'name':'browser-bridge-regression','version':'1'}})
        await ws.send(json.dumps({'jsonrpc':'2.0','method':'notifications/initialized'}))
        names={t['name'] for t in (await rpc('tools/list',{}))['tools']}
        assert {'workspace_info','git_status','prepare_changes','apply_changes','run_job'} <= names
        assert Path((await call('workspace_info'))['root']).resolve()==scratch.resolve()
        assert '##' in await call('git_status')
        await call('workspace_create_directory',{'path':'nested/test'})
        preview=await call('prepare_changes',{'changes':[{'path':'nested/test/readme.txt','content':'before\n'}]})
        await call('apply_changes',{'changeSetId':preview['changeSetId']})
        old=await call('workspace_read_file',{'path':'nested/test/readme.txt'})
        preview=await call('prepare_changes',{'changes':[{'path':'nested/test/readme.txt','content':'after\n','expectedSha256':old['sha256']}]})
        await call('apply_changes',{'changeSetId':preview['changeSetId']})
        assert (scratch/'nested/test/readme.txt').read_text()=='after\n'
        job=await call('run_job',{'program':'node','args':['-e',"console.log('bridge-job-ok')"]})
        for _ in range(60):
            state=await call('job_status',{'jobId':job['jobId']})
            if state['state'] not in ['running','queued']: break
            await asyncio.sleep(.05)
        assert state['exitCode']==0,state
        assert 'bridge-job-ok' in (await call('job_result',{'jobId':job['jobId']}))['stdout']
        observations=http('/health')[1]['mcp']
        assert any(o['connected'] and o['initialized'] and o['discovered'] and o['calls'] > 0 for o in observations)

with tempfile.TemporaryDirectory(prefix='gpt-agent-browser-test-') as folder:
    scratch=Path(folder).resolve()
    auth=scratch/'auth.json';auth.write_text(json.dumps({'origin':ORIGIN,'token':TOKEN}))
    config=scratch/'agent.json';config.write_text(json.dumps({'profile':'chatgpt-business','workspaceRoot':str(scratch),'commandAllowlist':{'node':NODE}}))
    ws_port,ctl_port=port(),port()
    servers=scratch/'servers.json';servers.write_text(json.dumps({'control_port':ctl_port,'servers':[{'name':'gpt-agent','port':ws_port,'host':'127.0.0.1','cwd':str(REPO),'command':[NODE,str(REPO/'dist/cli.js'),'--config',str(config)]}]}))
    subprocess.run(['git','init',str(scratch)],check=True,capture_output=True)
    env={**os.environ,'GPT_AGENT_BROWSER_AUTH':str(auth),'WMB_NO_KILL':'1','OPENAI_API_KEY':'sentinel-not-a-real-key'}
    # Check the bridge child environment directly, independently of GPT-Agent's own filtering.
    os.environ['GPT_AGENT_BROWSER_AUTH']=str(auth)
    spec=importlib.util.spec_from_file_location('gpt_agent_bridge_test',BRIDGE)
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    os.environ['OPENAI_API_KEY']='sentinel-not-a-real-key'
    async def check_child_env():
        child=await module._spawn(module.ServerConfig(name='env-test',command=[sys.executable,'-c','import os; print(os.environ.get("OPENAI_API_KEY", "missing"))'],env={'OPENAI_API_KEY':'override-also-blocked'}))
        stdout,_=await child.communicate()
        assert stdout.strip()==b'missing'
    asyncio.run(check_child_env())
    for restart in range(2):
        log=(scratch/'bridge.log').open('w',encoding='utf-8')
        bridge=subprocess.Popen([sys.executable,str(BRIDGE),'--config',str(servers)],env=env,stdout=log,stderr=log)
        try:
            for _ in range(60):
                try:
                    urllib.request.urlopen(f'http://127.0.0.1:{ctl_port}/health',timeout=.2).close();break
                except OSError: time.sleep(.1)
            asyncio.run(run(scratch,ws_port,ctl_port))
        finally:
            bridge.terminate();bridge.wait(timeout=8);log.close()
        # The second pass sees an existing file: isolate the reversible fixture.
        (scratch/'nested/test/readme.txt').unlink()
    print('PASS: paired Origin/token, private control, filtered environment, real GPT-Agent read/write/job, restart.')
