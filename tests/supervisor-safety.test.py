"""Ownership and persistent-stop regression for the browser supervisor."""
import importlib.machinery, importlib.util, json, os, tempfile
from pathlib import Path

REPO=Path(__file__).resolve().parent.parent
with tempfile.TemporaryDirectory(prefix='gpt-agent-supervisor-test-') as folder:
    root=Path(folder)
    auth=root/'auth.json';auth.write_text(json.dumps({'origin':'chrome-extension://'+'a'*32,'token':'test-only'}))
    os.environ['GPT_AGENT_BROWSER_AUTH']=str(auth)
    loader=importlib.machinery.SourceFileLoader('supervisor_test',str(REPO/'vendor/web-mcp-bridge/server/start_bridge_loop.pyw'))
    spec=importlib.util.spec_from_loader(loader.name,loader)
    module=importlib.util.module_from_spec(spec);loader.exec_module(module)
    config=root/'servers.json';config.write_text('{}')
    module.CONFIG=str(config)
    own=f'python "{module.DIR}/mcp_ws_bridge.py" --config "{config}"'
    foreign=f'python "{module.DIR}/mcp_ws_bridge.py" --config "{config}.foreign"'
    elsewhere='python "C:/another-project/mcp_ws_bridge.py" --config "C:/another-project/servers.json"'
    module.list_bridge_procs=lambda:[(1,own,'bridge'),(2,foreign,'bridge'),(3,elsewhere,'bridge'),(4,own,'launcher')]
    killed=[];module.kill_tree=killed.append
    assert module.kill_bridges()==[1],killed
    assert killed==[1],killed
    paused=root/'.paused'
    launcher=module.Launcher(config=str(config),paused_file=str(paused),killer=lambda **kwargs:[])
    launcher._shutdown_current=lambda *args:None
    launcher.do_stop();assert paused.exists()
    replacement=module.Launcher(config=str(config),paused_file=str(paused),killer=lambda **kwargs:[])
    assert replacement.paused
    replacement.do_start();assert not paused.exists()
    replacement.do_restart();assert not paused.exists()
    # An existing launcher must not be stopped when a duplicate exits.
    service=(REPO/'scripts/browser-service.pyw').read_text()
    assert 'finally:' not in service and 'launcher.do_stop()' not in service
    captures=[]
    class Done:
        returncode=0
    module.subprocess.run=lambda args,**kwargs:(captures.append(args) or Done())
    module.spawn_bridge(replacement)
    assert Path(captures[0][1]).is_absolute() and str(config) in captures[0]
print('PASS: exact configuration ownership, no foreign process termination, persistent Stop, duplicate exit')
