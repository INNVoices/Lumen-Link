[CmdletBinding()]
param([switch]$BuildOnly, [switch]$NoPause, [switch]$Menu, [switch]$Configure, [ValidateSet("browser", "openai-tunnel")][string]$Transport = "browser")

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Import-Module Microsoft.PowerShell.Utility -Scope Local -ErrorAction Stop

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$AppRoot = Join-Path $env:LOCALAPPDATA "INNVoices\GPT-Agent"
$SecretDirectory = Join-Path $AppRoot "secrets"
$ProfileDirectory = Join-Path $AppRoot "tunnel-profiles"
$SettingsPath = Join-Path $AppRoot "launcher-settings.json"
$AgentConfigPath = Join-Path $AppRoot "gpt-agent.config.json"
$HealthUrlFile = Join-Path $AppRoot "tunnel-health.url"
$TunnelClient = Join-Path $RepoRoot "tools\tunnel-client.exe"
$InstallTunnelScript = Join-Path $RepoRoot "scripts\install-tunnel-client.ps1"
$WriteSecretScript = Join-Path $RepoRoot "scripts\write-runtime-key.mjs"
$CliEntrypoint = Join-Path $RepoRoot "dist\cli.js"
$NodeExe = $null
$NpmCommand = $null
$RuntimeHandle = $null
$Settings = $null

function Write-Info([string]$Message) { Write-Host $Message -ForegroundColor Cyan }
function Write-Success([string]$Message) { Write-Host $Message -ForegroundColor Green }
function Write-WarningLine([string]$Message) { Write-Host $Message -ForegroundColor Yellow }
function Stop-OnNativeError([string]$Action) {
  if ($LASTEXITCODE -ne 0) { throw "$Action failed with exit code $LASTEXITCODE." }
}

function Get-FileSetFingerprint([string[]]$Paths) {
  $entries = @("repository=$RepoRoot", "runtime=$(& $NodeExe -p 'process.versions.node + "-" + process.arch')")
  foreach ($path in ($Paths | Sort-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "Required project input is missing: $path"
    }
    $relative = $path.Substring($RepoRoot.Length)
    while ($relative.StartsWith("\") -or $relative.StartsWith("/")) {
      $relative = $relative.Substring(1)
    }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
    $entries += "$relative=$hash"
  }
  return [string]::Join("`n", [string[]]$entries)
}

function Ensure-AppDirectories {
  foreach ($directory in @($AppRoot, $SecretDirectory, $ProfileDirectory)) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
  }
  Protect-Directory $SecretDirectory
}

function Protect-Directory([string]$Path) {
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
    $identity.User,
    [System.Security.AccessControl.FileSystemRights]::FullControl,
    [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit,
    [System.Security.AccessControl.PropagationFlags]::None,
    [System.Security.AccessControl.AccessControlType]::Allow
  )
  $acl.AddAccessRule($rule)
  Set-Acl -LiteralPath $Path -AclObject $acl
}

function Protect-File([string]$Path) {
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $acl = New-Object System.Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
    $identity.User,
    [System.Security.AccessControl.FileSystemRights]::FullControl,
    [System.Security.AccessControl.AccessControlType]::Allow
  )
  $acl.AddAccessRule($rule)
  Set-Acl -LiteralPath $Path -AclObject $acl
}

