"""Project choice without opening native dialogs or touching the user's real workspace."""
import importlib.util,json,sys,tempfile
from pathlib import Path
REPO=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location('browser_project_test',REPO/'scripts/browser_project.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
with tempfile.TemporaryDirectory(prefix='gpt-agent-project-fixture-') as folder:
    root=Path(folder);app=root/'state';app.mkdir();project=root/'Проект с пробелами';project.mkdir()
    (app/'gpt-agent.config.json').write_text(json.dumps({'workspaceRoot':'previous','allowGitCommit':True,'allowGitNetwork':True,'commandAllowlist':{'node':'node'}}))
    (app/'launcher-settings.json').write_text(json.dumps({'workspaceRoot':'previous','profile':'chatgpt-business','tunnelId':'preserved-setting'}))
    result=module.set_workspace(app,str(project))
    assert result['workspaceRoot']==str(project.resolve()) and result['gitNetwork']
    assert module.load(app/'launcher-settings.json')['tunnelId']=='preserved-setting'
    assert module.load(app/'gpt-agent.config.json')['commandAllowlist']=={'node':'node'}
    before=(app/'gpt-agent.config.json').read_bytes()
    for invalid in [root/'missing',app/'gpt-agent.config.json']:
        try:module.set_workspace(app,str(invalid));raise AssertionError('Invalid folder accepted')
        except (FileNotFoundError,ValueError):pass
    assert before==(app/'gpt-agent.config.json').read_bytes()
    class Cancelled:
        returncode=0;stdout=''
    module.subprocess.run=lambda *args,**kwargs:Cancelled()
    assert module.choose_workspace(app,REPO)=={'cancelled':True}
    assert before==(app/'gpt-agent.config.json').read_bytes()
print('PASS: project selection, Unicode paths, config preservation, invalid folder and cancellation')
