-- Template for the "Voice Dispatcher" desktop app. The repo path below is filled in by
-- scripts/install-launcher-mac.sh. Asks for a project folder (Return reuses
-- the last one), then runs scripts/launch.sh in a new Terminal window.
set repo to "__REPO__"
set stateFile to repo & "/.launch-dir"
set defaultDir to POSIX path of (path to home folder)
try
	set lastDir to do shell script "cat " & quoted form of stateFile
	do shell script "test -d " & quoted form of lastDir
	set defaultDir to lastDir
end try

set chosen to choose folder with prompt "Start Claude Code in which folder? (Return = last used)" default location (POSIX file defaultDir as alias)
set dirPath to POSIX path of chosen
do shell script "printf %s " & quoted form of dirPath & " > " & quoted form of stateFile

tell application "Terminal"
	activate
	do script quoted form of (repo & "/scripts/launch.sh") & " " & quoted form of dirPath
end tell
