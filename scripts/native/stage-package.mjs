import {cpSync,mkdirSync,readFileSync,writeFileSync,existsSync,readdirSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
const [repo,stage,nodeDir,gitDir,compiledDir]=process.argv.slice(2);
if(!compiledDir)throw Error('repo stage nodeDir gitDir compiledDir required');
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim();
if(!/^[a-f0-9]{40}$/i.test(sourceCommit))throw Error('Could not resolve a full source commit SHA');
const app=path.join(stage,'app'),extension=path.join(stage,'extension');mkdirSync(app,{recursive:true});
cpSync(path.join(repo,'dist'),path.join(app,'dist'),{recursive:true});
writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'gpt-agent-runtime',version:'1.13.0',type:'module',private:true}));
const lock=JSON.parse(readFileSync(path.join(repo,'package-lock.json'),'utf8'));
for(const [relative,info]of Object.entries(lock.packages)){
 if(!relative||info.dev||!relative.startsWith('node_modules/')||!existsSync(path.join(repo,relative)))continue;
 cpSync(path.join(repo,relative),path.join(app,relative),{recursive:true,filter:file=>{const rel=path.relative(path.join(repo,relative),file);return !rel.split(path.sep).some(part=>['node_modules','test','tests','__tests__','.github'].includes(part))&&!/\.(?:map|ts)$/.test(file);}});
}
mkdirSync(path.join(app,'runtime'),{recursive:true});
cpSync(path.join(nodeDir,'node.exe'),path.join(app,'runtime/node.exe'));
cpSync(path.join(nodeDir,'LICENSE'),path.join(app,'runtime/LICENSE'));
cpSync(gitDir,path.join(app,'git'),{recursive:true});
mkdirSync(path.join(app,'native'),{recursive:true});for(const file of ['native-agent.mjs','native-sessions.mjs'])cpSync(path.join(repo,'scripts/native',file),path.join(app,'native',file));
for(const file of ['GPT-Agent.NativeHost.exe','GPT-Agent.Uninstall.exe'])cpSync(path.join(compiledDir,file),path.join(app,file));
const vendor=path.join(repo,'vendor/web-mcp-bridge');
cpSync(vendor,extension,{recursive:true,filter:file=>{const rel=path.relative(vendor,file).split(path.sep).join('/');if(rel.split('/').some(p=>['server','editor','welcome'].includes(p)))return false;if(rel.startsWith('popup/'))return ['popup/popup.html','popup/gpt-agent.js'].includes(rel);if(rel.startsWith('background/'))return ['background/delivery-outbox.js','background/job-wait.js','background/operation-store.js','background/conversation-store.js','background/lease-watch.js'].includes(rel);if(rel.startsWith('content_scripts/adapters/'))return ['content_scripts/adapters/base_adapter.js','content_scripts/adapters/chatgpt.js'].includes(rel);return !['shared/agent-connection.js'].includes(rel);}});
for(const [from,to]of [['native-background.js','background.js'],['native-client.js','native-client.js']])cpSync(path.join(repo,'scripts/native',from),path.join(extension,'background',to));
cpSync(path.join(repo,'scripts/native/project-instructions.js'),path.join(extension,'background/project-instructions.js'));
const oldManifest=JSON.parse(readFileSync(path.join(vendor,'manifest.json'),'utf8'));
// Public key only: keeps the existing unpacked extension identity; no user secrets copied.
const identity=JSON.parse(readFileSync(path.join(repo,'scripts/native/extension-identity.json'),'utf8'));
oldManifest.key=identity.key;oldManifest.version='1.13.0';oldManifest.permissions=['storage','nativeMessaging','alarms'];oldManifest.host_permissions=['https://chatgpt.com/*'];
writeFileSync(path.join(extension,'manifest.json'),JSON.stringify(oldManifest,null,2));
writeFileSync(path.join(app,'host-identity.json'),JSON.stringify({origin:identity.origin}));
const constants=await import(pathToFileURL(path.join(vendor,'shared/constants.js')).href);
writeFileSync(path.join(extension,'shared/constants.js'),`export const STORAGE_KEYS=${JSON.stringify(constants.STORAGE_KEYS)};\nexport const PERMISSIONS=${JSON.stringify(constants.PERMISSIONS)};\nexport const DEFAULT_SETTINGS=${JSON.stringify({...constants.DEFAULT_SETTINGS,language:'ru',autoDiscover:false})};\n`);
for(const file of ['LICENSE','THIRD_PARTY_NOTICES.md'])if(existsSync(path.join(repo,file)))cpSync(path.join(repo,file),path.join(app,file));
// Commit marker is written with the complete staged extension, never while copying files.
const revisionHash=createHash('sha256');
function revisionWalk(dir){for(const name of readdirSync(dir).sort()){const file=path.join(dir,name);if(statSync(file).isDirectory())revisionWalk(file);else {revisionHash.update(path.relative(extension,file));revisionHash.update(readFileSync(file));}}}
revisionWalk(extension);const revision=revisionHash.digest('hex');
writeFileSync(path.join(extension,'build-info.json'),JSON.stringify({revision,sourceCommit,version:'1.13.0'}));
writeFileSync(path.join(extension,'background/build-info.js'),`export const revision=${JSON.stringify(revision)};\\nexport const sourceCommit=${JSON.stringify(sourceCommit)};\\nexport const version='1.13.0';\\n`);
const hashes={};function walk(folder){for(const name of readdirSync(folder)){const file=path.join(folder,name);if(statSync(file).isDirectory())walk(file);else hashes[path.relative(stage,file).split(path.sep).join('/')]=createHash('sha256').update(readFileSync(file)).digest('hex');}}walk(stage);writeFileSync(path.join(stage,'checksums.json'),JSON.stringify(hashes));
console.log(JSON.stringify({files:Object.keys(hashes).length,extension:identity.origin}));