function Get-NodeRuntime {
  $minimum = [version]"22.12.0"
  $installed = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($installed) {
    try {
      $candidate = (& $installed.Source -p "process.versions.node" 2>$null | Select-Object -First 1)
      if ($candidate -and ([version]$candidate -ge $minimum)) {
        $script:NodeExe = $installed.Source
        $script:NpmCommand = Join-Path (Split-Path $script:NodeExe -Parent) "npm.cmd"
        if (-not (Test-Path -LiteralPath $script:NpmCommand)) {
          $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
          if ($npm) { $script:NpmCommand = $npm.Source }
        }
        if (Test-Path -LiteralPath $script:NpmCommand) {
          Write-Success "Using installed Node.js $candidate."
          return
        }
      }
    } catch { }
  }

  $portableRuntimeRoot = Join-Path $AppRoot "runtime"
  if (Test-Path -LiteralPath $portableRuntimeRoot) {
    $portableNode = Get-ChildItem -LiteralPath $portableRuntimeRoot -Filter "node.exe" -File -Recurse -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if ($portableNode) {
      try {
        $portableVersion = (& $portableNode.FullName -p "process.versions.node" 2>$null | Select-Object -First 1)
        $portableNpm = Join-Path $portableNode.DirectoryName "npm.cmd"
        if ($portableVersion -and ([version]$portableVersion -ge $minimum) -and (Test-Path -LiteralPath $portableNpm)) {
          $script:NodeExe = $portableNode.FullName
          $script:NpmCommand = $portableNpm
          $env:PATH = "$($portableNode.DirectoryName);$env:PATH"
          Write-Success "Reusing verified portable Node.js $portableVersion."
          return
        }
      } catch { }
    }
  }

  Write-Info "Node.js 22.12+ was not found. Preparing an official portable Node.js LTS runtime..."
  $architecture = if ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() -eq "Arm64") { "arm64" } else { "x64" }
  $index = Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json" -Headers @{ "User-Agent" = "INNVoices-GPT-Agent" }
  $release = $index | Where-Object {
    $_.lts -and $_.files -contains "win-$architecture-zip" -and ([version]($_.version -replace "^v", "") -ge $minimum)
  } | Select-Object -First 1
  if (-not $release) { throw "No supported Node.js LTS release for Windows $architecture was found at nodejs.org." }

  $version = $release.version
  $archiveName = "node-$version-win-$architecture.zip"
  $baseUrl = "https://nodejs.org/dist/$version"
  $downloadDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("gpt-agent-node-" + [guid]::NewGuid().ToString("N"))
  $installDirectory = Join-Path $AppRoot "runtime"
  New-Item -ItemType Directory -Path $downloadDirectory -Force | Out-Null
  New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
  try {
    $archivePath = Join-Path $downloadDirectory $archiveName
    $checksumsPath = Join-Path $downloadDirectory "SHASUMS256.txt"
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$archiveName" -OutFile $archivePath -Headers @{ "User-Agent" = "INNVoices-GPT-Agent" }
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHASUMS256.txt" -OutFile $checksumsPath -Headers @{ "User-Agent" = "INNVoices-GPT-Agent" }

    $checksumLine = Get-Content -LiteralPath $checksumsPath | Where-Object {
      $_ -match ("^([a-fA-F0-9]{64})\s+\*?" + [regex]::Escape($archiveName) + "$")
    } | Select-Object -First 1
    if (-not $checksumLine -or $checksumLine -notmatch "^([a-fA-F0-9]{64})") {
      throw "The official Node.js SHA-256 manifest does not contain $archiveName. Refusing to install."
    }
    $expected = $Matches[1].ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Node.js SHA-256 mismatch. The runtime was not installed." }

    $targetDirectory = Join-Path $installDirectory "$version-win-$architecture"
    if (Test-Path -LiteralPath $targetDirectory) { Remove-Item -LiteralPath $targetDirectory -Recurse -Force }
    Expand-Archive -LiteralPath $archivePath -DestinationPath $targetDirectory -Force
    $node = Get-ChildItem -LiteralPath $targetDirectory -Filter "node.exe" -File -Recurse | Select-Object -First 1
    if (-not $node) { throw "The verified Node.js archive did not contain node.exe." }
    $script:NodeExe = $node.FullName
    $script:NpmCommand = Join-Path $node.DirectoryName "npm.cmd"
    if (-not (Test-Path -LiteralPath $script:NpmCommand)) { throw "The official Node.js archive is missing npm.cmd." }
    $env:PATH = "$($node.DirectoryName);$env:PATH"
    Write-Success "Installed and verified Node.js $version."
  } finally {
    Remove-Item -LiteralPath $downloadDirectory -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Ensure-Build {
  $nodeModules = Join-Path $RepoRoot "node_modules"
  $tsc = Join-Path $nodeModules ".bin\tsc.cmd"
  $npmInstallMarker = Join-Path $nodeModules ".package-lock.json"
  $packageJson = Join-Path $RepoRoot "package.json"
  $packageLock = Join-Path $RepoRoot "package-lock.json"
  $tsconfig = Join-Path $RepoRoot "tsconfig.json"

  if (-not (Test-Path -LiteralPath $packageLock -PathType Leaf)) {
    Write-Info "Creating the missing lockfile from the pinned package.json dependencies..."
    Push-Location -LiteralPath $RepoRoot
    try {
      & $NpmCommand install --package-lock-only --ignore-scripts --no-audit --no-fund
      Stop-OnNativeError "Lockfile generation"
    } finally { Pop-Location }
    if (-not (Test-Path -LiteralPath $packageLock -PathType Leaf)) { throw "npm did not create package-lock.json." }
  }

  New-Item -ItemType Directory -Path $AppRoot -Force | Out-Null
  $dependencyMarker = Join-Path $AppRoot "dependency-fingerprint.txt"
  $dependencyFingerprint = Get-FileSetFingerprint -Paths @($packageJson, $packageLock)
  $previousDependencyFingerprint = ""
  if (Test-Path -LiteralPath $dependencyMarker) {
    $previousDependencyFingerprint = [System.IO.File]::ReadAllText($dependencyMarker).Trim()
  }

  $installNeeded = -not (Test-Path -LiteralPath $tsc -PathType Leaf) -or
    -not (Test-Path -LiteralPath $npmInstallMarker -PathType Leaf) -or
    ($previousDependencyFingerprint -ne $dependencyFingerprint)

  $sourceFiles = @(
    Get-ChildItem -LiteralPath (Join-Path $RepoRoot "src") -Filter "*.ts" -File -Recurse |
      ForEach-Object { $_.FullName }
  )
  $testFiles = @(Get-ChildItem -LiteralPath (Join-Path $RepoRoot "tests") -Filter "*.ts" -File -Recurse | ForEach-Object { $_.FullName })
  $buildInputs = @($packageJson, $packageLock, $tsconfig) + $sourceFiles + $testFiles
  $buildFingerprint = Get-FileSetFingerprint -Paths $buildInputs
  $buildMarker = Join-Path $AppRoot "build-inputs-fingerprint.txt"
  $previousBuildFingerprint = ""
  if (Test-Path -LiteralPath $buildMarker) {
    $previousBuildFingerprint = [System.IO.File]::ReadAllText($buildMarker).Trim()
  }

  $distEntry = Join-Path $RepoRoot "dist\cli.js"
  $needsBuild = -not (Test-Path -LiteralPath $distEntry -PathType Leaf) -or
    ($previousBuildFingerprint -ne $buildFingerprint)

  Push-Location $RepoRoot
  try {
    if ($installNeeded) {
      Write-Info "Installing GPT-Agent dependencies from the committed lockfile..."
      & $NpmCommand ci --no-audit --no-fund
      Stop-OnNativeError "npm ci"
    }

    if ($installNeeded -or $needsBuild -or $BuildOnly) {
      Write-Info "Running typecheck, tests and production build..."
      & $NpmCommand run check
      Stop-OnNativeError "npm run check"
      # Mark dependencies verified only after all checks succeed, so failures retry.
      [System.IO.File]::WriteAllText($dependencyMarker, $dependencyFingerprint, [System.Text.UTF8Encoding]::new($false))
      [System.IO.File]::WriteAllText($buildMarker, $buildFingerprint, [System.Text.UTF8Encoding]::new($false))
    }
  } finally {
    Pop-Location
  }
  if (-not (Test-Path -LiteralPath $CliEntrypoint)) { throw "The GPT-Agent build did not produce dist/cli.js." }
}

function Select-Workspace {
  Add-Type -AssemblyName System.Windows.Forms
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = "Select the exact local project folder GPT-Agent may access."
  $dialog.ShowNewFolderButton = $false
  if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { throw "Workspace selection was cancelled." }
  return (Resolve-Path -LiteralPath $dialog.SelectedPath).Path
}

function Save-Settings {
  param([string]$WorkspaceRoot, [string]$Profile, [string]$TunnelId)
  $settings = [ordered]@{
    workspaceRoot = $WorkspaceRoot
    profile = $Profile
    tunnelId = $TunnelId
  }
  $json = ConvertTo-Json -InputObject $settings -Depth 4
  [System.IO.File]::WriteAllText($SettingsPath, $json, [System.Text.UTF8Encoding]::new($false))
  $script:Settings = [pscustomobject]$settings
}

function Initialize-Settings {
  Write-Host ""
  Write-Info "First-run setup"
  Write-Host "Select the project folder. GPT-Agent will never guess a workspace."
  $workspace = Select-Workspace
  Write-Host ""
  if ($Menu) {
    Write-Host "  1. Business (read/write and commands)"
    Write-Host "  2. Read-only"
  }
  $choice = if ($Menu) { Read-Host "Profile [1]" } else { "1" }
  $profile = if ($choice -eq "2") { "chatgpt-pro" } else { "chatgpt-business" }
  $tunnelId = if ($Transport -eq "openai-tunnel") { (Read-Host "OpenAI Secure MCP Tunnel ID (tunnel_...)").Trim() } else { "" }
  if ($Transport -eq "openai-tunnel" -and $tunnelId -notmatch "^tunnel_[A-Za-z0-9]+$") { throw "Tunnel ID format is invalid. Expected tunnel_<identifier>." }
  Save-Settings -WorkspaceRoot $workspace -Profile $profile -TunnelId $tunnelId
  Write-Success "First-run settings saved under $AppRoot. No secret is stored in this file."
}

function Load-Settings {
  if (-not (Test-Path -LiteralPath $SettingsPath)) { Initialize-Settings; return }
  try {
    $loaded = Get-Content -LiteralPath $SettingsPath -Raw | ConvertFrom-Json
    if (-not $loaded.workspaceRoot -or -not (Test-Path -LiteralPath $loaded.workspaceRoot -PathType Container)) { throw "The configured workspace folder no longer exists." }
    if ($loaded.profile -notin @("chatgpt-business", "chatgpt-pro")) { throw "The saved profile is invalid." }
    if ($Transport -eq "openai-tunnel" -and $loaded.tunnelId -notmatch "^tunnel_[A-Za-z0-9]+$") { throw "The saved Tunnel ID is invalid." }
    $script:Settings = $loaded
  } catch {
    Write-WarningLine "Saved setup needs attention: $($_.Exception.Message)"
    Initialize-Settings
  }
}

function Write-AgentConfig {
  $config = [ordered]@{
    profile = $Settings.profile
    workspaceRoot = (Resolve-Path -LiteralPath $Settings.workspaceRoot).Path
    commandAllowlist = [ordered]@{
      node = $NodeExe
      python = "python"
      npm = $NpmCommand
      pnpm = "pnpm"
      dotnet = "dotnet"
      cmake = "cmake"
      ninja = "ninja"
    }
    allowGitCommit = $true
    allowGitNetwork = $true
    allowUpstreamWrites = $false
    maxCommandMs = 600000
    maxOutputBytes = 262144
    maxConcurrentJobs = 1
    maxQueuedJobs = 8
    readMaxBytes = 524288
    searchMaxFiles = 1500
    maxSearchBytes = 67108864
    upstreams = @()
  }
  $json = ConvertTo-Json -InputObject $config -Depth 8
  [System.IO.File]::WriteAllText($AgentConfigPath, $json, [System.Text.UTF8Encoding]::new($false))
}

function Ensure-RuntimeSecret {
  $probe = Join-Path $SecretDirectory ("runtime-key-" + [guid]::NewGuid().ToString("N") + ".tmp")
  $previousErrorAction = $ErrorActionPreference
  $probeExit = $null
  try {
    # Windows PowerShell 5.1 turns redirected native stderr into ErrorRecords.
    # Missing credentials (exit 3) are expected on first run, not a fatal error.
    $ErrorActionPreference = 'Continue'
    & $NodeExe $WriteSecretScript $probe 2>$null
    $probeExit = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousErrorAction
    if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe -Force }
  }
  if ($probeExit -eq 0) { return }
  if ($probeExit -ne 3) { throw "Cannot check Windows Credential Manager (exit $probeExit)." }

  Write-Host ""
  Write-WarningLine "No GPT-Agent tunnel runtime key was found in Windows Credential Manager."
  Write-Host "Enter a Platform Runtime Key with Tunnels Read + Use. Input is hidden."
  & $NodeExe $CliEntrypoint "secret" "set" "tunnel-runtime"
  Stop-OnNativeError "Credential Manager key storage"
}

