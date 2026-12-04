# Clean-machine test of the one-click installer in Windows Sandbox: installs SynallaSetup.exe silently (the same
# steps as clicking it, minus the clicks), waits for the background setup, checks the memory, the connected agent and
# a recall, then uninstalls. Results: <out>\out\steps.tsv and log.txt. Needs Windows Sandbox enabled.
# Usage (from packages/memory, after node tools/installer/build.mjs): powershell -File tools\sandbox\installer.ps1 [-Out <empty folder>]
param([string]$Out = (Join-Path $env:TEMP "synalla-installer-$(Get-Date -Format yyyyMMdd-HHmmss)"))
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot; $repo = (Resolve-Path "$here\..\..").Path
$in = Join-Path $Out 'in'; $res = Join-Path $Out 'out'
New-Item -ItemType Directory -Force $in, $res | Out-Null
$exe = Get-ChildItem "$repo\tools\installer\work\out\SynallaSetup-*.exe" | Sort-Object LastWriteTime | Select-Object -Last 1
Copy-Item $exe.FullName (Join-Path $in 'SynallaSetup.exe'); Copy-Item "$here\installer_phase.ps1" $in
@"
<Configuration>
  <Networking>Enable</Networking>
  <vGPU>Disable</vGPU>
  <MappedFolders>
    <MappedFolder><HostFolder>$in</HostFolder><SandboxFolder>C:\in</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$res</HostFolder><SandboxFolder>C:\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\in\installer_phase.ps1</Command></LogonCommand>
</Configuration>
"@ | Set-Content -Encoding utf8 (Join-Path $Out 'installer.wsb')
Start-Process (Join-Path $Out 'installer.wsb')
$until = (Get-Date).AddMinutes(35)
while (-not (Test-Path (Join-Path $res 'DONE'))) { if ((Get-Date) -gt $until) { throw "the sandbox did not finish in 35 minutes; see $res\log.txt" }; Start-Sleep 5 }
$steps = Get-Content "$res\steps.tsv" | ForEach-Object { $n, $c = $_ -split "`t"; [pscustomobject]@{ Step = $n.Trim([char]0xFEFF); Exit = [int]$c } }
$steps | Format-Table -AutoSize | Out-String | Write-Output
$bad = @($steps | Where-Object Exit -ne 0)
if ($bad.Count) { Write-Output "FAILED: $($bad.Step -join ', ') (log: $res\log.txt)"; exit 1 } else { Write-Output "all $($steps.Count) steps passed (log: $res\log.txt)" }
