[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$helperPath = Join-Path $PSScriptRoot '..\scripts\bootstrap-lockfile-helpers.ps1'
if (-not (Test-Path -LiteralPath $helperPath -PathType Leaf)) {
  throw 'Bootstrap helper source is missing.'
}

. $helperPath
Test-GptAgentBootstrapHelpers | Out-Null
Write-Host 'PASS: empty JSON property name and safe lockfile backup/restore regression tests.'
