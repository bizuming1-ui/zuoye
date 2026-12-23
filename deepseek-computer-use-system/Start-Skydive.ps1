#Requires -Version 7.0
<#
.SYNOPSIS
  Pulls Skydive from GitHub (clone or update), builds it when needed and launches the app.

.DESCRIPTION
  Run it as often as you like:
    * first run  -> installs missing prerequisites (Git, Node.js LTS via winget), clones the repo,
                    installs dependencies, builds, asks for your DeepSeek API key, starts Skydive
    * later runs -> fast-forwards to the newest commit on GitHub, rebuilds only if something changed
  Skydive is started on 127.0.0.1 only and opened in its own app-style window (Edge / Chrome).
  Press Ctrl+C in this console (or close it) to shut Skydive down.

.PARAMETER Repo
  Git URL of your Skydive repository. Defaults to $env:SKYDIVE_REPO, otherwise the URL below.
.PARAMETER Branch
  Branch to track (default: main).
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
  pwsh -NoProfile -ExecutionPolicy Bypass -File .\Start-Skydive.ps1
.EXAMPLE
  .\Start-Skydive.ps1 -Repo https://github.com/alice/skydive.git -CreateShortcut
#>
[CmdletBinding()]
param(
    [string]$Repo = $(if ($env:SKYDIVE_REPO) { $env:SKYDIVE_REPO } else { 'https://github.com/YOUR-USER/skydive.git' }),
    [string]$Branch = 'main',
    [string]$InstallDir = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Skydive'),
    [int]$Port = 3777,
    [switch]$SkipUpdate,
    [switch]$ForceRebuild,
    [switch]$NoBrowser,
    [switch]$ResetKey,
    [switch]$CreateShortcut
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Url = "http://127.0.0.1:$Port"

function Write-Step([string]$Message) { Write-Host "`n▸ $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "  ✓ $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message){ Write-Host "  ! $Message" -ForegroundColor Yellow }

function Invoke-Native {
    param([Parameter(Mandatory)][scriptblock]$Command, [Parameter(Mandatory)][string]$What)
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)." }
}

function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = (@($machine, $user) | Where-Object { $_ }) -join [IO.Path]::PathSeparator
}

function Test-Command([string]$Name) { [bool](Get-Command $Name -ErrorAction SilentlyContinue) }

function Install-WithWinget([string]$Id, [string]$Label) {
    if (-not (Test-Command 'winget')) {
        throw "$Label is required but winget is not available. Please install $Label manually and run this script again."
    }
    Write-Host "  Installing $Label with winget…"
    winget install --id $Id -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
    Update-SessionPath
}

function Get-NodeMajor {
    if (-not (Test-Command 'node')) { return 0 }
    $v = (& node --version) -replace '^v', ''
    return [int]($v.Split('.')[0])
}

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

Write-Host ''
Write-Host '  ┌──────────────────────────────┐' -ForegroundColor DarkGray
Write-Host '  │   Skydive · computer use     │' -ForegroundColor White
Write-Host '  └──────────────────────────────┘' -ForegroundColor DarkGray

# ───────────────────────── 1. prerequisites ─────────────────────────
Write-Step 'Checking prerequisites'
if (-not (Test-Command 'git')) { Install-WithWinget 'Git.Git' 'Git' }
if (-not (Test-Command 'git')) { throw 'Git is still not available. Open a new terminal and retry.' }
Write-Ok ((& git --version))

