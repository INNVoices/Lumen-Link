"""Windowless entry point for the vendored Web MCP Bridge launcher."""
import importlib.machinery
import importlib.util
import os
import hashlib
from pathlib import Path
from browser_project import info as project_info, choose_workspace

repo = Path(__file__).resolve().parent.parent
state = Path(os.environ['LOCALAPPDATA']) / 'INNVoices/GPT-Agent/browser'
# Preserve Windows runtime variables, never pass unrelated API credentials.
allowed = {'PATH','PATHEXT','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)','COMMONPROGRAMFILES','COMSPEC','OS'}
environment = {name:value for name,value in os.environ.items() if name.upper() in allowed}
environment.update(GPT_AGENT_BROWSER_AUTH=str(state/'bridge-auth.json'), PYTHONUTF8='1', PYTHONUNBUFFERED='1')
os.environ.clear()
os.environ.update(environment)
source = repo / 'vendor/web-mcp-bridge/server/start_bridge_loop.pyw'
loader = importlib.machinery.SourceFileLoader('gpt_agent_browser_service',str(source))
spec = importlib.util.spec_from_loader(loader.name,loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)
module.LOG = str(state/'bridge.log')
module.ALOG = str(state/'launcher.log')
module.CONFIG = str(state/'servers.json')
module.PAUSED_FILE = str(state/'.paused')
launcher = module.Launcher(config=module.CONFIG,paused_file=module.PAUSED_FILE)
inputs=[Path(__file__).resolve(),repo/'scripts/browser_project.py',source,repo/'vendor/web-mcp-bridge/server/mcp_ws_bridge.py']
revision=':'.join(hashlib.sha256(file.read_bytes()).hexdigest() for file in inputs)
original_status=launcher.status
def status():
    return {**original_status(),**project_info(state.parent),'revision':revision}
def choose_project():
    was_paused=launcher.paused
    result=choose_workspace(state.parent,repo)
    if not result.get('cancelled') and not was_paused:launcher.do_restart()
    return {'ok':True,**result}
launcher.status=status
launcher.choose_project=choose_project
raise SystemExit(module.run_forever(launcher))
