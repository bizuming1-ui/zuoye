<#
.SYNOPSIS
  Pulls Skydive from GitHub (clone or update), builds it when needed and launches the app.

.DESCRIPTION
  One command, any number of runs:
    * first run  -> installs missing prerequisites (Git, Node.js LTS via winget), downloads the repo,
                    installs dependencies, builds, asks for your DeepSeek API key, starts Skydive
    * later runs -> fast-forwards to the newest commit on GitHub, rebuilds only if something changed,
                    and falls back to the installed copy when GitHub is unreachable
  Skydive listens on 127.0.0.1 only and opens in its own app-style window (Edge / Chrome).
  Press Ctrl+C in this console (or close it) to shut Skydive down.

  The repository may keep the app at its root OR inside one sub-folder - the launcher finds package.json itself.

.PARAMETER Repo
  Git URL of the repository. Defaults to $env:SKYDIVE_REPO, otherwise the URL in the param block below.
.PARAMETER Branch
  Branch, tag or full (40-character) commit SHA to track (default: main). Use a tag or SHA to pin a version.
.PARAMETER InstallDir
  Where the code lives (default: %LOCALAPPDATA%\Skydive).
.PARAMETER Port
  Local port (default: 3777).
.PARAMETER SkipUpdate
  Do not contact GitHub; launch the version that is already installed.
.PARAMETER ForceRebuild
  Reinstall dependencies and rebuild even if nothing changed.
.PARAMETER NoBrowser
  Do not open a window; just run the server.
.PARAMETER ResetKey
  Ask for the DeepSeek API key again.
.PARAMETER CreateShortcut
  Create a "Skydive" shortcut on the Desktop that runs this launcher.

.EXAMPLE
  # one-liner (PowerShell 7):
  pwsh -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/bizuming1-ui/zuoye/main/Start-Skydive.ps1)))"
.EXAMPLE
  .\Start-Skydive.ps1 -CreateShortcut -Port 3888
#>
[CmdletBinding()]
param(
    [string]$Repo = $(if ($env:SKYDIVE_REPO) { $env:SKYDIVE_REPO } else { 'https://github.com/bizuming1-ui/zuoye.git' }),
    [string]$Branch = $(if ($env:SKYDIVE_BRANCH) { $env:SKYDIVE_BRANCH } else { 'main' }),
    [string]$InstallDir = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Skydive'),
    [int]$Port = 3777,
    [switch]$SkipUpdate,
    [switch]$ForceRebuild,
    [switch]$NoBrowser,
    [switch]$ResetKey,
    [switch]$CreateShortcut
)

if ($PSVersionTable.PSVersion.Major -lt 7) {
    Write-Host 'PowerShell 7 or newer is required.  Install it with:  winget install Microsoft.PowerShell' -ForegroundColor Red
    Write-Host 'Then start it with "pwsh" (not "powershell") and run this command again.' -ForegroundColor Red
    return
}

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Url = "http://127.0.0.1:$Port"
$onWindows = [bool]$IsWindows

function Write-Step([string]$Message) { Write-Host "`n> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "  [ok] $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message){ Write-Host "  [!] $Message" -ForegroundColor Yellow }

function Invoke-Native {
    param([Parameter(Mandatory)][scriptblock]$Command, [Parameter(Mandatory)][string]$What)
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)." }
}

function Update-SessionPath {
    if (-not $onWindows) { return }
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = (@($machine, $user, $env:Path) | Where-Object { $_ }) -join [IO.Path]::PathSeparator
}

function Test-Command([string]$Name) { [bool](Get-Command $Name -ErrorAction SilentlyContinue) }

function Install-WithWinget([string]$Id, [string]$Label) {
    if (-not (Test-Command 'winget')) {
        throw "$Label is required but winget is not available. Install $Label manually, open a NEW terminal and run this command again."
    }
    Write-Host "  Installing $Label with winget (a UAC prompt may appear)..."
    winget install --id $Id -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
    Update-SessionPath
}

