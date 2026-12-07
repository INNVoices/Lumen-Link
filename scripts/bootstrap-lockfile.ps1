[CmdletBinding()]
param()
# Compatibility entry point. Local setup no longer publishes files to Git.
& (Join-Path $PSScriptRoot 'production-setup.ps1')
exit $LASTEXITCODE
