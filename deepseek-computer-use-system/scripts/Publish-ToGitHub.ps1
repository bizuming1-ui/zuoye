#Requires -Version 7.0
<#
.SYNOPSIS
  One-shot helper that publishes this project to a new GitHub repository.

.DESCRIPTION
  1. initialises git (branch "main") and makes the first commit
  2. creates the GitHub repository with the GitHub CLI (gh) and pushes
  3. writes your real repository URL into Start-Skydive.ps1 and README.md, commits and pushes again
  After it finishes, anybody (you) can run Start-Skydive.ps1 on any Windows PC.

  Prerequisites: Git, GitHub CLI (winget install GitHub.cli) and `gh auth login` done once.

.EXAMPLE
  .\scripts\Publish-ToGitHub.ps1 -Name skydive -Visibility private
#>
[CmdletBinding()]
param(
    [string]$Name = 'skydive',
    [ValidateSet('public', 'private')][string]$Visibility = 'private',
    [string]$Description = 'Skydive – an autonomous computer-use agent powered by DeepSeek'
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Need([string]$cmd, [string]$hint) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "'$cmd' not found. $hint" }
}
Need git 'Install it: winget install Git.Git'
Need gh  'Install it: winget install GitHub.cli   then run: gh auth login'

& gh auth status *> $null
if ($LASTEXITCODE -ne 0) { throw 'You are not logged in to GitHub. Run: gh auth login' }

if (-not (Test-Path .git)) {
    git init -b main | Out-Null
    Write-Host '✓ git repository initialised' -ForegroundColor Green
}

# make sure secrets and local state never get committed
foreach ($p in '.env', '.env.local', 'data/') {
    if (-not (Select-String -Path .gitignore -Pattern ([regex]::Escape($p)) -Quiet)) { Add-Content .gitignore $p }
}

git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -m 'Initial commit: Skydive computer-use agent' | Out-Null }

$hasRemote = (git remote) -contains 'origin'
if (-not $hasRemote) {
    gh repo create $Name "--$Visibility" --description $Description --source . --remote origin --push
    if ($LASTEXITCODE -ne 0) { throw 'gh repo create failed.' }
} else {
    git push -u origin main
}

$url = (git remote get-url origin).Trim()
if ($url -notmatch '\.git$') { $url = "$url.git" }
$https = $url -replace '^git@github\.com:', 'https://github.com/'

foreach ($f in 'Start-Skydive.ps1', 'README.md') {
    $text = Get-Content $f -Raw
    $new = $text -replace 'https://github\.com/YOUR-USER/skydive\.git', $https
    $slug = ($https -replace '^https://github\.com/', '') -replace '\.git$', ''
    $new = $new -replace 'YOUR-USER/skydive', $slug
    if ($new -ne $text) { Set-Content -Path $f -Value $new -Encoding utf8 -NoNewline }
}
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    git commit -m 'chore: point launcher and docs at the real repository' | Out-Null
    git push
}

Write-Host "`n🎉 Published: $($https -replace '\.git$','')" -ForegroundColor Green
Write-Host "Run it anywhere with:`n  pwsh -NoProfile -ExecutionPolicy Bypass -File .\Start-Skydive.ps1`n"