function Get-NodeVersion {
    if (-not (Test-Command 'node')) { return [version]'0.0' }
    try { return [version](((& node --version) -replace '^v', '').Trim()) } catch { return [version]'0.0' }
}
# Next.js 16 needs Node >= 20.9
function Test-NodeOk { (Get-NodeVersion) -ge [version]'20.9' }

function Test-Health {
    try {
        $r = Invoke-RestMethod -Uri "$Url/api/health" -TimeoutSec 2
        return [bool]$r.ok
    } catch { return $false }
}

function Get-FileSha([string]$Path) {
    if (Test-Path $Path) { return (Get-FileHash -Algorithm SHA1 -Path $Path).Hash }
    return ''
}

# The app may live at the repo root or in a single sub-folder (e.g. "deepseek-computer-use-system").
function Find-AppDir([string]$Root) {
    if (Test-Path (Join-Path $Root 'package.json')) { return $Root }
    foreach ($d in Get-ChildItem -Path $Root -Directory -ErrorAction SilentlyContinue) {
        if ($d.Name -in '.git', 'node_modules', '.github') { continue }
        $pj = Join-Path $d.FullName 'package.json'
        if ((Test-Path $pj) -and ((Get-Content $pj -Raw) -match '"next"')) { return $d.FullName }
    }
    return $null
}

Write-Host ''
Write-Host '  +------------------------------+' -ForegroundColor DarkGray
Write-Host '  |   Skydive - computer use     |' -ForegroundColor White
Write-Host '  +------------------------------+' -ForegroundColor DarkGray

# ───────────── 1. prerequisites ─────────────
Write-Step 'Checking prerequisites'
if (-not (Test-Command 'git')) { Install-WithWinget 'Git.Git' 'Git' }
if (-not (Test-Command 'git')) { throw 'Git is still not available. Open a NEW terminal and run the command again.' }
Write-Ok ((& git --version))

