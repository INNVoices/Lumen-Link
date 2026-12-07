import { rmSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = process.argv[2];
if (!app || !path.isAbsolute(app)) throw new Error('Absolute GPT-Agent state directory required');
const stateDir = path.join(app, 'browser');
const extension = path.join(stateDir, 'extension');
mkdirSync(stateDir, {recursive:true});
const stateFile = path.join(stateDir, 'pairing.json');
let state;
if (existsSync(stateFile)) state = JSON.parse(readFileSync(stateFile, 'utf8'));
else {
  const {publicKey} = generateKeyPairSync('rsa', {modulusLength:2048});
  state = {key:publicKey.export({type:'spki',format:'der'}).toString('base64'), token:randomBytes(32).toString('hex')};
  writeFileSync(stateFile,JSON.stringify(state),{mode:0o600});
}
if (!/^[a-f0-9]{64}$/.test(state.token)) throw new Error('Invalid stored pairing token');
const id = createHash('sha256').update(Buffer.from(state.key,'base64')).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>'abcdefghijklmnop'[parseInt(c,16)]);
const origin = 'chrome-extension://'+id;
const vendor = path.join(repo,'vendor/web-mcp-bridge');
// Keep the extension directory and identity stable across BAT restarts.
// Replace only our generated extension, never user project files.
for (const obsolete of ['editor','welcome','popup','background','shared','content_scripts']) rmSync(path.join(extension,obsolete),{recursive:true,force:true});
const excluded = new Set(['server','editor','welcome']);
cpSync(vendor,extension,{recursive:true,filter:p=>{
  const rel=path.relative(vendor,p).split(path.sep).join('/');
  if (rel.split('/').some(part=>excluded.has(part))) return false;
  if (rel.startsWith('popup/')) return ['popup/popup.html','popup/gpt-agent.js'].includes(rel);
  if (rel.startsWith('content_scripts/adapters/')) return ['content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js'].includes(rel);
  return rel!=='background/notices.js';
}});
const manifest = JSON.parse(readFileSync(path.join(vendor,'manifest.json'),'utf8'));
manifest.key=state.key;
writeFileSync(path.join(extension,'manifest.json'),JSON.stringify(manifest,null,2));
writeFileSync(path.join(extension,'shared/agent-connection.js'),`export const BRIDGE_TOKEN = ${JSON.stringify(state.token)};\n`);
const authFile = path.join(stateDir,'bridge-auth.json');
writeFileSync(authFile,JSON.stringify({origin,token:state.token}),{mode:0o600});
const configFile=path.join(stateDir,'servers.json');
writeFileSync(configFile,JSON.stringify({control_port:8099,servers:[{name:'gpt-agent',host:'127.0.0.1',port:8081,cwd:repo,command:[process.execPath,path.join(repo,'dist/cli.js'),'--config',path.join(app,'gpt-agent.config.json')]}]},null,2));
console.log(JSON.stringify({origin,extension,authFile,configFile}));
