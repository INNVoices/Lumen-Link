param(
  [Parameter(Mandatory = $true)]
  [string]$TunnelId,

  [ValidateSet("chatgpt-business", "chatgpt-pro", "l2ue5-ida-readonly")]
  [string]$AgentProfile = "chatgpt-business",

  [string]$ConfigPath = "gpt-agent.config.json"
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tunnelClient = Join-Path $repoRoot "tools\tunnel-client.exe"
$entrypoint = Join-Path $repoRoot "dist\cli.js"
$secretWriter = Join-Path $PSScriptRoot "write-runtime-key.mjs"
$configCandidate = if ([System.IO.Path]::IsPathRooted($ConfigPath)) { $ConfigPath } else { Join-Path $repoRoot $ConfigPath }
$configFullPath = (Resolve-Path $configCandidate).Path
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) { $nodeCommand = Get-Command node -ErrorAction SilentlyContinue }
if (-not $nodeCommand) { throw "Node.js 22.12+ is required. Use GPT-Agent.bat for automatic runtime setup." }
$node = $nodeCommand.Source
$tunnelProfile = "gpt-agent-" + $AgentProfile
$profileDirectory = Join-Path $env:LOCALAPPDATA "INNVoices\GPT-Agent\tunnel-profiles"
$secretDirectory = Join-Path $env:LOCALAPPDATA "INNVoices\GPT-Agent\secrets"
New-Item -ItemType Directory -Force -Path $profileDirectory, $secretDirectory | Out-Null

if ($TunnelId -notmatch "^tunnel_[A-Za-z0-9]+$") { throw "TunnelId does not look like a valid OpenAI tunnel ID." }
if (-not (Test-Path -LiteralPath $tunnelClient -PathType Leaf)) { throw "Official tunnel-client.exe is missing. Start GPT-Agent.bat once to install it." }
if (-not (Test-Path -LiteralPath $entrypoint -PathType Leaf)) { throw "GPT-Agent build output is missing. Start GPT-Agent.bat once to prepare it." }
if (-not (Test-Path -LiteralPath $secretWriter -PathType Leaf)) { throw "The Credential Manager helper is missing." }

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$directoryAcl = New-Object System.Security.AccessControl.DirectorySecurity
$directoryAcl.SetAccessRuleProtection($true, $false)
$directoryRule = [System.Security.AccessControl.FileSystemAccessRule]::new(
  $identity.User,
  [System.Security.AccessControl.FileSystemRights]::FullControl,
  [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit,
  [System.Security.AccessControl.PropagationFlags]::None,
  [System.Security.AccessControl.AccessControlType]::Allow
)
$directoryAcl.AddAccessRule($directoryRule)
Set-Acl -LiteralPath $secretDirectory -AclObject $directoryAcl

$probe = Join-Path $secretDirectory ("runtime-key-" + [guid]::NewGuid().ToString("N") + ".tmp")
& $node $secretWriter $probe
if ($LASTEXITCODE -ne 0) {
  if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe -Force }
  Write-Host "Enter the OpenAI Platform Runtime Key. Input is hidden."
  & $node $entrypoint secret set tunnel-runtime
  if ($LASTEXITCODE -ne 0) { throw "Could not store the Runtime Key in Windows Credential Manager." }
} else {
  Remove-Item -LiteralPath $probe -Force
}

$secretFile = Join-Path $secretDirectory ("runtime-key-" + [guid]::NewGuid().ToString("N") + ".tmp")
$secretReference = "file:" + $secretFile.Replace("\", "/")
$nodeArg = '"' + $node.Replace("\", "/") + '"'
$entryArg = '"' + $entrypoint.Replace("\", "/") + '"'
$configArg = '"' + $configFullPath.Replace("\", "/") + '"'
$mcpCommand = "$nodeArg $entryArg --profile $AgentProfile --config $configArg"
$healthUrlFile = Join-Path $env:LOCALAPPDATA "INNVoices\GPT-Agent\ida-health.url"

try {
  & $node $secretWriter $secretFile
  if ($LASTEXITCODE -ne 0) { throw "Could not read the Runtime Key from Windows Credential Manager." }
  $fileAcl = New-Object System.Security.AccessControl.FileSecurity
  $fileAcl.SetAccessRuleProtection($true, $false)
  $fileRule = [System.Security.AccessControl.FileSystemAccessRule]::new(
    $identity.User,
    [System.Security.AccessControl.FileSystemRights]::FullControl,
    [System.Security.AccessControl.AccessControlType]::Allow
  )
  $fileAcl.AddAccessRule($fileRule)
  Set-Acl -LiteralPath $secretFile -AclObject $fileAcl

  $initArgs = @(
    "init", "--force", "--sample", "sample_mcp_stdio_local",
    "--profile", $tunnelProfile, "--profile-dir", $profileDirectory,
    "--tunnel-id", $TunnelId, "--mcp-command", $mcpCommand,
    "--control-plane-api-key-ref", $secretReference,
    "--health-listen-addr", "127.0.0.1:0"
  )
  & $tunnelClient @initArgs
  if ($LASTEXITCODE -ne 0) { throw "tunnel-client init failed with exit code $LASTEXITCODE." }

  $profilePath = Join-Path $profileDirectory "$tunnelProfile.yaml"
  $profileText = [System.IO.File]::ReadAllText($profilePath)
  $quotedUrl = ConvertTo-Json -InputObject ($healthUrlFile.Replace("\", "/")) -Compress
  if ($profileText -notmatch "(?m)^\s+url_file\s*:") {
    $profileText = $profileText.Replace("health:", "health:" + [Environment]::NewLine + "  url_file: " + $quotedUrl)
  }
  [System.IO.File]::WriteAllText($profilePath, $profileText, [System.Text.UTF8Encoding]::new($false))

  & $tunnelClient doctor --profile $tunnelProfile --profile-dir $profileDirectory --explain
  if ($LASTEXITCODE -ne 0) { throw "tunnel-client doctor failed with exit code $LASTEXITCODE." }

  foreach ($name in @("CONTROL_PLANE_API_KEY", "OPENAI_API_KEY", "OPENAI_ADMIN_KEY")) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }

  Write-Host ""
  Write-Host "Starting the legacy read-only/IDA tunnel profile '$tunnelProfile'."
  Write-Host "The Runtime Key is loaded from the protected temporary file, not from an environment variable."
  Write-Host "Keep this window open. Stop with Ctrl+C."
  & $tunnelClient run --profile-dir $profileDirectory --profile $tunnelProfile
  if ($LASTEXITCODE -ne 0) { throw "tunnel-client run exited with code $LASTEXITCODE." }
}
finally {
  if (Test-Path -LiteralPath $secretFile) { Remove-Item -LiteralPath $secretFile -Force -ErrorAction SilentlyContinue }
  Remove-Item Env:CONTROL_PLANE_API_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:OPENAI_ADMIN_KEY -ErrorAction SilentlyContinue
}
