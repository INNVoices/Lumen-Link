param([string]$BuildRoot,[string]$OutputFile)
$ErrorActionPreference='Stop'
# npm may have inherited a PowerShell 7 module path while launching Windows PowerShell.
$env:PSModulePath=(Join-Path $PSHOME 'Modules')+[IO.Path]::PathSeparator+$env:PSModulePath
$repoRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if(-not $BuildRoot){$BuildRoot=Join-Path $repoRoot '.packaging'}
if(-not $OutputFile){$OutputFile=Join-Path $BuildRoot 'Lumen-Link-Setup.exe'}
$BuildRoot=[IO.Path]::GetFullPath($BuildRoot)
New-Item -ItemType Directory -Force -Path $BuildRoot | Out-Null
# The native compiler and the acceptance snapshot share this build directory.
$buildLock=[IO.File]::Open((Join-Path $BuildRoot 'build.lock'),'OpenOrCreate','ReadWrite','None')
try {
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$framework=Split-Path $compiler
$nodeBuilder=(Get-Command node.exe -ErrorAction Stop).Source
$refs=@('System.dll','System.Core.dll','System.Web.Extensions.dll','Microsoft.CSharp.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll',"$framework/WPF/WindowsBase.dll","$framework/WPF/PresentationCore.dll","$framework/WPF/PresentationFramework.dll","$framework/WPF/System.Xaml.dll")
# System.Xaml is in the framework root on Windows 10/11.
$refs=$refs|ForEach-Object {if($_ -like '*/System.Xaml.dll'){Join-Path $framework 'System.Xaml.dll'}else{$_}}
$icon=Join-Path $BuildRoot 'gpt-agent.ico'
$png=[IO.File]::ReadAllBytes((Join-Path $repoRoot 'vendor/web-mcp-bridge/icons/icon128.png'))
$iconStream=[IO.File]::Create($icon);$iconWriter=[IO.BinaryWriter]::new($iconStream)
try{$iconWriter.Write([uint16]0);$iconWriter.Write([uint16]1);$iconWriter.Write([uint16]1);$iconWriter.Write([byte]128);$iconWriter.Write([byte]128);$iconWriter.Write([byte]0);$iconWriter.Write([byte]0);$iconWriter.Write([uint16]1);$iconWriter.Write([uint16]32);$iconWriter.Write([uint32]$png.Length);$iconWriter.Write([uint32]22);$iconWriter.Write($png)}finally{$iconWriter.Dispose()}
$nativeCommon=@("/win32manifest:$(Join-Path $PSScriptRoot 'app.manifest')","/win32icon:$icon",(Join-Path $PSScriptRoot 'AssemblyInfo.cs'))
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /out:"$BuildRoot/GPT-Agent.NativeHost.exe" /r:System.Web.Extensions.dll @nativeCommon (Join-Path $PSScriptRoot 'NativeHost.cs')
if($LASTEXITCODE){throw 'Native host compilation failed'}
$arguments=@('/nologo','/target:winexe','/platform:x64','/optimize+','/main:Setup',"/out:$BuildRoot/GPT-Agent.Uninstall.exe")+($refs|ForEach-Object {"/r:$_"})+$nativeCommon+@((Join-Path $PSScriptRoot 'NativeHost.cs'),(Join-Path $PSScriptRoot 'Setup.cs'))
& $compiler @arguments
if($LASTEXITCODE){throw 'Uninstaller compilation failed'}

$nodeVersion='v24.22.3';$nodeZip=Join-Path $BuildRoot "node-$nodeVersion-win-x64.zip"
$nodeName="node-$nodeVersion-win-x64.zip"
if(-not(Test-Path -LiteralPath $nodeZip)){Invoke-WebRequest "https://nodejs.org/dist/$nodeVersion/$nodeName" -OutFile $nodeZip}
# Pinned from the official SHASUMS256.txt for v24.22.3, verified on every build.
if((Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'){throw 'Node runtime checksum mismatch'}
$nodeDir=Join-Path $BuildRoot "node-$nodeVersion-win-x64"
if(-not(Test-Path -LiteralPath $nodeDir)){Expand-Archive -LiteralPath $nodeZip -DestinationPath $BuildRoot}
$gitZip=Join-Path $BuildRoot 'MinGit-2.56.1-64-bit.zip'
if(-not(Test-Path -LiteralPath $gitZip)){Invoke-WebRequest 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip' -OutFile $gitZip}
if((Get-FileHash -LiteralPath $gitZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne '4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd'){throw 'MinGit checksum mismatch'}
$gitDir=Join-Path $BuildRoot 'mingit';if(-not(Test-Path -LiteralPath $gitDir)){Expand-Archive -LiteralPath $gitZip -DestinationPath $gitDir}
Push-Location $repoRoot
try{& $nodeBuilder node_modules/typescript/bin/tsc -p tsconfig.json;if($LASTEXITCODE){throw 'TypeScript build failed'}}finally{Pop-Location}
$stage=Join-Path $BuildRoot ('payload-'+[guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Path $stage|Out-Null
$zip=$stage+'.zip'
$candidate=[IO.Path]::GetFullPath($OutputFile)+'.'+[guid]::NewGuid().ToString('N')+'.exe'
try {
  & $nodeBuilder (Join-Path $PSScriptRoot 'stage-package.mjs') $repoRoot $stage $nodeDir $gitDir $BuildRoot
  if($LASTEXITCODE){throw 'Package staging failed'}
  $buildInfo=Get-Content -LiteralPath (Join-Path $stage 'extension/build-info.json') -Raw | ConvertFrom-Json
  $checksums=Get-Content -LiteralPath (Join-Path $stage 'checksums.json') -Raw | ConvertFrom-Json
  $extensionChecksums=@{}
  foreach($property in $checksums.PSObject.Properties){if($property.Name.StartsWith('extension/')){$extensionChecksums[$property.Name.Substring(10)]=$property.Value}}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
  $arguments=@('/nologo','/target:winexe','/platform:x64','/optimize+','/main:Setup',"/out:$candidate","/resource:$zip,payload.zip")+($refs|ForEach-Object {"/r:$_"})+$nativeCommon+@((Join-Path $PSScriptRoot 'NativeHost.cs'),(Join-Path $PSScriptRoot 'Setup.cs'))
  & $compiler @arguments
  if($LASTEXITCODE){throw 'Installer compilation failed'}
  # The acceptance runner reads build.stage/extension. Keep only that subdirectory.
  $qaStage=Join-Path $BuildRoot 'last-package'
  New-Item -ItemType Directory -Force -Path $qaStage | Out-Null
  $qaExtension=Join-Path $qaStage 'extension'
  if(Test-Path -LiteralPath $qaExtension){Remove-Item -LiteralPath $qaExtension -Recurse -Force}
  Move-Item -LiteralPath (Join-Path $stage 'extension') -Destination $qaExtension
  $extensionChecksums | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $qaStage 'extension-checksums.json') -Encoding UTF8
  if([IO.File]::Exists($OutputFile)){[IO.File]::Replace($candidate,$OutputFile,[System.Management.Automation.Language.NullString]::Value)}else{[IO.File]::Move($candidate,$OutputFile)}
  @{version='1.13.0';sourceCommit=$buildInfo.sourceCommit;extensionRevision=$buildInfo.revision;stage=$qaStage;extension=$qaExtension;installer=$OutputFile;installerSha256=(Get-FileHash -LiteralPath $OutputFile -Algorithm SHA256).Hash;nativeHostSha256=(Get-FileHash -LiteralPath (Join-Path $BuildRoot 'GPT-Agent.NativeHost.exe') -Algorithm SHA256).Hash;uninstallerSha256=(Get-FileHash -LiteralPath (Join-Path $BuildRoot 'GPT-Agent.Uninstall.exe') -Algorithm SHA256).Hash;node=$nodeVersion;git='2.56.1'}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $BuildRoot 'build-result.json') -Encoding UTF8
  Get-Item -LiteralPath $OutputFile | Select-Object FullName,Length
} finally {
  foreach($file in @($zip,$candidate)){if([IO.File]::Exists($file)){[IO.File]::Delete($file)}}
  if([IO.Directory]::GetParent($stage).FullName -eq $BuildRoot -and [IO.Path]::GetFileName($stage) -match '^payload-[0-9a-f]{32}$'){
    Remove-Item -LiteralPath $stage -Recurse -Force
  }
}
} finally { $buildLock.Dispose() }
