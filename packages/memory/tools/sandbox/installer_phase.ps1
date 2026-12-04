# Runs inside Windows Sandbox (see installer.ps1): a fresh Windows with a fake Claude Desktop folder and one Claude Code
# session, then the installer exactly as a person would get it, then uninstall. Writes C:\out\steps.tsv, log.txt, DONE.
$ErrorActionPreference = 'Continue'
$log = 'C:\out\log.txt'; $steps = 'C:\out\steps.tsv'
function Step($name, [scriptblock]$check) {
  try { $ok = & $check } catch { $ok = $false; "$name threw: $_" | Add-Content $log }
  "$name`t$(if ($ok) { 0 } else { 1 })" | Add-Content $steps
  "$name -> $ok" | Add-Content $log
}
"start $(Get-Date -Format o)" | Set-Content $log
# What a person who uses Claude has: Claude Desktop's folder, and Claude Code sessions.
New-Item -ItemType Directory -Force "$env:APPDATA\Claude" | Out-Null
$proj = "$env:USERPROFILE\.claude\projects\C--work"; New-Item -ItemType Directory -Force $proj | Out-Null
'{"type":"user","sessionId":"s1","timestamp":"2026-11-20T09:00:00Z","message":{"content":"Our standup moved to 9:15 on Mondays."}}' | Set-Content -Encoding utf8 "$proj\s1.jsonl"
'{"type":"assistant","sessionId":"s1","timestamp":"2026-11-20T09:00:05Z","message":{"content":[{"type":"text","text":"Noted."}]}}' | Add-Content -Encoding utf8 "$proj\s1.jsonl"

$t0 = Get-Date
$p = Start-Process -PassThru 'C:\in\SynallaSetup.exe' -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=C:\out\install.log"; $p.WaitForExit() # not -Wait: it also waits for the first-run page the installer starts
"installer exit $($p.ExitCode) after $([int]((Get-Date) - $t0).TotalSeconds) s" | Add-Content $log
$app = "$env:LOCALAPPDATA\Programs\Synalla"
Step 'installed without admin, per user' { (Test-Path "$app\node\node.exe") -and (Test-Path "$app\app\bin\synalla-memory.mjs") }
$setupLog = "$env:USERPROFILE\.synalla\memory\setup.log"
$until = (Get-Date).AddMinutes(25)
while (-not ((Test-Path $setupLog) -and (Select-String -Quiet -Path $setupLog -Pattern 'SETUP DONE'))) { if ((Get-Date) -gt $until) { break }; Start-Sleep 5 }
"setup finished after $([int]((Get-Date) - $t0).TotalSeconds) s" | Add-Content $log
if (Test-Path $setupLog) { Get-Content $setupLog | Add-Content $log }
Step 'setup finished in the background' { Select-String -Quiet -Path $setupLog -Pattern 'SETUP DONE' }
Step 'memory created' { Test-Path "$env:USERPROFILE\.synalla\memory\config.json" }
Step 'Claude Desktop connected' { (Get-Content -Raw "$env:APPDATA\Claude\claude_desktop_config.json") -match 'synalla-memory' }
Step 'past session read' { Select-String -Quiet -Path $setupLog -Pattern '1 session\(s\) imported' }
$node = "$app\node\node.exe"; $bin = "$app\app\bin\synalla-memory.mjs"
$r = & $node $bin recall standup 2>&1 | Out-String; $r | Add-Content $log
Step 'recall finds it' { $r -match '9:15' }
$u = Get-ChildItem $app -Filter 'unins*.exe' | Select-Object -First 1
if ($u) { (Start-Process -PassThru $u.FullName -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART').WaitForExit() }
Step 'uninstall disconnects Claude Desktop' { -not ((Get-Content -Raw "$env:APPDATA\Claude\claude_desktop_config.json") -match 'synalla-memory') }
Step 'uninstall removes the program, keeps the memory' { (-not (Test-Path "$app\node\node.exe")) -and (Test-Path "$env:USERPROFILE\.synalla\memory\memory.db") }
'done' | Set-Content 'C:\out\DONE'
Stop-Computer -Force
