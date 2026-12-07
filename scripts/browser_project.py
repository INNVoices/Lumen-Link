"""Local project selection used only by the authenticated extension control endpoint."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def atomic_json(path,data):
    handle,temp=tempfile.mkstemp(prefix='.gpt-agent-',suffix='.tmp',dir=path.parent)
    try:
        with os.fdopen(handle,'w',encoding='utf-8') as stream:
            json.dump(data,stream,ensure_ascii=False,indent=2)
        os.replace(temp,path)
    finally:
        if os.path.exists(temp):os.unlink(temp)

def info(app):
    config=load(app/'gpt-agent.config.json')
    return {'workspaceRoot':config.get('workspaceRoot'),'gitCommit':config.get('allowGitCommit',False),'gitNetwork':config.get('allowGitNetwork',False)}

def set_workspace(app,root):
    selected=Path(root).resolve(strict=True)
    if not selected.is_dir():raise ValueError('Choose an existing project directory')
    config_path=app/'gpt-agent.config.json';settings_path=app/'launcher-settings.json'
    config=load(config_path);settings=load(settings_path)
    config['workspaceRoot']=str(selected);settings['workspaceRoot']=str(selected)
    atomic_json(settings_path,settings)
    atomic_json(config_path,config)
    return info(app)

def choose_workspace(app,repo):
    result=subprocess.run(['powershell.exe','-NoLogo','-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',str(repo/'scripts/select-workspace.ps1')],capture_output=True,text=True,encoding='utf-8',timeout=180,creationflags=0x08000000)
    if result.returncode:raise RuntimeError('Could not open the project folder picker')
    folder=result.stdout.strip()
    if not folder:return {'cancelled':True}
    return set_workspace(app,folder)
