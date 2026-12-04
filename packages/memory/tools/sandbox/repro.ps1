# Clean-machine reproduction of the public benchmark in Windows Sandbox: nothing from this computer goes in except the
# commit id; Node.js and the repository come from their public sources. Needs Windows Sandbox enabled and the commit
# pushed. Results: <out>\out\steps.tsv, log.txt, score.txt, retrieval.json.
# Usage (from packages/memory): powershell -File tools\sandbox\repro.ps1 [-Commit <sha>] [-Out <empty folder>]
param([string]$Commit = (git rev-parse HEAD), [string]$Out = (Join-Path $env:TEMP "synalla-repro-$(Get-Date -Format yyyyMMdd-HHmmss)"))
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$in = Join-Path $Out 'in'; $res = Join-Path $Out 'out'
New-Item -ItemType Directory -Force $in, $res | Out-Null
Set-Content -Encoding ascii (Join-Path $in 'commit.txt') $Commit
Copy-Item "$here\repro_phase.ps1" $in
@"
<Configuration>
  <Networking>Enable</Networking>
  <vGPU>Disable</vGPU>
  <MemoryInMB>8192</MemoryInMB>
  <MappedFolders>
    <MappedFolder><HostFolder>$in</HostFolder><SandboxFolder>C:\in</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$res</HostFolder><SandboxFolder>C:\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\in\repro_phase.ps1</Command></LogonCommand>
</Configuration>
"@ | Set-Content -Encoding utf8 (Join-Path $Out 'repro.wsb')
Start-Process (Join-Path $Out 'repro.wsb')
$until = (Get-Date).AddMinutes(90)
while (-not (Test-Path (Join-Path $res 'DONE'))) { if ((Get-Date) -gt $until) { throw "the sandbox did not finish in 90 minutes; see $res\log.txt" }; Start-Sleep 10 }
$steps = Get-Content "$res\steps.tsv" | ForEach-Object { $n, $c = $_ -split "`t"; [pscustomobject]@{ Step = $n.Trim([char]0xFEFF); Exit = [int]$c } }
$steps | Format-Table -AutoSize | Out-String | Write-Output
if (Test-Path "$res\retrieval.txt") { Get-Content "$res\retrieval.txt" | Write-Output }
$bad = @($steps | Where-Object Exit -ne 0)
if ($bad.Count) { Write-Output "FAILED: $($bad.Step -join ', ') (log: $res\log.txt)"; exit 1 } else { Write-Output "all $($steps.Count) steps passed (log: $res\log.txt)" }
