[CmdletBinding()]
param([string]$RepositoryRoot)
$ErrorActionPreference = 'Stop'
if (-not $RepositoryRoot) { $RepositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')) }
$RepoRoot = $RepositoryRoot
Import-Module Microsoft.PowerShell.Utility -Scope Local
$NodeExe = (Get-Command node.exe).Source
$Transport = 'openai-tunnel' # Exercise legacy verification independently of the new browser default.

# Parse every shipped script under Windows PowerShell 5.1, not only pwsh.
$paths = @(Get-ChildItem -LiteralPath (Join-Path $RepoRoot 'scripts') -Filter '*.ps1' -File)
$paths += @(Get-ChildItem -LiteralPath (Join-Path $RepoRoot 'tests') -Filter '*.ps1' -File)
foreach ($file in $paths) {
  $tokens = $null; $parseErrors = $null
  [void][Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count) { throw "$($file.Name): $($parseErrors | Out-String)" }
}
Write-Host 'PASS: all PowerShell scripts parse.'

$tokens = $null; $parseErrors = $null
$launcher = Join-Path $RepoRoot 'scripts\gpt-agent-launcher.ps1'
$ast = [Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$tokens, [ref]$parseErrors)
# Load the actual helper definitions without executing the interactive launcher.
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
  Invoke-Expression $definition.Extent.Text
}
$fingerprint = Get-FileSetFingerprint @((Join-Path $RepoRoot 'package.json'))
if ($fingerprint -notmatch 'runtime=' -or $fingerprint -notmatch 'repository=') { throw 'Fingerprint omits runtime or checkout identity.' }
$environment = Get-SanitizedTunnelEnvironment
if (@($environment | Where-Object { $_ -match '^(repository|runtime|OPENAI_API_KEY|CONTROL_PLANE_API_KEY)=' }).Count) { throw 'Unexpected variable in child environment.' }
Ensure-ProcessSupervisor
$handle = $null
try {
  $handle = [GPTAgent.ProcessTreeLauncher]::Start($NodeExe, @('-e', 'setInterval(() => {}, 1000)'), $RepoRoot, $environment)
  if (-not $handle.IsRunning) { throw 'Supervised process did not start.' }
  $handle.Stop(3000)
  if ($handle.IsRunning) { throw 'Supervised process was not stopped.' }
} finally { if ($handle) { $handle.Dispose() } }
Write-Host 'PASS: actual Windows Job Object starts and stops the child.'

