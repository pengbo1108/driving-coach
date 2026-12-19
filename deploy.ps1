# deploy.ps1 - Deploy Driving Coach to GitHub Pages (run in YOUR terminal, needs internet)
# Usage:
#   .\deploy.ps1 -Username pengbo1108 -Repo driving-coach
#   .\deploy.ps1 -Username pengbo1108 -Repo driving-coach -Token ghp_xxx   # token auto-creates the repo
# NOTE: ASCII-only on purpose, so Windows PowerShell 5.1 (GBK codepage) cannot corrupt it.
# If scripts are blocked, run first:  Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
param(
  [Parameter(Mandatory = $true)][string]$Username,
  [Parameter(Mandatory = $true)][string]$Repo,
  [string]$Token,
  [string]$Branch = "main",
  [string]$Message = "Deploy driving coach"
)
# Continue (not Stop): in PS 5.1, Stop turns native-command stderr (e.g. git CRLF warnings)
# into terminating errors. We check exit codes explicitly instead.
$ErrorActionPreference = "Continue"
Set-Location -LiteralPath $PSScriptRoot

# Silence git line-ending warnings (they go to stderr and can break PS 5.1)
git config core.autocrlf false 2>$null
git config core.safecrlf false 2>$null

Write-Host "=== 1. git identity ===" -ForegroundColor Cyan
if (-not (git config user.name))  { git config user.name  "$Username" }
if (-not (git config user.email)) { git config user.email "$Username@users.noreply.github.com" }

Write-Host "=== 2. init + commit ===" -ForegroundColor Cyan
if (-not (Test-Path ".git")) { git init -b $Branch }
git add -A
git commit -m $Message
if ($LASTEXITCODE -ne 0) { Write-Host "(nothing new to commit, continuing)" }

Write-Host "=== 3. set remote ===" -ForegroundColor Cyan
git remote remove origin 2>$null
git remote add origin "https://github.com/$Username/$Repo.git"

$pushOk = $false
if ($Token) {
  Write-Host "=== 4. create public repo (skip if exists) ===" -ForegroundColor Cyan
  try {
    Invoke-RestMethod -Method Post -Uri "https://api.github.com/user/repos" `
      -Headers @{ Authorization = "Bearer $Token"; "User-Agent" = "driving-coach"; Accept = "application/vnd.github+json" } `
      -Body (@{ name = $Repo; private = $false; auto_init = $false; description = "Driving style comparison PWA" } | ConvertTo-Json) | Out-Null
    Write-Host "repo created / already exists"
  } catch {
    Write-Host "create repo skipped (maybe exists): $($_.Exception.Message)"
  }
  Write-Host "=== 5. push with token ===" -ForegroundColor Cyan
  git push "https://x-access-token:$Token@github.com/$Username/$Repo.git" "${Branch}:$Branch" --force
  $pushOk = ($LASTEXITCODE -eq 0)
} else {
  Write-Host "=== 4. push (Git Credential Manager will prompt login) ===" -ForegroundColor Cyan
  Write-Host "Make sure an EMPTY public repo named '$Repo' exists under $Username first." -ForegroundColor Yellow
  git push -u origin $Branch --force
  $pushOk = ($LASTEXITCODE -eq 0)
}

if (-not $pushOk) {
  Write-Host ""
  Write-Host "PUSH FAILED. Common causes:" -ForegroundColor Red
  Write-Host "  - Repo does not exist: create empty PUBLIC repo '$Repo' at https://github.com/new"
  Write-Host "  - Auth cancelled: re-run and complete the GitHub login prompt"
  Write-Host "  - Or pass -Token ghp_xxx to auto-create + authenticate"
  exit 1
}

Write-Host ""
Write-Host "=== DONE. Enable Pages once: ===" -ForegroundColor Green
Write-Host "1. Open https://github.com/$Username/$Repo/settings/pages"
Write-Host "2. Build and deployment -> Source -> select 'GitHub Actions'"
Write-Host "3. Wait for the 'Deploy to GitHub Pages' action to finish, then visit:"
Write-Host "   https://$Username.github.io/$Repo/" -ForegroundColor Yellow
Write-Host ""
Write-Host "For private data repo + token setup, see README section 'GitHub data sync'."
