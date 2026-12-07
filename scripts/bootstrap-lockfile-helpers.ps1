function Resolve-GptAgentRepositoryRoot {
  [CmdletBinding()]
  param(
    [AllowNull()]
    [AllowEmptyString()]
    [string]$RepositoryRoot,
    [Parameter(Mandatory = $true)]
    [string]$ScriptPath
  )

  if (-not [string]::IsNullOrWhiteSpace($RepositoryRoot)) {
    $candidateRoot = $RepositoryRoot
  } else {
    if ([string]::IsNullOrWhiteSpace($ScriptPath)) {
      throw 'Cannot determine the GPT-Agent repository root: the setup script path is empty.'
    }

    $fullScriptPath = [IO.Path]::GetFullPath($ScriptPath)
    $scriptDirectory = [IO.Path]::GetDirectoryName($fullScriptPath)
    if ([string]::IsNullOrWhiteSpace($scriptDirectory)) {
      throw ('Cannot determine the setup script directory from: {0}' -f $ScriptPath)
    }

    $repositoryDirectory = [IO.Directory]::GetParent($scriptDirectory)
    if ($null -eq $repositoryDirectory) {
      throw ('Cannot determine the repository parent directory from: {0}' -f $scriptDirectory)
    }
    $candidateRoot = $repositoryDirectory.FullName
  }

  if (-not (Test-Path -LiteralPath $candidateRoot -PathType Container)) {
    throw ('The GPT-Agent repository root does not exist: {0}' -f $candidateRoot)
  }

  return (Resolve-Path -LiteralPath $candidateRoot -ErrorAction Stop).Path
}

function Get-GptAgentJsonProperty {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][object]$InputObject,
    [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Name
  )

  foreach ($property in $InputObject.PSObject.Properties) {
    if ([string]::Equals([string]$property.Name, $Name, [StringComparison]::Ordinal)) {
      return $property
    }
  }

  return $null
}

function New-GptAgentFileBackup {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$SourcePath,
    [Parameter(Mandatory = $true)][string]$BackupDirectory
  )

  if (-not (Test-Path -LiteralPath $SourcePath -PathType Leaf)) {
    throw ('Backup source file does not exist: {0}' -f $SourcePath)
  }

  $resolvedSource = (Resolve-Path -LiteralPath $SourcePath).Path
  if (-not (Test-Path -LiteralPath $BackupDirectory -PathType Container)) {
    New-Item -ItemType Directory -Path $BackupDirectory -Force | Out-Null
  }

  $timestamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ', [Globalization.CultureInfo]::InvariantCulture)
  $backupName = ([IO.Path]::GetFileName($resolvedSource) + '.' + $timestamp + '.' + [Guid]::NewGuid().ToString('N') + '.backup')
  $backupPath = Join-Path $BackupDirectory $backupName

  [IO.File]::Copy($resolvedSource, $backupPath, $false)

  $sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $resolvedSource).Hash
  $backupHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $backupPath).Hash
  if ($sourceHash -cne $backupHash) {
    throw ('Backup verification failed. Original remains at {0}; backup copy is at {1}.' -f $resolvedSource, $backupPath)
  }

  return $backupPath
}

function Move-GptAgentFileToBackup {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$SourcePath,
    [Parameter(Mandatory = $true)][string]$BackupDirectory
  )

  $backupPath = New-GptAgentFileBackup -SourcePath $SourcePath -BackupDirectory $BackupDirectory
  try {
    Remove-Item -LiteralPath $SourcePath -Force -ErrorAction Stop
  } catch {
    throw ('Verified backup was created at {0}, but the original file could not be moved out of the repository: {1}' -f $backupPath, $_.Exception.Message)
  }

  if (Test-Path -LiteralPath $SourcePath -PathType Leaf) {
    throw ('The original file remains in place. Its verified backup is at {0}.' -f $backupPath)
  }

  return $backupPath
}

function Restore-GptAgentFileBackup {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [Parameter(Mandatory = $true)][string]$DestinationPath
  )

  if (-not (Test-Path -LiteralPath $BackupPath -PathType Leaf)) {
    throw ('The preserved backup does not exist: {0}' -f $BackupPath)
  }
  if (Test-Path -LiteralPath $DestinationPath) {
    throw ('Refusing to overwrite an existing destination while restoring backup: {0}' -f $DestinationPath)
  }

  [IO.File]::Copy($BackupPath, $DestinationPath, $false)

  $backupHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $BackupPath).Hash
  $restoredHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $DestinationPath).Hash
  if ($backupHash -cne $restoredHash) {
    throw ('Restored file hash differs from its backup. Both copies were preserved: {0} and {1}.' -f $BackupPath, $DestinationPath)
  }

  return $DestinationPath
}