if (-not (Test-NodeOk)) { Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js LTS' }
if (-not (Test-NodeOk)) { throw 'Node.js 20.9 or newer is required. Open a NEW terminal after installing it and run the command again.' }
Write-Ok "Node.js $(& node --version)"

# ───────────── 2. pull from GitHub ─────────────
$isRepo = Test-Path (Join-Path $InstallDir '.git')
if (-not $isRepo -or -not $SkipUpdate) {
    Write-Step "Getting Skydive from GitHub ($Branch)"
    try {
        if (-not $isRepo) {
            New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
            Invoke-Native { git -C $InstallDir init --quiet } 'git init'
            Invoke-Native { git -C $InstallDir remote add origin $Repo } 'git remote add'
        } else {
            Invoke-Native { git -C $InstallDir remote set-url origin $Repo } 'git remote set-url'
        }
        Invoke-Native { git -C $InstallDir fetch --quiet --depth 1 origin $Branch } 'git fetch'
        Invoke-Native { git -C $InstallDir checkout --quiet --force --detach FETCH_HEAD } 'git checkout'
    } catch {
        if (-not $isRepo) { throw }
        Write-Warn2 "Could not update from GitHub ($($_.Exception.Message)). Using the installed version."
    }
}
if (-not (Test-Path (Join-Path $InstallDir '.git'))) { throw "No Skydive installation found in $InstallDir." }
$commit = (& git -C $InstallDir rev-parse --short HEAD).Trim()
$AppDir = Find-AppDir $InstallDir
if (-not $AppDir) { throw "package.json not found in $InstallDir (or one level below). Is -Repo '$Repo' the Skydive repository?" }
Set-Location $AppDir
Write-Ok "At commit $commit  ($AppDir)"

# ───────────── 3. dependencies + build ─────────────
$env:SKYDIVE_STRICT_LOCAL = '1'
$env:SKYDIVE_DATA_DIR = Join-Path $InstallDir 'data'
$env:NEXT_TELEMETRY_DISABLED = '1'
$logDir = Join-Path $env:SKYDIVE_DATA_DIR 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$stamp = Join-Path $InstallDir '.skydive-build'
$lockSha = (Get-FileSha (Join-Path $AppDir 'package-lock.json')) + (Get-FileSha (Join-Path $AppDir 'package.json'))
$state = $null
if (Test-Path $stamp) { try { $state = Get-Content $stamp -Raw | ConvertFrom-Json } catch { $state = $null } }

$needInstall = $ForceRebuild -or -not (Test-Path (Join-Path $AppDir 'node_modules')) -or -not $state -or $state.deps -ne $lockSha -or $state.appDir -ne $AppDir
$needBuild = $needInstall -or -not (Test-Path (Join-Path $AppDir '.next/BUILD_ID')) -or $state.commit -ne $commit

# A server from an earlier run may still be up. Never rebuild underneath it (Windows locks
# the files and the open app would break): stop it first, or keep using it as it is.
$pidFile = Join-Path $env:SKYDIVE_DATA_DIR 'server.pid'
if ($needBuild -and (Test-Health)) {
    Write-Step 'Stopping the previous Skydive server to apply the update'
    $oldPid = 0
    if (Test-Path $pidFile) { $oldPid = [int]((Get-Content $pidFile -Raw).Trim()) }
    elseif ($onWindows) { $oldPid = [int](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess) }
    $old = if ($oldPid) { Get-Process -Id $oldPid -ErrorAction SilentlyContinue }
    if ($old -and $old.ProcessName -match 'node|next') {
        Stop-Process -Id $old.Id -Force
        Start-Sleep -Seconds 2
    }
    if (Test-Health) {
        Write-Warn2 'The old server is still running - keeping it. Close it and run again to update.'
        $needInstall = $false
        $needBuild = $false
    }
}

if ($needInstall) {
    Write-Step 'Installing dependencies (first run takes a minute or two)'
    if (Test-Path (Join-Path $AppDir 'package-lock.json')) {
        # --include=dev: the build tools are devDependencies, even if NODE_ENV=production is set.
        Invoke-Native { npm ci --include=dev --no-audit --no-fund } 'npm ci'
    } else {
        Invoke-Native { npm install --include=dev --no-audit --no-fund } 'npm install'
    }
    Write-Ok 'Dependencies ready'
    # npm may have just created/updated package-lock.json - hash it again so the next run is a no-op.
    $lockSha = (Get-FileSha (Join-Path $AppDir 'package-lock.json')) + (Get-FileSha (Join-Path $AppDir 'package.json'))
}
if ($needBuild) {
    Write-Step 'Building Skydive'
    Invoke-Native { npm run build } 'npm run build'
    @{ commit = $commit; deps = $lockSha; appDir = $AppDir } | ConvertTo-Json | Set-Content -Path $stamp -Encoding utf8
    Write-Ok 'Build complete'
} else {
    Write-Ok 'Already built - nothing to do'
}

# ───────────── 4. API key ─────────────
# Stored in <InstallDir>\.env.local (git-ignored, stays on this PC) and handed to the server as an env var.
$envFile = Join-Path $InstallDir '.env.local'
function Get-SavedKey {
    if (-not (Test-Path $envFile)) { return '' }
    $m = [regex]::Match((Get-Content $envFile -Raw), '(?m)^DEEPSEEK_API_KEY=(\S+)')
    if ($m.Success) { return $m.Groups[1].Value } else { return '' }
}
if ($ResetKey -or (-not (Get-SavedKey) -and -not $env:DEEPSEEK_API_KEY)) {
    Write-Step 'DeepSeek API key'
    Write-Host '  Get one at https://platform.deepseek.com/api_keys' -ForegroundColor DarkGray
    $secure = Read-Host '  Paste your key (or press Enter to add it later inside the app)' -AsSecureString
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    if ($plain) {
        $lines = @()
        if (Test-Path $envFile) { $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^DEEPSEEK_API_KEY=' }) }
        $lines += "DEEPSEEK_API_KEY=$($plain.Trim())"
        Set-Content -Path $envFile -Value $lines -Encoding utf8
        Write-Ok "Saved to $envFile (stays on this PC)"
        $env:DEEPSEEK_API_KEY = $plain.Trim()
    }
}
if (-not $env:DEEPSEEK_API_KEY) {
    $savedKey = Get-SavedKey
    if ($savedKey) { $env:DEEPSEEK_API_KEY = $savedKey }
}

# ───────────── 5. shortcut (optional) ─────────────
if ($CreateShortcut -and $onWindows) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnk = Join-Path $desktop 'Skydive.lnk'
    $local = Join-Path $AppDir 'Start-Skydive.ps1'
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnk)
    $sc.TargetPath = (Get-Process -Id $PID).Path
    $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$local`" -Repo `"$Repo`" -Branch `"$Branch`" -Port $Port"
    $sc.WorkingDirectory = $AppDir
    $sc.Description = 'Launch Skydive'
    $sc.Save()
    Write-Ok "Desktop shortcut created: $lnk"
}