function New-RuntimeSecretFile {
  Get-ChildItem -LiteralPath $SecretDirectory -Filter "runtime-key-*.tmp" -File -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue
  $path = Join-Path $SecretDirectory ("runtime-key-" + [guid]::NewGuid().ToString("N") + ".tmp")
  & $NodeExe $WriteSecretScript $path
  Stop-OnNativeError "Reading the tunnel key from Windows Credential Manager"
  Protect-File $path
  return $path
}

function Install-TunnelClient {
  $checksumFile = $TunnelClient + ".sha256"
  if ((Test-Path -LiteralPath $TunnelClient) -and (Test-Path -LiteralPath $checksumFile)) {
    $expected = (Get-Content -LiteralPath $checksumFile -Raw).Trim()
    if ($expected -match "^[a-fA-F0-9]{64}$") {
      $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $TunnelClient).Hash
      if ($actual -ieq $expected) { return }
    }
    Write-WarningLine "The existing Tunnel Client binary does not match its verified install hash. Reinstalling."
  }
  if (Test-Path -LiteralPath $TunnelClient) { Remove-Item -LiteralPath $TunnelClient -Force }
  if (Test-Path -LiteralPath $checksumFile) { Remove-Item -LiteralPath $checksumFile -Force }
  if (-not (Test-Path -LiteralPath $InstallTunnelScript)) { throw "The official Tunnel Client installer is missing from scripts/." }
  Write-Info "Downloading the official OpenAI Secure MCP Tunnel Client and verifying its SHA-256..."
  & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File $InstallTunnelScript
  Stop-OnNativeError "Official OpenAI Tunnel Client installation"
  if (-not (Test-Path -LiteralPath $TunnelClient) -or -not (Test-Path -LiteralPath $checksumFile)) { throw "The verified Tunnel Client executable or its checksum receipt was not installed." }
  $expected = (Get-Content -LiteralPath $checksumFile -Raw).Trim()
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $TunnelClient).Hash
  if ($actual -ine $expected) { throw "Tunnel Client binary SHA-256 does not match its verified install receipt." }
}