function Test-GptAgentBootstrapHelpers {
  [CmdletBinding()]
  param()

  $probeJson = '{"packages":{"":{"name":"@innvoices/gpt-agent","version":"0.1.0","dependencies":{"probe-package":"1.2.3"}}}}'
  $probeDocument = ConvertFrom-Json -InputObject $probeJson
  $packagesProperty = Get-GptAgentJsonProperty -InputObject $probeDocument -Name 'packages'
  if ($null -eq $packagesProperty -or $null -eq $packagesProperty.Value) {
    throw 'Regression test failed: packages object was not parsed.'
  }

  $rootProperty = Get-GptAgentJsonProperty -InputObject $packagesProperty.Value -Name ([string]::Empty)
  if ($null -eq $rootProperty -or $rootProperty.Name -cne [string]::Empty -or $null -eq $rootProperty.Value) {
    throw 'Regression test failed: the empty-name packages[""] root property was not retrieved.'
  }
  if ($rootProperty.Value.name -cne '@innvoices/gpt-agent' -or
      $rootProperty.Value.version -cne '0.1.0' -or
      $rootProperty.Value.dependencies.'probe-package' -cne '1.2.3') {
    throw 'Regression test failed: packages[""] root property content was not preserved.'
  }

  $testRoot = Join-Path ([IO.Path]::GetTempPath()) ('gpt-agent-bootstrap-regression-' + [Guid]::NewGuid().ToString('N'))
  $backupDirectory = Join-Path $testRoot 'backups'
  $sourcePath = Join-Path $testRoot 'package-lock.json'
  $testScriptsDirectory = Join-Path $testRoot 'scripts'
  $testSetupScriptPath = Join-Path $testScriptsDirectory 'production-setup.ps1'
  try {
    New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
    New-Item -ItemType Directory -Path $testScriptsDirectory -Force | Out-Null
    [IO.File]::WriteAllText($testSetupScriptPath, '# path-resolution regression fixture')

    $resolvedRootWithEmptyParameter = Resolve-GptAgentRepositoryRoot -RepositoryRoot ([string]::Empty) -ScriptPath $testSetupScriptPath
    $expectedTestRoot = (Resolve-Path -LiteralPath $testRoot).Path
    if ($resolvedRootWithEmptyParameter -ine $expectedTestRoot) {
      throw ('Regression test failed: empty RepositoryRoot did not resolve from ScriptPath. Expected {0}; found {1}.' -f $expectedTestRoot, $resolvedRootWithEmptyParameter)
    }

    $resolvedRootWithNullParameter = Resolve-GptAgentRepositoryRoot -RepositoryRoot $null -ScriptPath $testSetupScriptPath
    if ($resolvedRootWithNullParameter -ine $expectedTestRoot) {
      throw 'Regression test failed: null RepositoryRoot did not resolve from ScriptPath.'
    }

    $originalContent = '{"userOwned":"preserve-me","value":17}'
    [IO.File]::WriteAllText($sourcePath, $originalContent)

    $backupPath = Move-GptAgentFileToBackup -SourcePath $sourcePath -BackupDirectory $backupDirectory
    if (Test-Path -LiteralPath $sourcePath) {
      throw 'Regression test failed: Move-GptAgentFileToBackup did not remove the source after a verified copy.'
    }
    if (-not (Test-Path -LiteralPath $backupPath -PathType Leaf) -or
        [IO.File]::ReadAllText($backupPath) -cne $originalContent) {
      throw 'Regression test failed: the original untracked file was not preserved byte-for-byte.'
    }

    Restore-GptAgentFileBackup -BackupPath $backupPath -DestinationPath $sourcePath | Out-Null
    if ([IO.File]::ReadAllText($sourcePath) -cne $originalContent) {
      throw 'Regression test failed: the original untracked file was not restored byte-for-byte.'
    }

    $sentinelContent = 'do-not-overwrite-existing-user-data'
    [IO.File]::WriteAllText($sourcePath, $sentinelContent)
    $restoreWasBlocked = $false
    try {
      Restore-GptAgentFileBackup -BackupPath $backupPath -DestinationPath $sourcePath | Out-Null
    } catch {
      $restoreWasBlocked = $true
    }
    if (-not $restoreWasBlocked -or [IO.File]::ReadAllText($sourcePath) -cne $sentinelContent) {
      throw 'Regression test failed: backup restore overwrote an existing destination.'
    }

    $secondBackup = New-GptAgentFileBackup -SourcePath $sourcePath -BackupDirectory $backupDirectory
    if ($secondBackup -ceq $backupPath -or [IO.File]::ReadAllText($secondBackup) -cne $sentinelContent) {
      throw 'Regression test failed: backup creation reused or corrupted an existing backup.'
    }
  } finally {
    if (Test-Path -LiteralPath $testRoot -PathType Container) {
      Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  return $true
}
