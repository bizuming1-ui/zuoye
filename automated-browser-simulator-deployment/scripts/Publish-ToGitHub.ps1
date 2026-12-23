<#
.SYNOPSIS
  Publishes this project folder to GitHub (PowerShell 7).

.DESCRIPTION
  Mode A - existing repository (your case: https://github.com/bizuming1-ui/zuoye):
      .\scripts\Publish-ToGitHub.ps1 -Repo https://github.com/bizuming1-ui/zuoye.git
    Clones the repo into a temp folder (history is kept), replaces its content with this folder
    (the old sub-folder "deepseek-computer-use-system" disappears, the app moves to the repo root),
    commits and pushes to the chosen branch.

  Mode B - brand-new repository (needs GitHub CLI):
      .\scripts\Publish-ToGitHub.ps1 -Name skydive -Visibility public
    Creates the repository with `gh`, pushes, and rewrites the default repo URL inside
    Start-Skydive.ps1 and the READMEs to the new repository.

  node_modules, .next, data, .env* are never copied or committed.

  Prerequisites: Git; for mode B also `winget install GitHub.cli` + `gh auth login`.
  Pushing to an existing repo needs write access (Git Credential Manager opens a browser login the first time).
#>
[CmdletBinding()]
param(
    [string]$Repo,
    [string]$Branch = 'main',
    [string]$Name = 'skydive',
    [ValidateSet('public', 'private')][string]$Visibility = 'public',
    [string]$Message = 'Restructure: app at repo root, one-command launcher',
    [string]$Description = 'Skydive - an autonomous computer-use agent powered by DeepSeek'
)

$ErrorActionPreference = 'Stop'
$src = Split-Path $PSScriptRoot -Parent
Set-Location $src

function Need([string]$cmd, [string]$hint) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "'$cmd' not found. $hint" }
}
function Run([scriptblock]$cmd, [string]$what) { & $cmd; if ($LASTEXITCODE -ne 0) { throw "$what failed." } }
Need git 'Install it: winget install Git.Git'

# Safety net: refuse to continue when secrets would be included.
foreach ($f in '.env', '.env.local') {
    if ((Test-Path $f) -and -not (Select-String -Path .gitignore -Pattern ([regex]::Escape($f)) -Quiet)) {
        throw "$f exists but is not covered by .gitignore."
    }
}

if ($Repo) {
    # ───── Mode A: existing repository ─────
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("skydive-publish-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    Run { git clone $Repo $tmp } 'git clone'
    Push-Location $tmp
    try {
        Run { git checkout $Branch } 'git checkout'
        Get-ChildItem -Force | Where-Object Name -ne '.git' | Remove-Item -Recurse -Force
        if ($IsWindows) {
            robocopy $src $tmp /E /NFL /NDL /NJH /NJS /NP /XD node_modules .next data .git out build /XF .env .env.local '.env.*.local' .skydive-build *.log | Out-Null
            if ($LASTEXITCODE -ge 8) { throw 'robocopy failed.' }
            $global:LASTEXITCODE = 0
        } else {
            Get-ChildItem -Force $src | Where-Object { $_.Name -notin 'node_modules', '.next', 'data', '.git', '.env', '.env.local', '.skydive-build' } |
                Copy-Item -Destination $tmp -Recurse -Force
        }
        Run { git add -A } 'git add'
        git diff --cached --quiet
        if ($LASTEXITCODE -eq 0) { Write-Host 'Nothing to commit - the repository already matches.' -ForegroundColor Yellow }
        else {
            Write-Host "`nFiles that will be committed:" -ForegroundColor Cyan
            git diff --cached --stat | Select-Object -Last 15
            Run { git commit -m $Message } 'git commit'
            Run { git push origin $Branch } 'git push'
        }
        $slug = ($Repo -replace '^https://github\.com/', '') -replace '\.git$', ''
    } finally {
        Pop-Location
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
} else {
    # ───── Mode B: new repository ─────
    Need gh 'Install it: winget install GitHub.cli   then run: gh auth login'
    & gh auth status *> $null
    if ($LASTEXITCODE -ne 0) { throw 'You are not logged in to GitHub. Run: gh auth login' }

    if (-not (Test-Path .git)) { Run { git init -b main } 'git init' }
    git add -A
    git diff --cached --quiet
    if ($LASTEXITCODE -ne 0) { Run { git commit -m 'Initial commit: Skydive computer-use agent' } 'git commit' }

    if (-not ((git remote) -contains 'origin')) {
        Run { gh repo create $Name "--$Visibility" --description $Description --source . --remote origin --push } 'gh repo create'
    } else {
        Run { git push -u origin main } 'git push'
    }
    $url = (git remote get-url origin).Trim()
    $https = ($url -replace '^git@github\.com:', 'https://github.com/')
    if ($https -notmatch '\.git$') { $https = "$https.git" }
    $slug = ($https -replace '^https://github\.com/', '') -replace '\.git$', ''

    $changed = $false
    foreach ($f in 'Start-Skydive.ps1', 'README.md', 'README.zh-CN.md') {
        if (-not (Test-Path $f)) { continue }
        $text = Get-Content $f -Raw
        $new = $text.Replace('bizuming1-ui/zuoye', $slug)
        if ($new -ne $text) { Set-Content -Path $f -Value $new -Encoding utf8 -NoNewline; $changed = $true }
    }
    if ($changed) {
        git add -A
        Run { git commit -m 'chore: point launcher and docs at this repository' } 'git commit'
        Run { git push } 'git push'
    }
}

Write-Host "`nPublished: https://github.com/$slug" -ForegroundColor Green
Write-Host 'Run it on any Windows PC (PowerShell 7):' -ForegroundColor Green
Write-Host "  pwsh -NoProfile -ExecutionPolicy Bypass -Command `"& ([scriptblock]::Create((irm https://raw.githubusercontent.com/$slug/$Branch/Start-Skydive.ps1)))`"" -ForegroundColor White
