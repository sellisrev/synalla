# Runs inside Windows Sandbox (see repro.ps1): a fresh Windows with nothing installed. Fetches Node.js (checked against
# nodejs.org's SHASUMS256.txt) and the public repository at one commit from GitHub, then: npm ci, npm test, the
# published scores recomputed from the published grades, and Synalla's retrieval rebuilt from the published sessions.
# Writes C:\out\steps.tsv, log.txt, the outputs, and DONE.
$ErrorActionPreference = 'Continue'; $ProgressPreference = 'SilentlyContinue'
$log = 'C:\out\log.txt'; $steps = 'C:\out\steps.tsv'
function Step($name, [scriptblock]$check) {
  try { $ok = & $check } catch { $ok = $false; "$name threw: $_" | Add-Content $log }
  "$name`t$(if ($ok) { 0 } else { 1 })" | Add-Content $steps
  "$name -> $ok $(Get-Date -Format HH:mm:ss)" | Add-Content $log
}
"start $(Get-Date -Format o)" | Set-Content $log
$commit = (Get-Content C:\in\commit.txt -Raw).Trim()
$w = 'C:\w'; New-Item -ItemType Directory -Force $w | Out-Null; Set-Location $w
$nv = 'v24.22.3'; $zip = "node-$nv-win-x64.zip"
Step 'node downloaded and checksum matches' {
  curl.exe -sSfL -o $zip "https://nodejs.org/dist/$nv/$zip"; curl.exe -sSfL -o SHASUMS256.txt "https://nodejs.org/dist/$nv/SHASUMS256.txt"
  $want = (Select-String -Path SHASUMS256.txt -Pattern "  $zip$").Line.Split(' ')[0]
  $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  "node sha256 want $want got $got" | Add-Content $log
  if ($want -and $want -eq $got) { Expand-Archive $zip -DestinationPath $w; $true } else { $false }
}
$env:Path = "$w\node-$nv-win-x64;$env:Path"
Step 'repository fetched from GitHub at the commit' {
  curl.exe -sSfL -o repo.tgz "https://codeload.github.com/sellisrev/synalla/tar.gz/$commit"
  & "$env:SystemRoot\System32\tar.exe" -xzf repo.tgz; Test-Path "$w\synalla-$commit\packages\memory\package.json"
}
Set-Location "$w\synalla-$commit\packages\memory"
Step 'npm ci' { npm ci --no-audit --no-fund *>> C:\out\npm_ci.txt; $LASTEXITCODE -eq 0 }
Step 'npm test' { npm test *> C:\out\npm_test.txt; Get-Content C:\out\npm_test.txt | Select-String -Pattern '^. (tests|pass|fail) ' | ForEach-Object { $_.Line } | Add-Content $log; $LASTEXITCODE -eq 0 }
Step 'published scores recomputed' {
  node benchmark/agent-sessions/score.mjs *> C:\out\score.txt; $s = Get-Content C:\out\score.txt -Raw
  ($s -match 'Synalla D \| 80\.0') -and ($s -match 'Synalla A \| 77\.4') -and ($s -match 'Hermes \| 79\.8') -and ($s -match 'OpenClaw \| 73\.6')
}
Step 'retrieval rebuilt from the sessions' {
  node --import ./tools/ts-resolve.mjs benchmark/agent-sessions/retrieval.mjs --work C:\w\retrieval 2> C:\out\retrieval_log.txt > C:\out\retrieval.txt
  Copy-Item C:\w\retrieval\retrieval.json C:\out\ -ErrorAction SilentlyContinue
  $LASTEXITCODE -eq 0 -and (Test-Path C:\out\retrieval.json)
}
'done' | Set-Content 'C:\out\DONE'
Stop-Computer -Force