function Quote-PathForTunnelCommand([string]$Path) {
  $normalized = $Path.Replace("\", "/")
  return '"' + $normalized + '"'
}

function Add-HealthUrlFileToProfile([string]$ProfileName) {
  $profilePath = Join-Path $ProfileDirectory "$ProfileName.yaml"
  if (-not (Test-Path -LiteralPath $profilePath)) { throw "Tunnel Client did not create the expected profile: $profilePath" }
  $profileText = [System.IO.File]::ReadAllText($profilePath)
  $healthUrl = $HealthUrlFile.Replace("\", "/")
  $quotedUrl = ConvertTo-Json -InputObject $healthUrl -Compress
  if ($profileText -notmatch "(?m)^\s+url_file\s*:") {
    $replacement = "health:" + [Environment]::NewLine + "  url_file: " + $quotedUrl
    $profileText = $profileText.Replace("health:", $replacement)
  }
  [System.IO.File]::WriteAllText($profilePath, $profileText, [System.Text.UTF8Encoding]::new($false))
}

function Get-SanitizedTunnelEnvironment {
  $names = @(
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA",
    "HOMEDRIVE", "HOMEPATH", "COMSPEC", "PATHEXT", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER",
    "NUMBER_OF_PROCESSORS", "OS", "USERNAME", "USERDOMAIN", "PUBLIC", "PROGRAMDATA", "SESSIONNAME", "LOGONSERVER"
  )
  $entries = @()
  foreach ($name in $names) {
    $value = [Environment]::GetEnvironmentVariable($name, "Process")
    if ($null -ne $value) { $entries += "$name=$value" }
  }
  return ,$entries
}

function Ensure-ProcessSupervisor {
  if ("GPTAgent.ProcessTreeLauncher" -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace GPTAgent {
  public sealed class ProcessTreeHandle : IDisposable {
    private IntPtr job;
    private IntPtr process;
    private readonly uint pid;
    private bool disposed;

    internal ProcessTreeHandle(IntPtr jobHandle, IntPtr processHandle, uint processId) {
      job = jobHandle; process = processHandle; pid = processId;
    }

    public int ProcessId { get { return (int)pid; } }
    public bool IsRunning {
      get {
        if (disposed || process == IntPtr.Zero) return false;
        return ProcessTreeLauncher.WaitForSingleObject(process, 0) == ProcessTreeLauncher.WAIT_TIMEOUT;
      }
    }

    public void Stop(int gracefulWaitMilliseconds) {
      if (disposed) return;
      if (IsRunning) {
        ProcessTreeLauncher.GenerateConsoleCtrlEvent(ProcessTreeLauncher.CTRL_BREAK_EVENT, pid);
        uint result = ProcessTreeLauncher.WaitForSingleObject(process, (uint)Math.Max(0, gracefulWaitMilliseconds));
        if (result == ProcessTreeLauncher.WAIT_TIMEOUT && job != IntPtr.Zero) {
          ProcessTreeLauncher.TerminateJobObject(job, 1);
          ProcessTreeLauncher.WaitForSingleObject(process, 5000);
        }
      }
      if (job != IntPtr.Zero) { ProcessTreeLauncher.CloseHandle(job); job = IntPtr.Zero; }
      if (process != IntPtr.Zero) { ProcessTreeLauncher.CloseHandle(process); process = IntPtr.Zero; }
      disposed = true;
    }

    public void Dispose() { Stop(3000); }
  }

  public static class ProcessTreeLauncher {
    internal const uint WAIT_TIMEOUT = 0x00000102;
    internal const uint CTRL_BREAK_EVENT = 1;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint DUPLICATE_SAME_ACCESS = 0x00000002;
    private const int STD_INPUT_HANDLE = -10, STD_OUTPUT_HANDLE = -11, STD_ERROR_HANDLE = -12;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFO {
      public int cb;
      public IntPtr lpReserved, lpDesktop, lpTitle;
      public uint dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
      public ushort wShowWindow, cbReserved2;
      public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
      public IntPtr hProcess, hThread;
      public uint dwProcessId, dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
      public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
      public uint LimitFlags;
      public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
      public uint ActiveProcessLimit;
      public UIntPtr Affinity;
      public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS {
      public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
      public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
      public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
      public IO_COUNTERS IoInfo;
      public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="CreateProcessW")]
    private static extern bool CreateProcessW(string applicationName, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory, ref STARTUPINFO startupInfo, out PROCESS_INFORMATION processInformation);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern IntPtr GetStdHandle(int standardHandle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr sourceHandle, IntPtr targetProcess, out IntPtr targetHandle, uint desiredAccess, bool inheritHandle, uint options);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)]
    internal static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)]
    internal static extern bool GenerateConsoleCtrlEvent(uint eventType, uint processGroupId);
    [DllImport("kernel32.dll", SetLastError=true)]
    internal static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError=true)]
    internal static extern bool CloseHandle(IntPtr handle);

    public static ProcessTreeHandle Start(string executable, string[] arguments, string workingDirectory, string[] environmentEntries) {
      IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
      if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject failed");

      JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      IntPtr limitsPointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
      try {
        Marshal.StructureToPtr(limits, limitsPointer, false);
        if (!SetInformationJobObject(job, 9, limitsPointer, (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
          throw new Win32Exception(Marshal.GetLastWin32Error(), "SetInformationJobObject failed");
      } catch {
        CloseHandle(job);
        throw;
      } finally {
        Marshal.FreeHGlobal(limitsPointer);
      }

      Array.Sort(environmentEntries, StringComparer.OrdinalIgnoreCase);
      string environmentBlock = String.Join("\0", environmentEntries) + "\0\0";
      IntPtr environment = Marshal.StringToHGlobalUni(environmentBlock);
      PROCESS_INFORMATION info = new PROCESS_INFORMATION();
      IntPtr standardInput = IntPtr.Zero, standardOutput = IntPtr.Zero, standardError = IntPtr.Zero;
      try {
        IntPtr currentProcess = GetCurrentProcess();
        if (!DuplicateHandle(currentProcess, GetStdHandle(STD_INPUT_HANDLE), currentProcess, out standardInput, 0, true, DUPLICATE_SAME_ACCESS))
          throw new Win32Exception(Marshal.GetLastWin32Error(), "DuplicateHandle(stdin) failed");
        if (!DuplicateHandle(currentProcess, GetStdHandle(STD_OUTPUT_HANDLE), currentProcess, out standardOutput, 0, true, DUPLICATE_SAME_ACCESS))
          throw new Win32Exception(Marshal.GetLastWin32Error(), "DuplicateHandle(stdout) failed");
        if (!DuplicateHandle(currentProcess, GetStdHandle(STD_ERROR_HANDLE), currentProcess, out standardError, 0, true, DUPLICATE_SAME_ACCESS))
          throw new Win32Exception(Marshal.GetLastWin32Error(), "DuplicateHandle(stderr) failed");

        STARTUPINFO startup = new STARTUPINFO();
        startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        startup.dwFlags = STARTF_USESTDHANDLES;
        startup.hStdInput = standardInput;
        startup.hStdOutput = standardOutput;
        startup.hStdError = standardError;
        string command = Quote(executable);
        foreach (string argument in arguments) command += " " + Quote(argument);
        StringBuilder commandLine = new StringBuilder(command);
        bool created = CreateProcessW(executable, commandLine, IntPtr.Zero, IntPtr.Zero, true,
          CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT,
          environment, workingDirectory, ref startup, out info);
        if (!created) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcess failed");

        if (!AssignProcessToJobObject(job, info.hProcess)) {
          int error = Marshal.GetLastWin32Error();
          TerminateProcess(info.hProcess, 1);
          WaitForSingleObject(info.hProcess, 5000);
          CloseHandle(info.hThread); info.hThread = IntPtr.Zero;
          CloseHandle(info.hProcess); info.hProcess = IntPtr.Zero;
          CloseHandle(job); job = IntPtr.Zero;
          throw new Win32Exception(error, "AssignProcessToJobObject failed");
        }
        uint resume = ResumeThread(info.hThread);
        CloseHandle(info.hThread); info.hThread = IntPtr.Zero;
        if (resume == 0xFFFFFFFF) {
          int error = Marshal.GetLastWin32Error();
          TerminateJobObject(job, 1);
          WaitForSingleObject(info.hProcess, 5000);
          CloseHandle(info.hProcess); info.hProcess = IntPtr.Zero;
          CloseHandle(job); job = IntPtr.Zero;
          throw new Win32Exception(error, "ResumeThread failed");
        }
        return new ProcessTreeHandle(job, info.hProcess, info.dwProcessId);
      } catch {
        if (info.hThread != IntPtr.Zero) CloseHandle(info.hThread);
        if (info.hProcess != IntPtr.Zero) CloseHandle(info.hProcess);
        if (job != IntPtr.Zero) CloseHandle(job);
        throw;
      } finally {
        if (standardInput != IntPtr.Zero) CloseHandle(standardInput);
        if (standardOutput != IntPtr.Zero) CloseHandle(standardOutput);
        if (standardError != IntPtr.Zero) CloseHandle(standardError);
        Marshal.FreeHGlobal(environment);
      }
    }

    public static string Quote(string value) {
      if (value.Length > 0 && value.IndexOfAny(new char[] {' ', '\t', '\n', '\v', '"'}) < 0) return value;
      StringBuilder result = new StringBuilder();
      result.Append('"');
      int slashes = 0;
      foreach (char c in value) {
        if (c == '\\') { slashes++; continue; }
        if (c == '"') {
          result.Append('\\', slashes * 2 + 1);
          result.Append('"');
          slashes = 0;
          continue;
        }
        if (slashes > 0) { result.Append('\\', slashes); slashes = 0; }
        result.Append(c);
      }
      if (slashes > 0) result.Append('\\', slashes * 2);
      result.Append('"');
      return result.ToString();
    }
  }
}
'@
}