# Check the BAT error path using an isolated disposable fixture, no npm or Git.
$scratchRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$scratch = Join-Path $scratchRoot ('gpt-agent-launcher-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $scratch 'scripts') -Force | Out-Null
try {
  # Verify the real tunnel-client init receives nested quotes intact in PS 5.1.
  $TunnelClient = Join-Path $RepoRoot 'tools\tunnel-client.exe'
  if (Test-Path -LiteralPath $TunnelClient) {
    $profileDirectory = Join-Path $scratch 'profiles with spaces'
    $configWithSpaces = Join-Path $scratch 'config with spaces.json'
    $command = (Quote-PathForTunnelCommand $NodeExe) + ' ' + (Quote-PathForTunnelCommand (Join-Path $RepoRoot 'dist\cli.js')) + ' --profile chatgpt-business --config ' + (Quote-PathForTunnelCommand $configWithSpaces)
    Invoke-TunnelClient -Arguments @('init', '--sample', 'sample_mcp_stdio_local', '--profile', 'quote-smoke', '--profile-dir', $profileDirectory, '--tunnel-id', 'tunnel_00000000000000000000000000000000', '--mcp-command', $command, '--health-listen-addr', '127.0.0.1:0')
    $profileText = [IO.File]::ReadAllText((Join-Path $profileDirectory 'quote-smoke.yaml'))
    # YAML encodes the embedded command as a JSON-compatible string.
    $commandLine = @($profileText -split "`n" | Where-Object { $_ -match '^\s+command:' })[0]
    $storedCommand = ConvertFrom-Json ($commandLine -replace '^\s+command:\s*', '')
    if ($storedCommand -cne $command) { throw 'tunnel-client init lost command argument quotes.' }
    Write-Host 'PASS: real tunnel-client init preserves quoted executable and config paths.'
  }
  # First-run credential checks must tolerate native stderr in PowerShell 5.1.
  # Stub only the credential writer and hidden prompt; never touch real secrets.
  $SecretDirectory = $scratch
  $WriteSecretScript = Join-Path $scratch 'probe.mjs'
  $CliEntrypoint = Join-Path $scratch 'prompt.mjs'
  $promptMarker = Join-Path $scratch 'prompt-called.txt'
  $promptJsonPath = ConvertTo-Json -InputObject $promptMarker -Compress
  [IO.File]::WriteAllText($WriteSecretScript, 'process.stderr.write("No tunnel runtime key is stored in the operating-system credential store.\n"); process.exit(3);')
  [IO.File]::WriteAllText($CliEntrypoint, ('import fs from "node:fs"; if(process.argv.slice(2).join(" ")!=="secret set tunnel-runtime") process.exit(9); fs.writeFileSync(' + $promptJsonPath + ',"called");'))
  Ensure-RuntimeSecret
  if (-not (Test-Path -LiteralPath $promptMarker)) { throw 'First run did not reach the hidden credential prompt.' }
  if ($ErrorActionPreference -ne 'Stop') { throw 'Credential probe changed the caller error policy.' }
  [IO.File]::WriteAllText($WriteSecretScript, 'import fs from "node:fs"; fs.writeFileSync(process.argv[2],"test-placeholder");')
  [IO.File]::WriteAllText($CliEntrypoint, 'throw new Error("Existing credentials must not prompt again");')
  Ensure-RuntimeSecret
  if (@(Get-ChildItem -LiteralPath $scratch -Filter 'runtime-key-*.tmp').Count) { throw 'Credential probe left a temporary file.' }
  Write-Host 'PASS: missing credential reaches prompt; existing credential skips prompt and removes probe.'
  # Exercise the real health verifier against a local deterministic server.
  $HealthUrlFile = Join-Path $scratch 'health.url'
  $healthProgram = 'const http=require("node:http"),fs=require("node:fs");const s=http.createServer((q,r)=>{r.setHeader("Content-Type","application/json");r.end(JSON.stringify(q.url==="/health/mcp"?{state:"discovered",details:{tools_list:{complete:true,tool_names:["workspace_info"]}}}:{}))});s.listen(0,"127.0.0.1",()=>fs.writeFileSync(process.argv[1],"http://127.0.0.1:"+s.address().port));'
  $script:RuntimeHandle = [GPTAgent.ProcessTreeLauncher]::Start($NodeExe, @('-e', $healthProgram, $HealthUrlFile), $RepoRoot, $environment)
  try {
    for ($attempt = 0; $attempt -lt 50 -and -not (Test-Path -LiteralPath $HealthUrlFile); $attempt++) { Start-Sleep -Milliseconds 100 }
    $observedHealth = Verify-GptAgent 6>&1 | Out-String
    if ($observedHealth -notmatch 'MCP discovery: complete') { throw "Health verification failed: $observedHealth" }
    $originalInvoke = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-TunnelClient' }, $false))[0].Extent.Text
    try {
      function Invoke-TunnelClient { param($Arguments, [switch]$PassThru, [switch]$AllowFailure); return $script:pollFixture }
      $base = [IO.File]::ReadAllText($HealthUrlFile)
      $script:pollFixture = [pscustomobject]@{ ExitCode = 0; Stdout = '{}'; Stderr = '' }
      Wait-TunnelPolling -HealthBase $base -Attempts 1
      $script:pollFixture = [pscustomobject]@{ ExitCode = 1; Stdout = '401 Unauthorized'; Stderr = '' }
      $rejected = $false
      try { Wait-TunnelPolling -HealthBase $base -Attempts 1 } catch { if ($_.Exception.Message -match 'OpenAI rejected') { $rejected = $true } else { throw } }
      if (-not $rejected) { throw 'Polling gate accepted unauthorized access.' }
      $script:pollFixture = [pscustomobject]@{ ExitCode = 1; Stdout = '{"ready":true,"runtime":{"instance_id":"d401acb6fd71697425790ea4c9726662"}}'; Stderr = '' }
      $rejected = $false
      try { Wait-TunnelPolling -HealthBase $base -Attempts 1 } catch { if ($_.Exception.Message -match 'NOT connected') { $rejected = $true } else { throw } }
      if (-not $rejected) { throw 'Polling gate mistook local readiness for a connection.' }
    } finally { Invoke-Expression $originalInvoke }
    Write-Host 'PASS: polling gate rejects 401 and local-only readiness, accepts confirmed polling.'

  } finally { $script:RuntimeHandle.Stop(3000); $script:RuntimeHandle = $null }
  Write-Host 'PASS: readiness and MCP health discovery through the actual verifier.'
  Copy-Item -LiteralPath (Join-Path $RepoRoot 'GPT-Agent-Production-Setup.bat') -Destination $scratch
  Copy-Item -LiteralPath (Join-Path $RepoRoot 'scripts\production-setup.ps1') -Destination (Join-Path $scratch 'scripts')
  [IO.File]::WriteAllText((Join-Path $scratch 'scripts\gpt-agent-launcher.ps1'), 'param([switch]$BuildOnly,[switch]$NoPause); exit 7')
  Push-Location -LiteralPath $scratch
  try {
    $output = & cmd.exe /d /c GPT-Agent-Production-Setup.bat --no-pause 2>&1
    if ($LASTEXITCODE -ne 7) { throw "BAT swallowed the failing child exit code: $LASTEXITCODE" }
    if (($output -join "`n") -match 'SUCCESS:') { throw 'BAT reported false success.' }
  } finally { Pop-Location }
} finally {
  $resolvedScratch = [IO.Path]::GetFullPath($scratch)
  if (-not $resolvedScratch.StartsWith($scratchRoot, [StringComparison]::OrdinalIgnoreCase) -or
      [IO.Path]::GetFileName($resolvedScratch) -notlike 'gpt-agent-launcher-test-*') { throw 'Unsafe test cleanup path.' }
  Remove-Item -LiteralPath $resolvedScratch -Recurse -Force
}
Write-Host 'PASS: production BAT propagates failure without reporting success.'
