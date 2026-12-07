// Test double of OpenSSH `ssh -tt`: checks the arguments it receives and emulates a tiny remote POSIX shell.
// Host names choose the scenario: *.badkey → host key failure, *.auth → auth required, otherwise a shell.
// Every received line is logged to LUMEN_MOCK_SSH_LOG so tests can prove nothing was replayed.
import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2),log=process.env.LUMEN_MOCK_SSH_LOG;
const record=entry=>{if(log)appendFileSync(log,JSON.stringify(entry)+'\n');};
record({args});
const host=args[args.indexOf('--')+1];
if(!args.includes('StrictHostKeyChecking=yes')||!args.includes('BatchMode=yes')||args.indexOf('--')<0){process.stderr.write('mock: unsafe arguments\r\n');process.exit(254);}
if(/\.badkey$/.test(host)){process.stderr.write('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\r\nHost key verification failed.\r\n');process.exit(255);}
if(/\.auth$/.test(host)){process.stderr.write(`user@${host}: Permission denied (publickey).\r\n`);process.exit(255);}
const env={},out=text=>process.stdout.write(text.replace(/\n/g,'\r\n'));
let last=0,sleeping=null,buffer='';
const finishSleep=code=>{clearTimeout(sleeping.timer);const done=sleeping.done;sleeping=null;last=code;done();};
const queue=[];let busy=false;
async function runLine(line){
  record({line});
  if(line==='\u0003'){if(sleeping){out('^C\n');finishSleep(130);}return;}
  let m;
  if(/^stty |^PS1=|^export PS1/.test(line))return;
  if((m=line.match(/^printf '\\036LUMEN:([^:]+):([^:]+):%s:True\\036\\n' "\$\?"$/)))return out(`\u001eLUMEN:${m[1]}:${m[2]}:${last}:True\u001e\n`);
  if((m=line.match(/^printf '\\036LUMEN:([^:]+):ready::True\\036\\n'$/)))return out(`\u001eLUMEN:${m[1]}:ready::True\u001e\n`);
  if((m=line.match(/^export (\w+)=(.*)$/))){env[m[1]]=m[2];last=0;return;}
  if((m=line.match(/^echo (.*)$/))){out(m[1].replace(/\$(\w+)/g,(_,k)=>env[k]??'')+'\n');last=0;return;}
  if((m=line.match(/^sleep (\d+)$/)))return new Promise(done=>{sleeping={done,timer:setTimeout(()=>finishSleep(0),Number(m[1])*1000)};});
  if(line==='drop'){out('connection lost\n');process.exit(255);}
  if(line==='false'){last=1;return;}
  out(`sh: ${line}: not found\n`);last=127;
}
async function drain(){if(busy)return;busy=true;while(queue.length){await runLine(queue.shift());}busy=false;}
process.stdin.on('data',chunk=>{
  buffer+=chunk.toString('utf8');
  // Ctrl+C is delivered immediately, as a terminal would.
  if(buffer.includes('\u0003')){buffer=buffer.replace(/\u0003/g,'');void runLine('\u0003');}
  let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i).replace(/\r$/,'');buffer=buffer.slice(i+1);queue.push(line);}
  void drain();
});
process.stdin.on('end',()=>process.exit(0));
