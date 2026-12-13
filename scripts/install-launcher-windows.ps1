# Creates a "Voice Dispatcher" shortcut on the Desktop (rerun after moving the repo).
# Run once:  powershell -ExecutionPolicy Bypass -File scripts\install-launcher-windows.ps1
$Root = Split-Path -Parent $PSScriptRoot
$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Voice Dispatcher.lnk'
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
$s.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$s.Arguments = "-NoLogo -ExecutionPolicy Bypass -File `"$Root\scripts\launch.ps1`""
$s.WorkingDirectory = $Root
$s.IconLocation = "$env:SystemRoot\System32\SndVol.exe,0"
$s.Description = 'Claude Code with Discord voice'
$s.Save()
Write-Host "Created $lnk"
