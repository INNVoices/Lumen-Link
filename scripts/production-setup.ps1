[CmdletBinding()]
param([string]$RepositoryRoot, [switch]$NoPause)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($RepositoryRoot)) {
  $RepositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
}
$launcher = Join-Path $RepositoryRoot 'scripts\gpt-agent-launcher.ps1'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) { throw "Missing launcher: $launcher" }
# A local build never fetches, switches branches, commits or pushes.
$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
& $powershellExe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $launcher -BuildOnly -NoPause
exit $LASTEXITCODE
