param([Parameter(Mandatory=$true)][string]$OutputFile,[string]$Icon)
# Builds "Lumen Link.exe": the portable on/off control for an unpacked Lumen Link folder (no installer).
$ErrorActionPreference='Stop'
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$framework=Split-Path $compiler
$refs=@('System.dll','System.Core.dll','System.Web.Extensions.dll','Microsoft.CSharp.dll',(Join-Path $framework 'System.Xaml.dll'),"$framework/WPF/WindowsBase.dll","$framework/WPF/PresentationCore.dll","$framework/WPF/PresentationFramework.dll")
$arguments=@('/nologo','/codepage:65001','/target:winexe','/platform:x64','/optimize+',"/out:$OutputFile","/win32manifest:$(Join-Path $PSScriptRoot 'app.manifest')")
if($Icon){$arguments+="/win32icon:$Icon"}
$arguments+=($refs|ForEach-Object {"/r:$_"})+@((Join-Path $PSScriptRoot 'AssemblyInfo.cs'),(Join-Path $PSScriptRoot 'LumenControl.cs'))
& $compiler @arguments
if($LASTEXITCODE){throw 'Lumen Link control compilation failed'}
