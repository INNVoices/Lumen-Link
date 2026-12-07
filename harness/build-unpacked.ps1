param([Parameter(Mandatory)][string]$Repo,[Parameter(Mandatory)][string]$Out,[Parameter(Mandatory)][string]$Cache)
# Same compile and staging steps as scripts/native/build-installer.ps1, but keeps the unpacked stage
# (extension + app) instead of packing it into Lumen-Link-Setup.exe.
$ErrorActionPreference='Stop'
$env:PSModulePath=(Join-Path $PSHOME 'Modules')+[IO.Path]::PathSeparator+$env:PSModulePath
$native=Join-Path $Repo 'scripts/native'
New-Item -ItemType Directory -Force -Path $Cache | Out-Null
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$framework=Split-Path $compiler
$refs=@('System.dll','System.Core.dll','System.Web.Extensions.dll','Microsoft.CSharp.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll',"$framework/WPF/WindowsBase.dll","$framework/WPF/PresentationCore.dll","$framework/WPF/PresentationFramework.dll",(Join-Path $framework 'System.Xaml.dll'),'System.Drawing.dll','System.Windows.Forms.dll')
$compiled=Join-Path $Cache 'compiled';New-Item -ItemType Directory -Force -Path $compiled | Out-Null
$common=@("/win32manifest:$(Join-Path $native 'app.manifest')",(Join-Path $native 'AssemblyInfo.cs'))
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /out:"$compiled/GPT-Agent.NativeHost.exe" /r:System.Web.Extensions.dll @common (Join-Path $native 'NativeHost.cs')
if($LASTEXITCODE){throw 'Native host compilation failed'}
$arguments=@('/nologo','/target:winexe','/platform:x64','/optimize+','/main:Setup',"/out:$compiled/GPT-Agent.Uninstall.exe")+($refs|ForEach-Object {"/r:$_"})+$common+@((Join-Path $native 'NativeHost.cs'),(Join-Path $native 'Setup.cs'))
& $compiler @arguments
if($LASTEXITCODE){throw 'Uninstaller compilation failed'}
# Pinned runtimes with the installer's own checksums.
$nodeVersion='v24.22.3';$nodeZip=Join-Path $Cache "node-$nodeVersion-win-x64.zip"
if(-not(Test-Path -LiteralPath $nodeZip)){Invoke-WebRequest "https://nodejs.org/dist/$nodeVersion/node-$nodeVersion-win-x64.zip" -OutFile $nodeZip}
if((Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'){throw 'Node runtime checksum mismatch'}
$nodeDir=Join-Path $Cache "node-$nodeVersion-win-x64";if(-not(Test-Path -LiteralPath $nodeDir)){Expand-Archive -LiteralPath $nodeZip -DestinationPath $Cache}
$gitZip=Join-Path $Cache 'MinGit-2.56.1-64-bit.zip'
if(-not(Test-Path -LiteralPath $gitZip)){Invoke-WebRequest 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip' -OutFile $gitZip}
if((Get-FileHash -LiteralPath $gitZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne '4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd'){throw 'MinGit checksum mismatch'}
$gitDir=Join-Path $Cache 'mingit';if(-not(Test-Path -LiteralPath $gitDir)){Expand-Archive -LiteralPath $gitZip -DestinationPath $gitDir}
Push-Location $Repo
try{& node node_modules/typescript/bin/tsc -p tsconfig.json;if($LASTEXITCODE){throw 'TypeScript build failed'}}finally{Pop-Location}
if(Test-Path -LiteralPath $Out){Remove-Item -LiteralPath $Out -Recurse -Force}
New-Item -ItemType Directory -Force -Path $Out | Out-Null
& node (Join-Path $native 'stage-package.mjs') $Repo $Out $nodeDir $gitDir $compiled
if($LASTEXITCODE){throw 'Package staging failed'}