function Invoke-TunnelClient {
  param([Parameter(Mandatory = $true)][string[]]$Arguments, [switch]$PassThru, [switch]$AllowFailure)
  Ensure-ProcessSupervisor
  # PowerShell 5.1's native binder strips embedded quotes in --mcp-command.
  # Use the same Windows argv quoting as the supervised runtime instead.
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $TunnelClient
  $startInfo.Arguments = [string]::Join(' ', [string[]]@($Arguments | ForEach-Object { [GPTAgent.ProcessTreeLauncher]::Quote($_) }))
  $startInfo.WorkingDirectory = $RepoRoot
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $process = [System.Diagnostics.Process]::Start($startInfo)
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  try {
    $process.WaitForExit()
    $stdoutText = $stdoutTask.GetAwaiter().GetResult()
    $stderrText = $stderrTask.GetAwaiter().GetResult()
    if ($PassThru) {
      $result = [pscustomobject]@{ ExitCode = $process.ExitCode; Stdout = $stdoutText; Stderr = $stderrText }
    } else {
      if ($stdoutText) { Write-Host $stdoutText.TrimEnd() }
      if ($stderrText) { Write-Host $stderrText.TrimEnd() }
    }
    if ($process.ExitCode -ne 0 -and -not $AllowFailure) { throw "Tunnel Client $($Arguments[0]) failed with exit code $($process.ExitCode)." }
    if ($PassThru) { return $result }
  } finally { $process.Dispose() }
}

function Wait-TunnelPolling {
  param([string]$HealthBase, [int]$Attempts = 45, [int]$DelayMs = 1000)
  for ($attempt = 0; $attempt -lt $Attempts; $attempt++) {
    $result = Invoke-TunnelClient -Arguments @('health', '--url', $HealthBase, '--require-control-plane-poll', '--json') -PassThru -AllowFailure
    if ($result.ExitCode -eq 0) { return }
    $diagnostic = $result.Stdout + $result.Stderr
    try {
      $component = Invoke-RestMethod -Uri "$HealthBase/health/control-plane" -TimeoutSec 3
      $diagnostic += ConvertTo-Json -InputObject $component -Depth 10 -Compress
    } catch { }
    if ($diagnostic -match '\b(?:401|403)\b|unauthorized|forbidden|authentication_failed|authorization_failed|auth_failed') {
      throw 'OpenAI rejected access to this tunnel (401/403). Run GPT-Agent-Setup.bat to enter the tunnel and API key again. The key and its owner need Tunnels Read + Use in the tunnel organization.'
    }
    if ($attempt + 1 -lt $Attempts) { Start-Sleep -Milliseconds $DelayMs }
  }
  throw 'OpenAI polling was not confirmed. The tunnel is NOT connected. Check the tunnel-client errors above; rerun GPT-Agent-Setup.bat if the key or tunnel needs changing.'
}

function Configure-GptAgent {
  if ($Transport -eq 'browser') {
    Ensure-AppDirectories; Get-NodeRuntime; Ensure-Build; Initialize-Settings; Write-AgentConfig; return
  }
  Ensure-AppDirectories
  Get-NodeRuntime
  Ensure-Build
  Write-Host ''
  Write-Info 'GPT-Agent setup: tunnel, API key, project folder.'
  $tunnelId = (Read-Host '1/3 Tunnel ID (tunnel_...)').Trim()
  if ($tunnelId -notmatch '^tunnel_[A-Za-z0-9_]+$') { throw 'Invalid tunnel ID.' }
  Write-Host '2/3 Paste the API key and press Enter. Input is hidden.'
  & $NodeExe $CliEntrypoint 'secret' 'set' 'tunnel-runtime'
  Stop-OnNativeError 'Saving API key'
  Write-Host '3/3 Select the project folder in the folder picker.'
  $workspace = Select-Workspace
  Save-Settings -WorkspaceRoot $workspace -Profile 'chatgpt-business' -TunnelId $tunnelId
  Write-AgentConfig
  Write-Success 'Setup saved. Starting GPT-Agent automatically...'
}

