<#
.SYNOPSIS
  Grow Codes CLI installer for Windows.

.DESCRIPTION
  irm https://downloads.grow.codes/cli/install.ps1 | iex

  Downloads the npm package tarball of a release, verifies its SHA-256
  against the release's SHA256SUMS, installs it with npm into a per-user
  prefix (no admin rights) and adds that prefix to the user PATH.

  Release layout: $Base/latest.txt, $Base/<version>/grow-codes-cli-<version>.tgz
  and $Base/<version>/SHA256SUMS. When downloads.grow.codes cannot be reached,
  the same files are taken from the GitHub release v<version> of
  grow-codes-packages/growcodes-cli (only with the default host). The checksum
  is always verified; a mismatch never falls back.

  Environment: GROWCODES_VERSION, GROWCODES_DOWNLOAD_BASE, GROWCODES_PREFIX
  (default %LOCALAPPDATA%\growcodes), GROWCODES_NO_FALLBACK=1 (never use
  GitHub Releases).
#>
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Fail([string]$Message) {
  Write-Error "growcodes-install: error: $Message"
  exit 1
}

function Get-File([string]$Url, [string]$Dest) {
  if ($Url.StartsWith('file:')) {
    Copy-Item -LiteralPath ([Uri]$Url).LocalPath -Destination $Dest
  } else {
    Invoke-WebRequest -Uri $Url -OutFile $Dest -UseBasicParsing
  }
}

$DefaultBase = 'https://downloads.grow.codes/cli'
$GitHubReleases = 'https://github.com/grow-codes-packages/growcodes-cli/releases'
$Base = if ($env:GROWCODES_DOWNLOAD_BASE) { $env:GROWCODES_DOWNLOAD_BASE } else { $DefaultBase }
$Fallback = ($Base -eq $DefaultBase) -and ($env:GROWCODES_NO_FALLBACK -ne '1')
$Prefix = if ($env:GROWCODES_PREFIX) { $env:GROWCODES_PREFIX } else { Join-Path $env:LOCALAPPDATA 'growcodes' }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js 22 or newer is required (https://nodejs.org)' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail 'npm is required' }
$NodeMajor = [int](& node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 22) { Fail "Node.js 22 or newer is required (found $(& node --version))" }

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("growcodes-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Tmp | Out-Null
try {
  $Source = 'base'
  $Version = $env:GROWCODES_VERSION
  if (-not $Version) {
    $Latest = Join-Path $Tmp 'latest.txt'
    try { Get-File "$Base/latest.txt" $Latest }
    catch {
      if (-not $Fallback) { Fail "no growcodes release is published at $Base yet (could not read $Base/latest.txt); try again later or set GROWCODES_VERSION" }
      try { Get-File "$GitHubReleases/latest/download/latest.txt" $Latest }
      catch { Fail "no growcodes release is published at $Base yet (could not read $Base/latest.txt); try again later or set GROWCODES_VERSION" }
      Write-Host "growcodes-install: $Base is not reachable; using GitHub Releases"
      $Source = 'github'
    }
    $Version = (Get-Content -Raw $Latest).Trim()
  }
  $Version = $Version.TrimStart('v')
  if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$') { Fail "invalid version '$Version'" }

  $File = "grow-codes-cli-$Version.tgz"
  $Tarball = Join-Path $Tmp $File
  $Sums = Join-Path $Tmp 'SHA256SUMS'
  Write-Host "growcodes-install: downloading growcodes $Version"
  $Urls = @{
    base   = @("$Base/$Version/$File", "$Base/$Version/SHA256SUMS")
    github = @("$GitHubReleases/download/v$Version/$File", "$GitHubReleases/download/v$Version/SHA256SUMS")
  }
  try {
    Get-File $Urls[$Source][0] $Tarball
    Get-File $Urls[$Source][1] $Sums
  } catch {
    if ($Source -ne 'base' -or -not $Fallback) { Fail "download failed: $($Urls[$Source][0]) ($($_.Exception.Message))" }
    Write-Host "growcodes-install: download from $Base failed; trying GitHub Releases"
    try {
      Get-File $Urls['github'][0] $Tarball
      Get-File $Urls['github'][1] $Sums
    } catch { Fail "download failed: $($Urls['github'][0]) ($($_.Exception.Message))" }
  }

  $Expected = $null
  foreach ($Line in Get-Content $Sums) {
    $Parts = $Line -split '\s+', 2
    if ($Parts.Count -eq 2 -and ($Parts[1].TrimStart('*') -eq $File)) { $Expected = $Parts[0].ToLowerInvariant() }
  }
  if (-not $Expected) { Fail "$File is not listed in SHA256SUMS" }
  $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Tarball).Hash.ToLowerInvariant()
  if ($Expected -ne $Actual) { Fail "checksum mismatch for $File (expected $Expected, got $Actual)" }
  Write-Host 'growcodes-install: checksum verified'

  New-Item -ItemType Directory -Force -Path $Prefix | Out-Null
  & npm install --global --prefix $Prefix --ignore-scripts --no-audit --no-fund --loglevel=error $Tarball
  if ($LASTEXITCODE -ne 0) { Fail 'npm install failed' }

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not $UserPath) { $UserPath = '' }
  if (($UserPath -split ';') -notcontains $Prefix) {
    [Environment]::SetEnvironmentVariable('Path', ($UserPath.TrimEnd(';') + ';' + $Prefix).TrimStart(';'), 'User')
    Write-Host "growcodes-install: added $Prefix to your user PATH (open a new terminal)"
  }
  $env:Path = "$Prefix;$env:Path"
  & (Join-Path $Prefix 'growcodes.cmd') --version | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail 'installed binary does not run' }
  Write-Host "growcodes-install: installed growcodes $Version to $Prefix"
  Write-Host 'growcodes-install: next: growcodes setup (connects Claude, Codex or Antigravity; add --dry-run to preview)'
} finally {
  Remove-Item -Recurse -Force -LiteralPath $Tmp -ErrorAction SilentlyContinue
}
