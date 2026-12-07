param(
  [string]$Version = "latest"
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$toolsDirectory = Join-Path $repoRoot "tools"
$tempDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("gpt-agent-tunnel-" + [guid]::NewGuid().ToString("N"))
$headers = @{ "User-Agent" = "INNVoices-GPT-Agent" }

if ($env:PROCESSOR_ARCHITECTURE -notin @("AMD64", "ARM64")) {
  throw "Unsupported Windows architecture: $($env:PROCESSOR_ARCHITECTURE). Use the official OpenAI tunnel-client release for your architecture."
}

$assetArchitecture = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "amd64" }
New-Item -ItemType Directory -Force -Path $toolsDirectory | Out-Null
New-Item -ItemType Directory -Force -Path $tempDirectory | Out-Null

try {
  $releaseUrl = if ($Version -eq "latest") {
    "https://api.github.com/repos/openai/tunnel-client/releases/latest"
  } else {
    "https://api.github.com/repos/openai/tunnel-client/releases/tags/$Version"
  }
  $release = Invoke-RestMethod -Uri $releaseUrl -Headers $headers
  $assetPattern = "^tunnel-client-v[0-9][0-9A-Za-z.-]*-windows-$assetArchitecture\.zip$"
  $asset = $release.assets | Where-Object { $_.name -match $assetPattern } | Select-Object -First 1
  if (-not $asset) {
    throw "No official tunnel-client Windows $assetArchitecture ZIP was found in release $($release.tag_name)."
  }

  $checksumAsset = $release.assets | Where-Object { $_.name -eq "SHA256SUMS.txt" } | Select-Object -First 1
  if (-not $checksumAsset) {
    throw "Release $($release.tag_name) has no SHA256SUMS.txt. Refusing to install an unverified binary."
  }

  $archivePath = Join-Path $tempDirectory $asset.name
  $checksumPath = Join-Path $tempDirectory $checksumAsset.name
  Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $archivePath -Headers $headers
  Invoke-WebRequest -UseBasicParsing -Uri $checksumAsset.browser_download_url -OutFile $checksumPath -Headers $headers

  $manifest = Get-Content -Raw -Path $checksumPath
  $line = ($manifest -split "\r?\n") | Where-Object { $_ -match [regex]::Escape($asset.name) } | Select-Object -First 1
  if (-not $line) { throw "Checksum manifest does not contain $($asset.name)." }
  $match = [regex]::Match($line, "\b[a-fA-F0-9]{64}\b")
  if (-not $match.Success) { throw "Could not parse SHA-256 for $($asset.name)." }

  $expected = $match.Value.ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 -Path $archivePath).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { throw "SHA-256 mismatch for $($asset.name). The archive will not be installed." }

  $extractDirectory = Join-Path $tempDirectory "extract"
  Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDirectory -Force
  $binary = Get-ChildItem -Path $extractDirectory -Filter "tunnel-client.exe" -File -Recurse | Select-Object -First 1
  if (-not $binary) { throw "The verified archive did not contain tunnel-client.exe." }

  $destination = Join-Path $toolsDirectory "tunnel-client.exe"
  Copy-Item -LiteralPath $binary.FullName -Destination $destination -Force
  $binaryHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $destination).Hash.ToLowerInvariant()
  $checksumReceipt = $destination + ".sha256"
  [System.IO.File]::WriteAllText($checksumReceipt, $binaryHash + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
  Write-Host "Installed official OpenAI tunnel-client $($release.tag_name) to $destination"
  Write-Host "Installed binary SHA-256: $binaryHash"
  Write-Host "Next: run .\tools\tunnel-client.exe help quickstart"
}
finally {
  Remove-Item -LiteralPath $tempDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