function Start-OpenAITunnel {
  if ($script:RuntimeHandle -and $script:RuntimeHandle.IsRunning) {
    Write-WarningLine "GPT-Agent is already running (PID $($script:RuntimeHandle.ProcessId))."
    return
  }

  Get-NodeRuntime
  Ensure-AppDirectories
  Ensure-Build
  Load-Settings
  Write-AgentConfig
  Install-TunnelClient
  Ensure-RuntimeSecret

  $secretFile = New-RuntimeSecretFile
  try {
    $profileName = "gpt-agent-" + $Settings.profile
    $nodeForCommand = Quote-PathForTunnelCommand $NodeExe
    $cliForCommand = Quote-PathForTunnelCommand $CliEntrypoint
    $configForCommand = Quote-PathForTunnelCommand $AgentConfigPath
    $mcpCommand = "$nodeForCommand $cliForCommand --profile $($Settings.profile) --config $configForCommand"
    $secretReference = "file:" + $secretFile.Replace("\", "/")

    $initArgs = @(
      "init", "--force", "--sample", "sample_mcp_stdio_local",
      "--profile", $profileName, "--profile-dir", $ProfileDirectory,
      "--tunnel-id", $Settings.tunnelId,
      "--mcp-command", $mcpCommand,
      "--control-plane-api-key-ref", $secretReference,
      "--health-listen-addr", "127.0.0.1:0"
    )
    Write-Info "Preparing the official OpenAI Tunnel Client profile..."
    Push-Location $RepoRoot
    try {
      Invoke-TunnelClient -Arguments $initArgs
    } finally {
      Pop-Location
    }

    Add-HealthUrlFileToProfile $profileName
    Write-Info "Checking the Tunnel Client profile..."
    Invoke-TunnelClient -Arguments @("doctor", "--profile", $profileName, "--profile-dir", $ProfileDirectory, "--explain")

    Ensure-ProcessSupervisor
    if (Test-Path -LiteralPath $HealthUrlFile) { Remove-Item -LiteralPath $HealthUrlFile -Force }
    $environment = Get-SanitizedTunnelEnvironment
    Write-Info "Starting GPT-Agent and the Secure MCP Tunnel in an isolated Windows process tree..."
    $script:RuntimeHandle = [GPTAgent.ProcessTreeLauncher]::Start(
      $TunnelClient,
      @("run", "--profile-dir", $ProfileDirectory, "--profile", $profileName, "--log.level", "warn"),
      $RepoRoot,
      $environment
    )

    $healthBase = $null
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
      if (-not $script:RuntimeHandle.IsRunning) { throw "Tunnel Client exited before becoming ready. Review the error output above." }
      if (Test-Path -LiteralPath $HealthUrlFile) {
        $healthBase = (Get-Content -LiteralPath $HealthUrlFile -Raw).Trim().TrimEnd("/")
        if ($healthBase) {
          try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri "$healthBase/readyz" -TimeoutSec 2
            if ($response.StatusCode -eq 200) { break }
          } catch { }
        }
      }
      Start-Sleep -Seconds 1
    }

    if (-not $healthBase) { throw "Tunnel Client did not publish its local health URL. The process may have failed during startup." }
    try {
      $ready = Invoke-WebRequest -UseBasicParsing -Uri "$healthBase/readyz" -TimeoutSec 4
      if ($ready.StatusCode -ne 200) { throw "Tunnel Client /readyz returned HTTP $($ready.StatusCode)." }
    } catch {
      throw "Secure MCP Tunnel did not become ready: $($_.Exception.Message)"
    }

    Write-Info "Checking actual OpenAI connection..."
    Wait-TunnelPolling -HealthBase $healthBase
    Remove-Item -LiteralPath $secretFile -Force -ErrorAction SilentlyContinue
    $secretFile = $null
    Write-Success "Secure MCP Tunnel connected: authenticated OpenAI polling confirmed."
    Write-Host "Health endpoint: $healthBase/health/mcp"
    Verify-GptAgent
  } catch {
    if ($script:RuntimeHandle) {
      try { $script:RuntimeHandle.Stop(2000) } catch { }
      $script:RuntimeHandle = $null
    }
    throw
  } finally {
    if ($secretFile -and (Test-Path -LiteralPath $secretFile)) {
      Remove-Item -LiteralPath $secretFile -Force -ErrorAction SilentlyContinue
    }
  }
}

function Stop-GptAgent {
  if ($Transport -eq 'browser') {
    $authPath = Join-Path $AppRoot 'browser\bridge-auth.json'
    if (Test-Path -LiteralPath $authPath) {
      $auth = Get-Content -LiteralPath $authPath -Raw | ConvertFrom-Json
      Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8098/stop' -Headers @{ 'X-GPT-Agent-Token'=$auth.token } -TimeoutSec 15 | Out-Null
    }
    return
  }

  if (-not $script:RuntimeHandle) {
    Write-Host "GPT-Agent is not running."
    return
  }
  try {
    $script:RuntimeHandle.Stop(8000)
    Write-Success "GPT-Agent and its Tunnel Client/MCP child processes have been stopped."
  } finally {
    $script:RuntimeHandle = $null
  }
}