# ───────────── 6. launch ─────────────
Write-Step 'Starting Skydive'
$server = $null
if (Test-Health) {
    Write-Ok "Skydive is already running on $Url"
} else {
    $listening = $false
    if ($onWindows) {
        try { $listening = [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) } catch { }
    }
    if ($listening) { throw "Port $Port is used by another program. Re-run with -Port <number>." }

    $nextBin = Join-Path $AppDir 'node_modules/next/dist/bin/next'
    $out = Join-Path $logDir 'server.log'
    $err = Join-Path $logDir 'server.err.log'
    $previousNodeEnv = $env:NODE_ENV
    $env:NODE_ENV = 'production'
    $spawn = @{
        FilePath               = (Get-Command node).Source
        ArgumentList           = @("`"$nextBin`"", 'start', '-H', '127.0.0.1', '-p', $Port)
        WorkingDirectory       = $AppDir
        PassThru               = $true
        RedirectStandardOutput = $out
        RedirectStandardError  = $err
    }
    # Share this console, so closing the window (or Ctrl+C) really stops the server.
    if ($onWindows) { $spawn.NoNewWindow = $true }
    $server = Start-Process @spawn
    $env:NODE_ENV = $previousNodeEnv   # do not leak into the caller's session
    Set-Content -Path $pidFile -Value $server.Id

    $deadline = (Get-Date).AddSeconds(90)
    while (-not (Test-Health)) {
        if ($server.HasExited) { throw "Skydive exited unexpectedly. See $err" }
        if ((Get-Date) -gt $deadline) { throw "Skydive did not become ready in time. See $err" }
        Start-Sleep -Milliseconds 400
    }
    Write-Ok "Running on $Url (logs: $logDir)"
}

if (-not $NoBrowser) {
    $candidates = @(
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    ) | Where-Object { $_ -and (Test-Path $_) }
    $profileDir = Join-Path $env:SKYDIVE_DATA_DIR 'browser-profile'
    if ($onWindows -and $candidates) {
        Start-Process -FilePath $candidates[0] -ArgumentList @("--app=$Url", '--window-size=1320,880', "--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check')
    } else {
        Start-Process $Url
    }
}

if ($server) {
    Write-Host "`n  Skydive is running at $Url - keep this window open, press Ctrl+C to quit.`n" -ForegroundColor White
    try {
        while (-not $server.HasExited) { Start-Sleep -Seconds 1 }
        Write-Warn2 "The server stopped (exit code $($server.ExitCode)). See $logDir"
    } finally {
        if (-not $server.HasExited) {
            if ($onWindows) { & taskkill /PID $server.Id /T /F 2>&1 | Out-Null } else { Stop-Process -Id $server.Id -Force }
            Write-Host '  Skydive stopped.' -ForegroundColor DarkGray
        }
    }
} else {
    Write-Host "`n  Skydive was already running - nothing more to do.`n" -ForegroundColor DarkGray
}
