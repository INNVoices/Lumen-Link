param([string]$RepoRoot)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-Checked {
  param([string]$Command, [string[]]$Arguments, [string]$Label)
  Write-Host ([Environment]::NewLine + '== ' + $Label + ' ==') -ForegroundColor Cyan
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw ($Label + ' завершился с кодом ' + $LASTEXITCODE + '.') }
}

if (-not $RepoRoot) { $RepoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..')) }
$RepoRoot = [IO.Path]::GetFullPath($RepoRoot)
$RepoRoot = $RepoRoot.TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar,[IO.Path]::AltDirectorySeparatorChar))
Push-Location $RepoRoot
try {
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
  $git = (Get-Command git.exe -ErrorAction Stop).Source
  $nodeVersionText = (& $node -p 'process.versions.node').Trim()
  $nodeVersion = [version]$nodeVersionText
  if ($nodeVersion -lt [version]'22.12.0') { throw "Нужен Node.js >= 22.12.0; обнаружен $nodeVersionText." }
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  if (-not (Test-Path -LiteralPath $compiler)) { throw "Не найден компилятор .NET Framework: $compiler" }

  $gitRoot = (& $git rev-parse --show-toplevel).Trim()
  if ([IO.Path]::GetFullPath($gitRoot) -ne $RepoRoot) { throw "BAT нужно запускать из корня checkout Lumen Link: $RepoRoot" }
  $sourceCommit = (& $git rev-parse HEAD).Trim()
  if ($sourceCommit -notmatch '^[a-f0-9]{40}$') { throw 'Не удалось определить полный SHA исходного коммита.' }
  $dirty = @(& $git status --porcelain)
  if ($dirty.Count -gt 0) { throw ("Рабочее дерево не чистое. Сначала закоммитьте изменения, чтобы EXE и расширение точно соответствовали одному SHA." + [Environment]::NewLine + ($dirty -join [Environment]::NewLine)) }

  Invoke-Checked $npm @('ci') 'Установка точных зависимостей репозитория'
  Invoke-Checked $npm @('run','check') 'Полная проверка TypeScript и unit/DOM тестов'
  Invoke-Checked $npm @('ci','--prefix','harness') 'Установка браузерного harness'
  Invoke-Checked $npm @('run','--prefix','harness','browsers') 'Установка Chromium для приёмки'
  Invoke-Checked $npm @('run','--prefix','harness','stage') 'Сборка изолированного Windows Native Host и расширения для E2E'
  Invoke-Checked $npm @('run','acceptance','--','--source','--no-live') 'Приёмка исходников на синтетической странице ChatGPT'
  Invoke-Checked $npm @('run','--prefix','harness','e2e','--','s1basic','s13workflow') 'Сквозная проверка native messaging и рабочего цикла'
  Invoke-Checked $npm @('run','package:windows') 'Сборка Windows installer и упакованного Native Host'
  Invoke-Checked $npm @('run','acceptance','--','--no-live') 'Приёмка упакованного расширения в изолированном Chromium'

  $buildFile = Join-Path $RepoRoot '.packaging/build-result.json'
  if (-not (Test-Path -LiteralPath $buildFile)) { throw 'Сборка не создала .packaging/build-result.json.' }
  $build = Get-Content -LiteralPath $buildFile -Raw | ConvertFrom-Json
  if ($build.sourceCommit -ne $sourceCommit) { throw "Installer/extension собраны из другого исходного снимка: $($build.sourceCommit), ожидался $sourceCommit." }
  $installer = [IO.Path]::GetFullPath([string]$build.installer)
  $stage = [IO.Path]::GetFullPath([string]$build.stage)
  $extension = Join-Path $stage 'extension'
  $checksumsFile = Join-Path $stage 'extension-checksums.json'
  $buildInfoFile = Join-Path $extension 'build-info.json'
  foreach ($required in @($installer,$checksumsFile,$buildInfoFile,(Join-Path $RepoRoot '.packaging/GPT-Agent.NativeHost.exe'),(Join-Path $RepoRoot '.packaging/GPT-Agent.Uninstall.exe'))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Отсутствует обязательный артефакт: $required" }
  }
  $installerHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  if ($installerHash -ne $build.installerSha256) { throw 'SHA-256 установщика не совпадает с build-result.json.' }
  $nativeHash = (Get-FileHash -LiteralPath (Join-Path $RepoRoot '.packaging/GPT-Agent.NativeHost.exe') -Algorithm SHA256).Hash
  $uninstallerHash = (Get-FileHash -LiteralPath (Join-Path $RepoRoot '.packaging/GPT-Agent.Uninstall.exe') -Algorithm SHA256).Hash
  if ($nativeHash -ne $build.nativeHostSha256 -or $uninstallerHash -ne $build.uninstallerSha256) { throw 'SHA-256 Native Host или Uninstaller не совпадает с build-result.json.' }
  $buildInfo = Get-Content -LiteralPath $buildInfoFile -Raw | ConvertFrom-Json
  if ($buildInfo.sourceCommit -ne $sourceCommit -or $buildInfo.revision -ne $build.extensionRevision) { throw 'Маркер расширения не соответствует installer build-result.' }

  $manifest = Get-Content -LiteralPath (Join-Path $extension 'manifest.json') -Raw | ConvertFrom-Json
  if ($manifest.manifest_version -ne 3) { throw 'Ожидался Manifest V3.' }
  if ($manifest.version -ne $build.version) { throw 'Версия manifest не совпадает с версией установщика.' }
  if ($manifest.permissions -notcontains 'nativeMessaging') { throw 'В расширении отсутствует nativeMessaging permission.' }
  if ($manifest.content_scripts[0].js -notcontains 'content_scripts/scroll-follow.js') { throw 'В расширении отсутствует auto-follow controller.' }
  foreach ($relative in @('background/background.js','background/native-client.js','background/project-instructions.js','content_scripts/scroll-follow.js','content_scripts/core_bridge.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $extension $relative) -PathType Leaf)) { throw "В расширении отсутствует обязательный файл: $relative" }
  }

  $checksums = Get-Content -LiteralPath $checksumsFile -Raw | ConvertFrom-Json
  foreach ($property in $checksums.PSObject.Properties) {
    $relative = [string]$property.Name
    if ([IO.Path]::IsPathRooted($relative) -or $relative.Contains('..')) { throw "Недопустимый путь в extension-checksums.json: $relative" }
    $file = Join-Path $extension ($relative.Replace('/',[IO.Path]::DirectorySeparatorChar))
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Файл расширения отсутствует: $relative" }
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    if ($actual -ne [string]$property.Value) { throw "SHA-256 не совпадает: $relative" }
  }

  $releaseRoot = Join-Path $RepoRoot '.packaging/releases'
  New-Item -ItemType Directory -Force -Path $releaseRoot | Out-Null
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $releaseDir = Join-Path $releaseRoot ($sourceCommit.Substring(0,12) + '-' + $stamp)
  if (Test-Path -LiteralPath $releaseDir) { $releaseDir += '-' + [guid]::NewGuid().ToString('N').Substring(0,8) }
  New-Item -ItemType Directory -Path $releaseDir | Out-Null
  $releaseExtension = Join-Path $releaseDir 'extension'
  New-Item -ItemType Directory -Path $releaseExtension | Out-Null
  Copy-Item -LiteralPath $installer -Destination (Join-Path $releaseDir 'Lumen-Link-Setup.exe')
  Copy-Item -Path (Join-Path $extension '*') -Destination $releaseExtension -Recurse -Force
  Copy-Item -LiteralPath $checksumsFile -Destination (Join-Path $releaseDir 'extension-checksums.json')

  $releaseInfo = [ordered]@{
    product = 'Lumen Link'
    version = [string]$build.version
    sourceCommit = $sourceCommit
    extensionRevision = [string]$build.extensionRevision
    installerSha256 = $installerHash
    nativeHostSha256 = [string]$build.nativeHostSha256
    uninstallerSha256 = [string]$build.uninstallerSha256
    extensionManifestVersion = [string]$manifest.version
    builtAtUtc = [DateTime]::UtcNow.ToString('o')
    installer = 'Lumen-Link-Setup.exe'
    unpackedExtension = 'extension'
  }
  $releaseInfo | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $releaseDir 'release-info.json') -Encoding UTF8
  @"
LUMEN LINK — RELEASE BUNDLE

1. Запустите Lumen-Link-Setup.exe и завершите установку Native Host.
2. Откройте Google Chrome: chrome://extensions
3. Включите «Режим разработчика».
4. Нажмите «Загрузить распакованное расширение» и выберите папку extension рядом с этим файлом.
5. Если расширение уже было загружено, нажмите «Обновить» на карточке Lumen Link.

Installer и unpacked extension собраны из одного commit:
$sourceCommit

Версия: $($build.version)
Revision расширения: $($build.extensionRevision)

Не копируйте в эту папку пользовательские upstreams.json, policy.json, SSH-ключи или токены.
"@ | Set-Content -LiteralPath (Join-Path $releaseDir 'README-RELEASE.txt') -Encoding UTF8

  foreach ($property in $checksums.PSObject.Properties) {
    $relative = [string]$property.Name
    $relativePath = $relative.Replace('/',[IO.Path]::DirectorySeparatorChar)
    $file = Join-Path $releaseExtension $relativePath
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne [string]$property.Value) { throw "Копия расширения повреждена: $relative" }
  }

  Write-Host ( [Environment]::NewLine + 'RELEASE BUILD PASSED' ) -ForegroundColor Green
  Write-Host "SOURCE COMMIT : $sourceCommit"
  Write-Host "INSTALLER     : $(Join-Path $releaseDir 'Lumen-Link-Setup.exe')"
  Write-Host "EXTENSION     : $releaseExtension"
  Write-Host "RELEASE INFO  : $(Join-Path $releaseDir 'release-info.json')"
  Write-Host ( [Environment]::NewLine + 'Сначала запустите installer, затем загрузите папку extension через chrome://extensions.' ) -ForegroundColor Green
}
finally { Pop-Location }