function Verify-GptAgent {
  if ($Transport -ne 'openai-tunnel') {
    try {
      $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8099/health' -TimeoutSec 2
      if (-not $BrowserBridge -or $health.config -ne $BrowserBridge.configFile) { throw 'This listener is not the configured GPT-Agent bridge.' }
      Write-Success 'Browser bridge: listening on loopback.'
      if (@($health.mcp).Count -eq 0) { Write-Host 'No browser extension connection observed yet.' }
      foreach ($mcp in @($health.mcp)) {
        Write-Host ("MCP {0}: connected={1}; initialized={2}; toolsDiscovered={3}; completedCalls={4}; lastTool={5}" -f $mcp.name,$mcp.connected,$mcp.initialized,$mcp.discovered,$mcp.calls,$mcp.last_tool)
      }
    } catch { Write-WarningLine ("Browser bridge check: " + $_.Exception.Message) }
    return
  }
  if (-not $script:RuntimeHandle -or -not $script:RuntimeHandle.IsRunning) {
    Write-WarningLine "GPT-Agent is not running. Start it first."
    return
  }
  if (-not (Test-Path -LiteralPath $HealthUrlFile)) {
    Write-WarningLine "The Tunnel Client health URL is not available yet."
    return
  }
  $healthBase = (Get-Content -LiteralPath $HealthUrlFile -Raw).Trim().TrimEnd("/")
  try {
    $ready = Invoke-WebRequest -UseBasicParsing -Uri "$healthBase/readyz" -TimeoutSec 4
    if ($ready.StatusCode -eq 200) { Write-Success "Tunnel /readyz: HTTP 200 (ready)." }
    else { Write-WarningLine "Tunnel /readyz: HTTP $($ready.StatusCode)." }
  } catch {
    Write-WarningLine "Tunnel /readyz is not healthy: $($_.Exception.Message)"
    return
  }

  try {
    $mcp = Invoke-RestMethod -Uri "$healthBase/health/mcp" -TimeoutSec 4
    $toolList = $mcp.details.tools_list
    if ($mcp.state -eq "discovered" -and $toolList.complete -eq $true -and @($toolList.tool_names).Count -gt 0) {
      Write-Success "MCP discovery: complete. Tools: $(@($toolList.tool_names) -join ', ')"
    } elseif ($mcp.details.child_state -eq "running") {
      Write-WarningLine "MCP child is running, but ChatGPT has not completed tools/list discovery yet."
      Write-Host "MCP state: $($mcp.state); status: $($mcp.status)"
      Write-Host "Add/install GPT-Agent in ChatGPT Plugins, then call workspace_info in a new chat."
    } else {
      Write-WarningLine "Tunnel is ready, but the MCP child is not confirmed as running or its state is unavailable."
      Write-Host "MCP state: $($mcp.state); status: $($mcp.status); child: $($mcp.details.child_state)"
      Write-Host "Check the Node.js path, generated MCP command and Tunnel Client diagnostic output before retrying."
    }
  } catch {
    Write-WarningLine "Could not read /health/mcp: $($_.Exception.Message)"
  }
}

function Update-RuntimeKey {
  Get-NodeRuntime
  Ensure-Build
  Write-Host "Enter the new OpenAI Platform Runtime Key. Input is hidden."
  & $NodeExe $CliEntrypoint "secret" "set" "tunnel-runtime"
  Stop-OnNativeError "Credential Manager key update"
  Write-Success "Runtime Key stored in Windows Credential Manager."
}

function Show-ChatGPTSteps {
  Write-Host ""
  Write-Info "One-time ChatGPT Business connection"
  Write-Host "1. In OpenAI Platform, create a Secure MCP Tunnel."
  Write-Host "2. Associate it with the Platform Organization and target ChatGPT Business Workspace."
  Write-Host "3. Create a Runtime Key with Tunnels Read + Use. Do not use an Admin Key as the runtime key."
  Write-Host "4. If this is the first setup, enter that Tunnel ID in GPT-Agent's first-run wizard."
  Write-Host "5. Keep GPT-Agent running. In ChatGPT Business, open Plugins -> + -> Add custom MCP server -> Tunnel."
  Write-Host "6. Enter a name, select Tunnel and choose the same tunnel. Configure authentication and acknowledge the risk warning."
  Write-Host "7. Select Create as a plugin and review the discovered tools and metadata."
  Write-Host "8. Install the resulting plugin. Workspace permissions apply; ask an admin if creation or installation is unavailable."
  Write-Host "9. In a new ChatGPT conversation, use @GPT-Agent and call workspace_info, then git_status."
  Write-Host "10. Return here and choose V. /health/mcp must report state=discovered and a complete tools_list."
  Write-Host ""
  Write-Host "OpenAI setup: https://platform.openai.com/settings/organization/tunnels"
  Write-Host "ChatGPT connector settings: https://chatgpt.com/plugins"
}

function Ensure-BrowserBridge {
  $browserRoot = Join-Path $AppRoot 'browser'
  New-Item -ItemType Directory -Path $browserRoot -Force | Out-Null
  Protect-Directory $browserRoot
  $pythonCommand = Get-Command python.exe -ErrorAction SilentlyContinue
  if (-not $pythonCommand) { throw 'Python 3.9+ is required. Install Python from python.org once, then run GPT-Agent.bat.' }
  $runtimeRoot = Join-Path $AppRoot 'browser-python'
  $python = Join-Path $runtimeRoot 'Scripts\python.exe'
  if (-not (Test-Path -LiteralPath $python)) {
    Write-Info 'Preparing the browser bridge Python environment...'
    & $pythonCommand.Source -m venv $runtimeRoot
    Stop-OnNativeError 'Python environment preparation'
  }
  $requirements = Join-Path $RepoRoot 'scripts\browser-requirements.txt'
  $requirementHash = (Get-FileHash -LiteralPath $requirements).Hash
  $marker = Join-Path $runtimeRoot 'requirements.sha256'
  if (-not (Test-Path -LiteralPath $marker) -or [IO.File]::ReadAllText($marker) -ne $requirementHash) {
    & $python -m pip install --disable-pip-version-check --quiet -r $requirements
    Stop-OnNativeError 'Browser bridge dependency installation'
    [IO.File]::WriteAllText($marker, $requirementHash)
  }
  $prepared = & $NodeExe (Join-Path $RepoRoot 'scripts\prepare-browser.mjs') $AppRoot
  Stop-OnNativeError 'Browser bridge pairing preparation'
  $script:BrowserBridge = ($prepared -join "`n") | ConvertFrom-Json
  $script:BrowserPython = $python
}

