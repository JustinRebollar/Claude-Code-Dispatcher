# Starts Claude Code with the voice and Discord channels (Windows).
# Asks for a project folder (OK reuses the last one), rebuilds dist\ when src\
# changed, then runs Claude Code in this window.
param([string]$Dir)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$State = Join-Path $Root '.launch-dir'
function Fail($msg) { Write-Host $msg -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

$env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Fail 'claude not found on PATH.' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail 'npm not found on PATH.' }

if (-not $Dir) {
  $last = if (Test-Path $State) { (Get-Content $State -Raw).Trim() } else { $env:USERPROFILE }
  if (-not (Test-Path $last)) { $last = $env:USERPROFILE }
  Add-Type -AssemblyName System.Windows.Forms
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = 'Start Claude Code in which folder?'
  $dlg.SelectedPath = $last
  if ($dlg.ShowDialog() -ne 'OK') { exit 0 }
  $Dir = $dlg.SelectedPath
  Set-Content -Path $State -Value $Dir -NoNewline
}

$built = Join-Path $Root 'dist\channel.js'
$stale = -not (Test-Path $built)
if (-not $stale) {
  $t = (Get-Item $built).LastWriteTime
  $stale = [bool](Get-ChildItem (Join-Path $Root 'src') -Recurse -File | Where-Object { $_.LastWriteTime -gt $t } | Select-Object -First 1)
}
if ($stale) {
  Write-Host 'src\ changed since the last build: rebuilding...'
  Push-Location $Root
  npm run --silent build
  $ok = $LASTEXITCODE -eq 0
  Pop-Location
  if (-not $ok) { Fail 'Build failed. Fix the errors above, then launch again.' }
}

Set-Location $Dir
Write-Host "Starting Claude Code in $Dir (choose 'I am using this for local development')."
$env:VOICE_CHANNEL = '1'
claude --channels plugin:discord@claude-plugins-official --dangerously-load-development-channels server:voice
