// Synthetic project on E: — never a real repository. Recreated from scratch on every run.
import {mkdirSync, writeFileSync, rmSync, existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

export function createFixtures(root) {
  if (existsSync(root)) rmSync(root, {recursive: true, force: true});
  const proj = path.join(root, 'proj'), cook = path.join(root, 'horde-cook', 'ClassicAden-cook-0001');
  mkdirSync(path.join(proj, 'src'), {recursive: true}); mkdirSync(path.join(proj, 'Build'), {recursive: true}); mkdirSync(path.join(proj, 'tools'), {recursive: true});
  mkdirSync(path.join(proj, 'src', 'nested'));
  writeFileSync(path.join(proj, 'src', 'nested', 'patch-target.txt'), 'before\n');
  for (let n = 1; n <= 14; n++) writeFileSync(path.join(proj, 'src', `file${n}.txt`), `file ${n}\n` + (n === 7 ? 'needle line\n' : '') + 'x\n'.repeat(n * 10));
  // Long command: progress lines, a large middle, the error at the very end, exit code 3.
  writeFileSync(path.join(proj, 'tools', 'long.py'), [
    'import sys, time', 'seconds = int(sys.argv[1]); code = int(sys.argv[2]) if len(sys.argv) > 2 else 3',
    'print("START long job", flush=True)', 'end = time.time() + seconds',
    'while time.time() < end:', '    print("progress", round(end - time.time()), flush=True); time.sleep(min(10, max(0.1, end - time.time())))',
    'for i in range(60000): print(f"middle line {i:06d} " + "y" * 40)',
    'print("FATAL: synthetic error at the end of the build log", flush=True)', 'sys.exit(code)', ''].join('\n'));
  // Incremental build stand-in: same entry point shape as Build\BuildWorld.ps1 (parameters, log, exit code).
  writeFileSync(path.join(proj, 'Build', 'BuildWorld.ps1'), [
    'param([int]$Seconds=60,[switch]$Fail)', '$ErrorActionPreference="Stop"',
    'Write-Output "BuildWorld (synthetic): UBT incremental, -NoUBA"', '$end=(Get-Date).AddSeconds($Seconds)',
    'while((Get-Date) -lt $end){ Write-Output ("[{0:HH:mm:ss}] Compiling module... remaining {1}s" -f (Get-Date),[int]($end-(Get-Date)).TotalSeconds); Start-Sleep -Seconds 5 }',
    'New-Item -ItemType Directory -Force -Path Binaries\\Win64 | Out-Null', 'Set-Content -Path Binaries\\Win64\\L2.exe -Value "synthetic binary"',
    'if($Fail){ Write-Output "error C2065: synthetic undeclared identifier"; exit 6 }', 'Write-Output "Total execution time: $Seconds s"; exit 0', ''].join('\r\n'));
  writeFileSync(path.join(proj, 'tools', 'copy_cook.py'), [
    'import shutil, sys, os, hashlib', 'src, dst = sys.argv[1], sys.argv[2]',
    'shutil.copytree(src, dst, dirs_exist_ok=True)', 'total = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(dst) for f in fs)',
    'print("copied", len([1 for _, _, fs in os.walk(dst) for f in fs]), "files", total, "bytes", flush=True)', ''].join('\n'));
  writeFileSync(path.join(proj, '.gitignore'), 'Binaries/\n.local/\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: proj}); execFileSync('git', ['config', 'core.autocrlf', 'false'], {cwd: proj});
  execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'add', '-A'], {cwd: proj});
  execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture'], {cwd: proj});
  execFileSync('git', ['config', 'user.name', 'fixture'], {cwd: proj}); execFileSync('git', ['config', 'user.email', 'fixture@example.invalid'], {cwd: proj});
  // "Cook from Horde" stand-in: ~96 MiB in 48 files to copy into the stand's systemUE folder.
  mkdirSync(path.join(cook, 'Content', 'Paks'), {recursive: true});
  const block = Buffer.alloc(2 * 1024 * 1024, 7);
  for (let n = 0; n < 48; n++) writeFileSync(path.join(cook, 'Content', 'Paks', `pak${n}.ucas`), block);
  writeFileSync(path.join(cook, 'manifest.json'), JSON.stringify({profile: 'ClassicAden', files: 48}));
  return {proj, cook};
}
