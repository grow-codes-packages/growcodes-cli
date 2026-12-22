<#
.SYNOPSIS
  Grow Codes CLI installer for Windows.

.DESCRIPTION
  irm https://downloads.grow.codes/cli/install.ps1 | iex

  Install and connect an AI app in one line (claude, codex, antigravity,
  opencode, copilot, windsurf, pi, kilo, cline, roo or auto = every app found
  on this computer):

  $env:GROWCODES_SETUP='antigravity'; $env:GROWCODES_MCP_URL='https://mcp.grc1.dev/mcp'; $env:GROWCODES_API_URL='https://api.grc1.dev'; irm https://downloads.grow.codes/cli/install.ps1 | iex

  Downloads the npm package tarball of a release, verifies its SHA-256
  against the release's SHA256SUMS, installs it with npm into a per-user
  prefix (no admin rights) and adds that prefix to the user PATH.

  Node.js 22 or newer is used when it is installed. Otherwise the official
  Node.js 22 LTS zip for this computer (win-x64 or win-arm64) is downloaded
  from nodejs.org, checked against its SHASUMS256.txt and unpacked into
  <prefix>\node, only for growcodes (nothing else on the system changes);
  the `growcodes` command then runs with that Node.js, so it does not need to
  be on PATH.

  Release layout: $Base/latest.txt, $Base/<version>/grow-codes-cli-<version>.tgz
  and $Base/<version>/SHA256SUMS. When downloads.grow.codes cannot be reached,
  the same files are taken from the GitHub release v<version> of
  grow-codes-packages/growcodes-cli (only with the default host). The checksum
  is always verified; a mismatch never falls back.

  Environment:
    GROWCODES_SETUP          after installing, run `growcodes setup --client <value> --yes`;
                             one of claude, codex, antigravity, opencode, copilot, windsurf,
                             pi, kilo, cline, roo, auto (default: not run)
    GROWCODES_API_URL        Grow API URL used by setup (default: the CLI's default)
    GROWCODES_MCP_URL        Grow MCP URL used by setup (default: the CLI's default)
    GROWCODES_VERSION        version to install (default: latest)
    GROWCODES_DOWNLOAD_BASE  release host (default: https://downloads.grow.codes/cli)
    GROWCODES_PREFIX         install prefix (default: %LOCALAPPDATA%\growcodes)
    GROWCODES_NO_FALLBACK    set to 1 to never use GitHub Releases
    GROWCODES_NODE_DIST      where to get Node.js when it is missing or older than 22
                             (default: https://nodejs.org/dist/latest-v22.x)
#>
# Everything runs in a script block so that `irm | iex` does not leave this
# script's variables, functions or settings behind in your PowerShell session.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes downloads very slow
  Set-StrictMode -Version 3.0
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $DefaultBase = 'https://downloads.grow.codes/cli'
  $GitHubReleases = 'https://github.com/grow-codes-packages/growcodes-cli/releases'
  $DefaultNodeDist = 'https://nodejs.org/dist/latest-v22.x'
  $SetupClients = @('claude', 'codex', 'antigravity', 'opencode', 'copilot', 'windsurf', 'pi', 'kilo', 'cline', 'roo', 'auto')

  function Fail([string]$Message) {
    Write-Error "growcodes-install: error: $Message"
    exit 1
  }

  function Say([string]$Message) {
    Write-Host "growcodes-install: $Message"
  }

  function Get-File([string]$Url, [string]$Dest) {
    if ($Url.StartsWith('file:')) {
      Copy-Item -LiteralPath ([Uri]$Url).LocalPath -Destination $Dest
    } else {
      Invoke-WebRequest -Uri $Url -OutFile $Dest -UseBasicParsing
    }
  }

  # Output of `<node> <args>` (trimmed), or $null when it does not run.
  function Invoke-Node([string]$Node, [string[]]$NodeArgs) {
    try {
      $Out = & $Node @NodeArgs
      if ($LASTEXITCODE -eq 0 -and $null -ne $Out) { return ([string]$Out).Trim() }
    } catch {}
    return $null
  }

  # Major version of a node binary, 0 when it does not run.
  function Get-NodeMajor([string]$Node) {
    $Major = Invoke-Node $Node @('-p', "process.versions.node.split('.')[0]")
    if ($Major -match '^[0-9]+$') { return [int]$Major }
    return 0
  }

  # Architecture name used by nodejs.org (x64 or arm64).
  function Get-NodeArch {
    $Arch = $null
    try { $Arch = [string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture } catch {}
    if (-not $Arch) {
      $Arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    }
    switch -Regex ($Arch) {
      '^(X64|AMD64)$' { return 'x64' }
      '^ARM64$' { return 'arm64' }
      default { Fail "no Node.js build for this computer ($Arch); install Node.js 22 or newer yourself (https://nodejs.org) and run this again" }
    }
  }

  function Expand-Zip([string]$Zip, [string]$Dest) {
    try {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $Dest)
    } catch {
      Expand-Archive -LiteralPath $Zip -DestinationPath $Dest -Force
    }
  }

  # Puts Node.js 22 into <prefix>\node (unless it is already there) and returns that folder.
  function Install-PrivateNode([string]$Prefix, [string]$Tmp) {
    $Dist = if ($env:GROWCODES_NODE_DIST) { $env:GROWCODES_NODE_DIST.TrimEnd('/') } else { $DefaultNodeDist }
    $NodeHome = Join-Path $Prefix 'node'
    $NodeExe = Join-Path $NodeHome 'node.exe'
    $Arch = Get-NodeArch
    $Sums = Join-Path $Tmp 'SHASUMS256.txt'
    try { Get-File "$Dist/SHASUMS256.txt" $Sums }
    catch {
      if ((Get-NodeMajor $NodeExe) -ge 22) {
        Say "could not reach $Dist; using the Node.js already in $NodeHome"
        return $NodeHome
      }
      Fail "could not download $Dist/SHASUMS256.txt ($($_.Exception.Message)); install Node.js 22 or newer yourself (https://nodejs.org) and run this again"
    }
    $Pattern = "^node-v22\.[0-9]+\.[0-9]+-win-$Arch\.zip$"
    $NodeFile = $null
    $Expected = $null
    foreach ($Line in Get-Content -LiteralPath $Sums) {
      $Parts = $Line.Trim() -split '\s+', 2
      if ($Parts.Count -eq 2 -and $Parts[1].TrimStart('*') -match $Pattern) {
        $NodeFile = $Parts[1].TrimStart('*')
        $Expected = $Parts[0].ToLowerInvariant()
        break
      }
    }
    if (-not $NodeFile) { Fail "no Node.js 22 build for win-$Arch is listed in $Dist/SHASUMS256.txt" }
    $NodeVersion = $NodeFile -replace '^node-(v[0-9.]+)-.*$', '$1'

    if ((Test-Path -LiteralPath $NodeExe) -and ((Invoke-Node $NodeExe @('--version')) -eq $NodeVersion)) {
      Say "using Node.js $NodeVersion in $NodeHome"
      return $NodeHome
    }

    Say "Node.js 22 or newer was not found; downloading Node.js $NodeVersion for growcodes only (into $NodeHome)"
    $Zip = Join-Path $Tmp $NodeFile
    try { Get-File "$Dist/$NodeFile" $Zip }
    catch { Fail "download failed: $Dist/$NodeFile ($($_.Exception.Message))" }
    $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Zip).Hash.ToLowerInvariant()
    if ($Expected -ne $Actual) { Fail "checksum mismatch for $NodeFile (expected $Expected, got $Actual)" }
    Say 'Node.js checksum verified'

    $Stage = Join-Path $Prefix '.node-new'
    $Old = Join-Path $Prefix '.node-old'
    foreach ($Dir in @($Stage, $Old)) {
      if (Test-Path -LiteralPath $Dir) { Remove-Item -Recurse -Force -LiteralPath $Dir -ErrorAction SilentlyContinue }
    }
    New-Item -ItemType Directory -Force -Path $Stage | Out-Null
    try { Expand-Zip $Zip $Stage }
    catch { Fail "could not unpack $NodeFile ($($_.Exception.Message))" }
    $Unpacked = Join-Path $Stage ($NodeFile -replace '\.zip$', '')
    $NewExe = Join-Path $Unpacked 'node.exe'
    if (-not (Test-Path -LiteralPath $NewExe)) { Fail "$NodeFile does not contain node.exe" }
    if ((Get-NodeMajor $NewExe) -lt 22) {
      Fail 'the downloaded Node.js does not run on this computer; install Node.js 22 or newer yourself (https://nodejs.org) and run this again'
    }
    if (Test-Path -LiteralPath $NodeHome) {
      try { Move-Item -LiteralPath $NodeHome -Destination $Old }
      catch {
        Remove-Item -Recurse -Force -LiteralPath $Stage -ErrorAction SilentlyContinue
        if ((Get-NodeMajor $NodeExe) -ge 22) {
          Write-Warning "growcodes-install: $NodeHome is in use (is growcodes running?); keeping the Node.js that is there"
          return $NodeHome
        }
        Fail "could not replace $NodeHome; close programs that use growcodes and run this again"
      }
    }
    Move-Item -LiteralPath $Unpacked -Destination $NodeHome
    Remove-Item -Recurse -Force -LiteralPath $Stage -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $Old) { Remove-Item -Recurse -Force -LiteralPath $Old -ErrorAction SilentlyContinue }
    return $NodeHome
  }

  function Write-TextFile([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.ASCIIEncoding))
  }

  # growcodes.cmd (and a sh launcher for Git Bash) that run the CLI with <prefix>\node\node.exe.
  # They keep the "%~dp0\node_modules\..." %* form of npm's own shims, so a later
  # `npm install --global` recognises them as this package's and replaces them.
  function Write-PrivateNodeLauncher([string]$Prefix) {
    Write-TextFile (Join-Path $Prefix 'growcodes.cmd') (@(
        '@ECHO off',
        'REM Grow Codes CLI launcher written by install.ps1: runs growcodes with its own Node.js.',
        'SETLOCAL',
        '"%~dp0\node\node.exe" "%~dp0\node_modules\@grow-codes\cli\bin\growcodes.js" %*',
        'EXIT /B %ERRORLEVEL%',
        ''
      ) -join "`r`n")
    Write-TextFile (Join-Path $Prefix 'growcodes') (@(
        '#!/bin/sh',
        '# Grow Codes CLI launcher written by install.ps1: runs growcodes with its own Node.js.',
        'basedir=$(dirname "$(echo "$0" | sed -e ''s,\\,/,g'')")',
        'exec "$basedir/node/node.exe" "$basedir/node_modules/@grow-codes/cli/bin/growcodes.js" "$@"',
        ''
      ) -join "`n")
  }

  $Setup = ([string]$env:GROWCODES_SETUP).Trim().ToLowerInvariant()
  if ($Setup -and ($SetupClients -notcontains $Setup)) {
    Fail "GROWCODES_SETUP must be claude, codex, antigravity, opencode, copilot, windsurf, pi, kilo, cline, roo or auto (got '$env:GROWCODES_SETUP')"
  }

  $Base = if ($env:GROWCODES_DOWNLOAD_BASE) { $env:GROWCODES_DOWNLOAD_BASE } else { $DefaultBase }
  $Fallback = ($Base -eq $DefaultBase) -and ($env:GROWCODES_NO_FALLBACK -ne '1')
  $Prefix = if ($env:GROWCODES_PREFIX) { $env:GROWCODES_PREFIX } else { Join-Path $env:LOCALAPPDATA 'growcodes' }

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
        Say "$Base is not reachable; using GitHub Releases"
        $Source = 'github'
      }
      $Version = (Get-Content -Raw $Latest).Trim()
    }
    $Version = $Version.TrimStart('v')
    if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$') { Fail "invalid version '$Version'" }

    $File = "grow-codes-cli-$Version.tgz"
    $Tarball = Join-Path $Tmp $File
    $Sums = Join-Path $Tmp 'SHA256SUMS'
    Say "downloading growcodes $Version"
    $Urls = @{
      base   = @("$Base/$Version/$File", "$Base/$Version/SHA256SUMS")
      github = @("$GitHubReleases/download/v$Version/$File", "$GitHubReleases/download/v$Version/SHA256SUMS")
    }
    try {
      Get-File $Urls[$Source][0] $Tarball
      Get-File $Urls[$Source][1] $Sums
    } catch {
      if ($Source -ne 'base' -or -not $Fallback) { Fail "download failed: $($Urls[$Source][0]) ($($_.Exception.Message))" }
      Say "download from $Base failed; trying GitHub Releases"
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
    Say 'checksum verified'

    New-Item -ItemType Directory -Force -Path $Prefix | Out-Null

    # Node.js: the one on PATH when it is 22 or newer (with npm), else a private one.
    # npm.cmd, not npm: npm.ps1 is blocked by the default script execution policy.
    $NodeHome = $null
    $SystemNode = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $SystemNpm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($SystemNode -and $SystemNpm -and (Get-NodeMajor $SystemNode.Path) -ge 22) {
      $Npm = $SystemNpm.Path
    } else {
      if ($SystemNode) {
        Say "Node.js $(Invoke-Node $SystemNode.Path @('--version')) is too old or has no npm (growcodes needs 22 or newer)"
      }
      $NodeHome = Install-PrivateNode $Prefix $Tmp
      $Npm = Join-Path $NodeHome 'npm.cmd'
    }

    $SavedPath = $env:Path
    if ($NodeHome) { $env:Path = "$NodeHome;$env:Path" }
    try {
      & $Npm install --global --prefix $Prefix --ignore-scripts --no-audit --no-fund --no-update-notifier --loglevel=error $Tarball
      if ($LASTEXITCODE -ne 0) { Fail 'npm install failed' }
    } finally {
      $env:Path = $SavedPath
    }

    # PowerShell would pick growcodes.ps1 over growcodes.cmd, and .ps1 files are
    # blocked by the default script execution policy: keep only the .cmd.
    Remove-Item -Force -LiteralPath (Join-Path $Prefix 'growcodes.ps1') -ErrorAction SilentlyContinue
    if ($NodeHome) { Write-PrivateNodeLauncher $Prefix }

    $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not $UserPath) { $UserPath = '' }
    if (($UserPath -split ';') -notcontains $Prefix) {
      [Environment]::SetEnvironmentVariable('Path', ($UserPath.TrimEnd(';') + ';' + $Prefix).TrimStart(';'), 'User')
      Say "added $Prefix to your user PATH (open a new terminal)"
    }
    if (($env:Path -split ';') -notcontains $Prefix) { $env:Path = "$Prefix;$env:Path" }
    $Cmd = Join-Path $Prefix 'growcodes.cmd'
    & $Cmd --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail 'installed binary does not run' }
    Say "installed growcodes $Version to $Prefix"

    if ($Setup) {
      Say "connecting ${Setup}: growcodes setup --client $Setup --yes"
      & $Cmd setup --client $Setup --yes
      if ($LASTEXITCODE -ne 0) {
        Fail "growcodes setup --client $Setup failed (see the messages above); fix it and run: growcodes setup --client $Setup"
      }
      Say 'done'
    } else {
      Write-Host 'Next: growcodes setup   (connects your installed AI apps; add --dry-run to preview)'
    }
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $Tmp -ErrorAction SilentlyContinue
  }
}