if ((Get-NodeMajor) -lt 20) { Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js LTS' }
if ((Get-NodeMajor) -lt 20) { throw 'Node.js 20 or newer is required. Open a new terminal after installing it and retry.' }
Write-Ok "Node.js $(& node --version)"

# ───────────────────────── 2. pull from GitHub ─────────────────────────
$isRepo = Test-Path (Join-Path $InstallDir '.git')
if (-not $isRepo -or -not $SkipUpdate) {
    Write-Step "Getting the latest Skydive from GitHub ($Branch)"
    if ($Repo -match 'YOUR-USER') {
        throw "Set your repository first: run with -Repo https://github.com/<you>/skydive.git (or set `$env:SKYDIVE_REPO, or edit the default at the top of this script)."
    }
    if ($isRepo) {
        Invoke-Native { git -C $InstallDir remote set-url origin $Repo } 'git remote'
        Invoke-Native { git -C $InstallDir fetch --depth 1 origin $Branch } 'git fetch'
        Invoke-Native { git -C $InstallDir reset --hard FETCH_HEAD } 'git reset'
    } else {
        New-Item -ItemType Directory -Force -Path (Split-Path $InstallDir -Parent) | Out-Null
        Invoke-Native { git clone --depth 1 --branch $Branch $Repo $InstallDir } 'git clone'
    }
}
if (-not (Test-Path (Join-Path $InstallDir 'package.json'))) { throw "No Skydive installation found in $InstallDir." }
Set-Location $InstallDir
$commit = (& git rev-parse --short HEAD).Trim()
Write-Ok "At commit $commit"

# ───────────────────────── 3. dependencies + build ─────────────────────────
$env:SKYDIVE_STRICT_LOCAL = '1'
$env:SKYDIVE_DATA_DIR = Join-Path $InstallDir 'data'
$env:NEXT_TELEMETRY_DISABLED = '1'
New-Item -ItemType Directory -Force -Path $env:SKYDIVE_DATA_DIR | Out-Null
$logDir = Join-Path $env:SKYDIVE_DATA_DIR 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$stamp = Join-Path $InstallDir '.skydive-build'
$lockSha = (Get-FileSha (Join-Path $InstallDir 'package-lock.json')) + (Get-FileSha (Join-Path $InstallDir 'package.json'))
$state = if (Test-Path $stamp) { Get-Content $stamp -Raw | ConvertFrom-Json } else { $null }

$needInstall = $ForceRebuild -or -not (Test-Path (Join-Path $InstallDir 'node_modules')) -or -not $state -or $state.deps -ne $lockSha
$needBuild = $needInstall -or -not (Test-Path (Join-Path $InstallDir '.next/BUILD_ID')) -or $state.commit -ne $commit

if ($needInstall) {
    Write-Step 'Installing dependencies (first run takes a minute)'
    if (Test-Path (Join-Path $InstallDir 'package-lock.json')) {
        Invoke-Native { npm ci --no-audit --no-fund } 'npm ci'
    } else {
        Invoke-Native { npm install --no-audit --no-fund } 'npm install'
    }
    Write-Ok 'Dependencies ready'
}
if ($needBuild) {
    Write-Step 'Building Skydive'
    Invoke-Native { npm run build } 'npm run build'
    @{ commit = $commit; deps = $lockSha } | ConvertTo-Json | Set-Content -Path $stamp -Encoding utf8
    Write-Ok 'Build complete'
} else {
    Write-Ok 'Already built – nothing to do'
}

# ───────────────────────── 4. API key ─────────────────────────
$envFile = Join-Path $InstallDir '.env.local'
$hasKey = (Test-Path $envFile) -and ((Get-Content $envFile -Raw) -match '(?m)^DEEPSEEK_API_KEY=\S+')
if ($ResetKey -or (-not $hasKey -and -not $env:DEEPSEEK_API_KEY)) {
    Write-Step 'DeepSeek API key'
    Write-Host '  Get one at https://platform.deepseek.com/api_keys' -ForegroundColor DarkGray
    $secure = Read-Host '  Paste your key (or press Enter to add it later inside the app)' -AsSecureString
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    if ($plain) {
        $lines = @()
        if (Test-Path $envFile) { $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^DEEPSEEK_API_KEY=' }) }
        $lines += "DEEPSEEK_API_KEY=$($plain.Trim())"
        Set-Content -Path $envFile -Value $lines -Encoding utf8
        Write-Ok 'Saved to .env.local (stays on this PC)'
        $needRestart = $true
    }
}

# ───────────────────────── 5. shortcut (optional) ─────────────────────────
if ($CreateShortcut -and $IsWindows) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnk = Join-Path $desktop 'Skydive.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnk)
    $sc.TargetPath = (Get-Process -Id $PID).Path
    $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $InstallDir 'Start-Skydive.ps1')`" -Repo `"$Repo`" -Branch $Branch -Port $Port"
    $sc.WorkingDirectory = $InstallDir
    $sc.Description = 'Launch Skydive'
    $sc.Save()
    Write-Ok "Desktop shortcut created: $lnk"
}

# ───────────────────────── 6. launch ─────────────────────────
Write-Step 'Starting Skydive'
$server = $null
if (Test-Health) {
    Write-Ok "Skydive is already running on $Url"
} else {
    $listening = $false
    try { $listening = [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) } catch { }
    if ($listening) { throw "Port $Port is used by another program. Re-run with -Port <number>." }

    $nextBin = Join-Path $InstallDir 'node_modules/next/dist/bin/next'
    $out = Join-Path $logDir 'server.log'
    $err = Join-Path $logDir 'server.err.log'
    $env:NODE_ENV = 'production'
    $server = Start-Process -FilePath (Get-Command node).Source `
        -ArgumentList @("`"$nextBin`"", 'start', '-H', '127.0.0.1', '-p', $Port) `
        -WorkingDirectory $InstallDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $out -RedirectStandardError $err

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
    if ($candidates) {
        Start-Process -FilePath $candidates[0] -ArgumentList @("--app=$Url", '--window-size=1320,880', "--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check')
    } else {
        Start-Process $Url
    }
}

if ($server) {
    Write-Host "`n  Skydive is running. Keep this window open – press Ctrl+C to quit.`n" -ForegroundColor White
    try {
        while (-not $server.HasExited) { Start-Sleep -Seconds 1 }
        Write-Warn2 "The server stopped (exit code $($server.ExitCode)). See $logDir"
    } finally {
        if (-not $server.HasExited) {
            if ($IsWindows) { & taskkill /PID $server.Id /T /F 2>&1 | Out-Null } else { Stop-Process -Id $server.Id -Force }
            Write-Host '  Skydive stopped.' -ForegroundColor DarkGray
        }
    }
} else {
    Write-Host "`n  Skydive was already running – nothing more to do.`n" -ForegroundColor DarkGray
}