function Start-BrowserBridge {
  Get-NodeRuntime
  Ensure-AppDirectories
  Ensure-Build
  Load-Settings
  Write-AgentConfig
  Ensure-BrowserBridge
  $auth = Get-Content -LiteralPath $BrowserBridge.authFile -Raw | ConvertFrom-Json
  $headers = @{ 'X-GPT-Agent-Token' = $auth.token }
  $startup = [Environment]::GetFolderPath('Startup')
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut((Join-Path $startup 'GPT-Agent.lnk'))
  $pythonw = Join-Path (Split-Path $BrowserPython) 'pythonw.exe'
  $service = Join-Path $RepoRoot 'scripts\browser-service.pyw'
  $shortcut.TargetPath = $pythonw
  $shortcut.Arguments = '"' + $service + '"'
  $shortcut.WorkingDirectory = $RepoRoot
  $shortcut.WindowStyle = 7
  $shortcut.Description = 'GPT-Agent background launcher'
  $shortcut.Save()
  $status = $null
  try { $status = Invoke-RestMethod -Uri 'http://127.0.0.1:8098/status' -Headers $headers -TimeoutSec 2 } catch { }
  $serviceInputs = @($service, (Join-Path $RepoRoot 'scripts\browser_project.py'), (Join-Path $RepoRoot 'vendor\web-mcp-bridge\server\start_bridge_loop.pyw'), (Join-Path $RepoRoot 'vendor\web-mcp-bridge\server\mcp_ws_bridge.py'))
  $revision = (($serviceInputs | ForEach-Object { (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant() }) -join ':')
  if ($status -and $status.revision -ne $revision) {
    $previousPid = [int]$status.pid
    $previous = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $previousPid)
    if (-not $previous -or $previous.CommandLine -notlike ('*' + $service + '*') -or [IO.Path]::GetFileName($previous.ExecutablePath) -ine 'pythonw.exe') {
      throw 'Port 8098 is held by an unrecognized process. Refusing to replace it.'
    }
    Write-Info 'Updating the owned GPT-Agent background process...'
    try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8098/quit' -Headers $headers -TimeoutSec 3 | Out-Null } catch { }
    for ($attempt=0; $attempt -lt 20; $attempt++) {
      if (-not (Get-Process -Id $previousPid -ErrorAction SilentlyContinue)) { break }
      Start-Sleep -Milliseconds 200
    }
    if (Get-Process -Id $previousPid -ErrorAction SilentlyContinue) {
      & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $previousPid /T /F | Out-Null
      Stop-OnNativeError 'GPT-Agent process upgrade'
    }
    $status = $null
  }
  if (-not $status) {
    Start-Process -FilePath $pythonw -ArgumentList ('"' + $service + '"') -WorkingDirectory $RepoRoot -WindowStyle Hidden
  }
  for ($attempt=0; $attempt -lt 30; $attempt++) {
    try {
      $status = Invoke-RestMethod -Uri 'http://127.0.0.1:8098/status' -Headers $headers -TimeoutSec 2
      if ($status.launcher -and $status.revision -eq $revision) { break }
    } catch { }
    Start-Sleep -Milliseconds 300
  }
  if (-not $status.launcher -or $status.revision -ne $revision) { throw 'GPT-Agent background launcher did not start at the expected revision. Check browser/launcher.log.' }
  Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8098/start' -Headers $headers -TimeoutSec 15 | Out-Null
  Write-Success 'GPT-Agent background launcher installed. Use the extension to start and stop it; no console is needed.'
  Write-Host ('Extension folder: ' + $BrowserBridge.extension)
}

function Start-GptAgent {
  if ($script:RuntimeHandle -and $script:RuntimeHandle.IsRunning) { Write-Host 'GPT-Agent is already running.'; return }
  if ($Transport -eq 'openai-tunnel') { Start-OpenAITunnel } else { Start-BrowserBridge }
}


function Run-Launcher {
  if (-not $Menu) {
    Start-GptAgent
    if ($Transport -eq 'browser') {
      $installMarker = Join-Path $AppRoot 'browser\install-help-shown'
      if ($Configure -or -not (Test-Path -LiteralPath $installMarker)) {
        Set-Clipboard -Value $BrowserBridge.extension
        Write-Info 'The extension folder path is in the clipboard. In Chrome: Developer mode -> Load unpacked -> Ctrl+V.'
        $chrome = @((Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'), (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($chrome) { Start-Process -FilePath $chrome -ArgumentList 'chrome://extensions' }
        [IO.File]::WriteAllText($installMarker, 'shown')
      }
    }
    if ($Transport -eq 'browser') { return }
    Write-Success "GPT-Agent is running. Keep this window open; Ctrl+C stops it."
    while ($script:RuntimeHandle -and $script:RuntimeHandle.IsRunning) { Start-Sleep -Seconds 1 }
    throw "GPT-Agent stopped. Review the diagnostic above before restarting."
  }
  Ensure-AppDirectories
  Get-NodeRuntime
  Ensure-Build
  Load-Settings
  Write-AgentConfig
  if ($Transport -eq "openai-tunnel") { Install-TunnelClient; Show-ChatGPTSteps }

  while ($true) {
    if ($script:RuntimeHandle -and -not $script:RuntimeHandle.IsRunning) {
      Write-WarningLine "Tunnel Client exited. The process tree is no longer running."
      try { $script:RuntimeHandle.Dispose() } catch { }
      $script:RuntimeHandle = $null
    }
    Write-Host ""
    Write-Host "GPT-Agent  |  Profile: $($Settings.profile)  |  Workspace: $($Settings.workspaceRoot)"
    Write-Host "  S  Start"
    Write-Host "  V  Verify bridge and MCP discovery"
    if ($Transport -eq "openai-tunnel") { Write-Host "  K  Update Runtime Key in Credential Manager" }
    Write-Host "  R  Reconfigure workspace, profile and Tunnel ID"
    Write-Host "  X  Stop"
    Write-Host "  Q  Stop and exit"
    $choice = (Read-Host "Select").Trim().ToUpperInvariant()
    switch ($choice) {
      "S" { try { Start-GptAgent } catch { Write-Host "START FAILED: $($_.Exception.Message)" -ForegroundColor Red } }
      "V" { Verify-GptAgent }
      "K" { if ($Transport -ne "openai-tunnel") { Write-Host "Browser mode uses no API key."; continue }; try { if ($script:RuntimeHandle) { Stop-GptAgent }; Update-RuntimeKey } catch { Write-Host "KEY UPDATE FAILED: $($_.Exception.Message)" -ForegroundColor Red } }
      "R" { try { if ($script:RuntimeHandle) { Stop-GptAgent }; Initialize-Settings; Write-AgentConfig } catch { Write-Host "SETUP FAILED: $($_.Exception.Message)" -ForegroundColor Red } }
      "X" { Stop-GptAgent }
      "Q" { Stop-GptAgent; break }
      default { Write-Host "Choose S, V, K, R, X or Q." }
    }
    if ($choice -eq "Q") { break }
  }
}

try {
  if ($env:OS -ne "Windows_NT") { throw "GPT-Agent one-click launcher is supported on Windows only." }
  if ($BuildOnly) {
    Get-NodeRuntime
    Ensure-Build
    Write-Success "GPT-Agent build verified. Start GPT-Agent.bat to configure ChatGPT."
  } else {
    if ($Configure) { Configure-GptAgent }
    Run-Launcher
  }
} catch {
  Write-Host ""
  Write-Host "GPT-Agent launcher error: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "Review the diagnostic above. Browser mode requires the extension to be installed once."
  if (-not $NoPause) { Read-Host "Press Enter to close" }
  exit 1
} finally {
  if ($script:RuntimeHandle) {
    try { $script:RuntimeHandle.Stop(3000) } catch { }
    $script:RuntimeHandle = $null
  }
}
