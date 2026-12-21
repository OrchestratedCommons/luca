# SPDX-License-Identifier: Apache-2.0
# Tests for scripts/install-luca.ps1 (Windows PowerShell 5.1 and PowerShell 7) with the fake docker of
# tests/install/fake_docker.py (through a docker.cmd shim) and a local http server on a random port that serves
# latest.json and the <arch>/luc-analytics-latest-<arch>.tar.gz files.
# The same cases as run_install_tests.sh. Run: powershell -ExecutionPolicy Bypass -File run_install_tests.ps1
param([string]$Python = 'python', [string]$Shell = '')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path (Split-Path -Parent (Split-Path -Parent $here)) 'scripts\install-luca.ps1'
if ($env:INSTALL_SCRIPT) { $script = $env:INSTALL_SCRIPT }
if (-not $Shell) { $Shell = (Get-Process -Id $PID).Path }

$t = Join-Path ([IO.Path]::GetTempPath()) ('luca-pstest.' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
foreach ($d in 'bin', 'www\amd64', 'www\arm64', 'backups', 'work') { New-Item -ItemType Directory -Force (Join-Path $t $d) | Out-Null }
$pyExe = (Get-Command $Python).Source
Set-Content -Path (Join-Path $t 'bin\docker.cmd') -Encoding Ascii -Value "@`"$pyExe`" `"$here\fake_docker.py`" %*"
$env:PATH = (Join-Path $t 'bin') + ';' + $env:PATH
$env:FAKE_DOCKER_STATE = Join-Path $t 'state.json'
$env:FAKE_HTTP_ROOT = Join-Path $t 'www'
$env:LUCA_NO_BROWSER = '1'
$env:LUCA_BASE_URL = ''
# A test run never writes the runner's real Desktop or Start menu.
$deskDir = Join-Path $t 'home\Desktop'; $menuDir = Join-Path $t 'home\Programs'
$env:LUCA_DESKTOP_DIR = $deskDir; $env:LUCA_START_MENU_DIR = $menuDir
$env:USERPROFILE = Join-Path $t 'home'
function OpenLine() { return (($script:out -split "`n") | Where-Object { $_ -match 'Open LUC Analytics at:' } | Select-Object -First 1).Trim() }
function ShortcutUrl([string]$Dir) { $f = Join-Path $Dir 'LUC Analytics.url'; if (Test-Path $f) { return (Get-Content $f -Raw) } else { return '' } }

$srv = Start-Process -FilePath $pyExe -ArgumentList '-u', '-m', 'http.server', '0', '--bind', '127.0.0.1' `
    -WorkingDirectory (Join-Path $t 'www') -RedirectStandardOutput (Join-Path $t 'http.out') `
    -RedirectStandardError (Join-Path $t 'http.err') -PassThru -WindowStyle Hidden
$port = ''
for ($i = 0; $i -lt 50 -and -not $port; $i++) {
    Start-Sleep -Milliseconds 100
    $txt = Get-Content (Join-Path $t 'http.out') -Raw -ErrorAction SilentlyContinue
    if ($txt -match ' port (\d+)') { $port = $Matches[1] }
}
if (-not $port) { Write-Host 'FAIL: http server did not start'; exit 1 }
$base = "http://127.0.0.1:$port"

$script:passed = 0; $script:failed = 0; $script:out = ''; $script:rc = 0
function Expect([string]$Name, [bool]$Cond) {
    if ($Cond) { $script:passed++; Write-Host "ok   $Name" }
    else { $script:failed++; Write-Host "FAIL $Name"; ($script:out -split "`n" | Select-Object -Last 25) | ForEach-Object { Write-Host "     | $_" } }
}
# latest.json: an "edition" decoy inside a nested object and a different key order per arch.
$script:ed = @{ amd64 = ''; arm64 = '' }
function Write-Manifest {
    $j = "{`n  `"arm64`": {`n    `"edition`": `"$($script:ed.arm64)`",`n    `"tarball`": {`"source`": `"x.tar.gz`", `"size`": 1}`n  },`n" +
         "  `"amd64`": {`n    `"tarball`": {`"edition`": `"decoy-0000000`", `"size`": 2},`n    `"edition`": `"$($script:ed.amd64)`"`n  }`n}`n"
    [IO.File]::WriteAllText((Join-Path $t 'www\latest.json'), $j)
}
function Publish([string]$Tag, [string]$Arch, [switch]$Bad, [switch]$Mismatch) {
    $f = Join-Path $t "www\$Arch\luc-analytics-latest-$Arch.tar.gz"
    [IO.File]::WriteAllText($f, "fake-image $Tag $Arch`n")
    $h = (Get-FileHash $f -Algorithm SHA256).Hash.ToLower()
    if ($Bad) { $h = ($h.Substring(1) + '0') }
    [IO.File]::WriteAllText("$f.sha256", "$h  luc-analytics-latest-$Arch.tar.gz`n")
    $e = $Tag -replace '^luc-analytics:', ''
    if ($Mismatch) { $e = 'beta-9999999' }
    $script:ed[$Arch] = $e
    Write-Manifest
}
function Install([string[]]$More) {
    $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, '-BaseUrl', $base, '-BackupDir', (Join-Path $t 'backups'), '-HealthTimeout', '6') + $More
    Push-Location (Join-Path $t 'work')
    try {
        $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $script:out = (& $Shell @a 2>&1 | Out-String)
        $script:rc = $LASTEXITCODE
        $ErrorActionPreference = $eap
    } finally { Pop-Location }
}
function St() { return (Get-Content $env:FAKE_DOCKER_STATE -Raw | ConvertFrom-Json) }
function Ctr([string]$N) { return (St).containers.$N }
function Calls() { return @(Get-Content "$($env:FAKE_DOCKER_STATE).log").Count }
function LogSince([int]$N) { return (@(Get-Content "$($env:FAKE_DOCKER_STATE).log") | Select-Object -Skip $N) -join "`n" }
function Tags() { $s = St; return @($s.images.PSObject.Properties | ForEach-Object { $_.Value.tags } | Sort-Object) }
# The http server logs each request to http.err.
function HttpMark() { return @(Get-Content (Join-Path $t 'http.err') -ErrorAction SilentlyContinue).Count }
function HttpSince([int]$N) { return (@(Get-Content (Join-Path $t 'http.err') -ErrorAction SilentlyContinue) | Select-Object -Skip $N) -join "`n" }

try {
    # 0. Docker does not run.
    Set-Content "$($env:FAKE_DOCKER_STATE).log" -Value $null
    $env:FAKE_DOCKER_DOWN = '1'; Install @(); $env:FAKE_DOCKER_DOWN = ''
    Expect 'docker down: exit 1 + message' ($script:rc -eq 1 -and $script:out -match 'Docker does not run')

    # 1. latest.json missing or not parseable: fail closed.
    $n = Calls; $h = HttpMark; Install @()
    Expect 'no latest.json: exit 1 + says why' ($script:rc -eq 1 -and $script:out -match 'Could not read .*latest\.json')
    Expect 'no latest.json: nothing downloaded, no docker change' (-not ((HttpSince $h) -match 'tar\.gz') -and -not ((LogSince $n) -match '"(load|run|tag)"'))
    [IO.File]::WriteAllText((Join-Path $t 'www\latest.json'), '{"amd64": {"tarball": {"edition": "beta-1"}}}')
    $n = Calls; Install @()
    Expect 'unparseable latest.json: exit 1 + says why, no change' ($script:rc -eq 1 -and $script:out -match 'cannot be parsed' -and -not ((LogSince $n) -match '"(load|run|tag)"'))

    # 2. Bad checksum.
    Publish 'luc-analytics:beta-1111111' 'amd64' -Bad
    $n = Calls; Install @()
    Expect 'bad checksum: exit 1 + message' ($script:rc -eq 1 -and $script:out -match 'checksum mismatch')
    Expect 'bad checksum: no docker load' (-not ((LogSince $n) -match '"load"'))

    # 3. First install.
    Publish 'luc-analytics:beta-1111111' 'amd64'
    Install @('-Port', $port)
    Expect 'first install: exit 0 + edition from latest.json' ($script:rc -eq 0 -and $script:out -match 'current amd64 edition is beta-1111111')
    $docsRun = '["run", "-d", "--name", "luc-analytics", "-p", "127.0.0.1:' + $port + ':8000", "-v", "luc-analytics-data:/data", "luc-analytics"]'
    Expect 'first install: the run command of the docs' (@(Get-Content "$($env:FAKE_DOCKER_STATE).log") -contains $docsRun)
    Expect 'first install: volume created' (((St).volumes -join ',') -eq 'luc-analytics-data')
    Expect 'first install: access key link' ($script:out -match '\?access_key=fakekey-0123456789abcdef')
    Expect 'first install: the opened link has the key and welcome=1' ((OpenLine) -match [regex]::Escape("http://localhost:$port/?access_key=fakekey-0123456789abcdef&welcome=1") + '$')
    foreach ($d in $deskDir, $menuDir) {
        $u = ShortcutUrl $d
        Expect "first install: shortcut in $d holds the key link without welcome=1" ($u -match '(?m)^\[InternetShortcut\]' -and $u -match [regex]::Escape("URL=http://localhost:$port/?access_key=fakekey-0123456789abcdef") -and $u -notmatch 'welcome')
    }
    Expect 'first install: tagged with the edition and luc-analytics' (((Tags) -join ',') -eq 'luc-analytics:beta-1111111,luc-analytics:latest')
    $v1 = (Ctr 'luc-analytics').image

    # 4. Already up to date: nothing downloaded.
    $n = Calls; $h = HttpMark; Install @()
    Expect 'up to date: exit 0 + message' ($script:rc -eq 0 -and $script:out -match 'already up to date')
    Expect 'up to date: the opened link has the key, no welcome=1' ((OpenLine) -match [regex]::Escape("http://localhost:$port/?access_key=fakekey-0123456789abcdef") + '$')
    Expect 'up to date: nothing downloaded' (-not ((HttpSince $h) -match 'tar\.gz'))
    Expect 'up to date: no load/stop/run/rename' (-not ((LogSince $n) -match '"(load|run|stop|rename)"'))
    & docker image rm luc-analytics:beta-1111111 | Out-Null
    $h = HttpMark; Install @()
    Expect 'up to date by build commit: nothing downloaded' ($script:rc -eq 0 -and -not ((HttpSince $h) -match 'tar\.gz'))
    & docker tag luc-analytics luc-analytics:beta-1111111 | Out-Null

    # 5. Upgrade keeps env key, user env, port, volume, restart policy.
    & docker rm -f luc-analytics | Out-Null
    $env:LUC_ANALYTICS_ACCESS_KEY = 'my-own-key-1234567890'
    & docker run -d --name luc-analytics --restart unless-stopped -e TZ=Europe/Lisbon -e LUC_ANALYTICS_ACCESS_KEY -p "127.0.0.1:${port}:8000" -v luc-analytics-data:/data luc-analytics | Out-Null
    $env:LUC_ANALYTICS_ACCESS_KEY = ''
    Publish 'luc-analytics:beta-2222222' 'amd64'
    $n = Calls; Install @()
    Expect 'upgrade: exit 0 + message + rollback hint' ($script:rc -eq 0 -and $script:out -match 'upgraded to beta-2222222' -and $script:out -match 'previous image \(beta-1111111\) stays')
    Expect 'upgrade: the opened link has the key, no welcome=1' ((OpenLine) -match [regex]::Escape("http://localhost:$port/?access_key=fakekey-0123456789abcdef") + '$')
    $c = Ctr 'luc-analytics'
    $userEnv = @($c.env | Where-Object { $_ -notmatch '^(PATH|LUC_ANALYTICS_CONFIG|LUC_ANALYTICS_STATE)' } | Sort-Object) -join ','
    Expect 'upgrade: user env kept, image env from the new image' ($userEnv -eq 'LUC_ANALYTICS_ACCESS_KEY=my-own-key-1234567890,LUC_ANALYTICS_BUILD_COMMIT=2222222,TZ=Europe/Lisbon')
    Expect 'upgrade: key not on any command line' (-not ((LogSince $n) -match 'my-own-key'))
    Expect 'upgrade: port, volume, restart kept' ("$($c.ip) $($c.port) $($c.volume) $($c.restart)" -eq "127.0.0.1 $port luc-analytics-data unless-stopped")
    Expect 'upgrade: backup file written' (@(Get-ChildItem (Join-Path $t 'backups') -Filter 'luc-analytics-data-backup-*.tgz').Count -eq 1)
    Expect 'upgrade: backup made with the old image' ((LogSince $n) -match ('"tar".*"' + [regex]::Escape($v1) + '"'))
    Expect 'upgrade: backup container removed' ((@((St).containers.PSObject.Properties.Name) -join ',') -eq 'luc-analytics')
    Expect 'upgrade: previous image kept and tagged previous' (((@((St).images.$v1.tags) | Sort-Object) -join ',') -eq 'luc-analytics:beta-1111111,luc-analytics:previous')
    $v2 = $c.image

    # 6. Health failure -> rollback.
    Publish 'luc-analytics:beta-3333333' 'amd64'
    $env:FAKE_UNHEALTHY = 'luc-analytics:beta-3333333'; Install @(); $env:FAKE_UNHEALTHY = ''
    Expect 'health fail: exit 1 + ROLLED BACK + backup hint' ($script:rc -eq 1 -and $script:out -match 'ROLLED BACK' -and $script:out -match 'restore the backup')
    $c = Ctr 'luc-analytics'
    Expect 'health fail: old container back and running' ($c.image -eq $v2 -and $c.running)
    Expect 'health fail: no backup container left' ((@((St).containers.PSObject.Properties.Name) -join ',') -eq 'luc-analytics')
    Expect 'health fail: luc-analytics tag on the old image, previous unchanged' (@((St).images.$v2.tags) -contains 'luc-analytics:latest' -and @((St).images.$v1.tags) -contains 'luc-analytics:previous')
    Expect 'health fail: env key kept' (@($c.env) -contains 'LUC_ANALYTICS_ACCESS_KEY=my-own-key-1234567890')

    # 7. Left-over backup container.
    & docker run -d --name luc-analytics-backup -p 127.0.0.1:1:8000 -v x:/data luc-analytics | Out-Null
    $n = Calls; Install @()
    Expect 'left-over backup container: refused, no change' ($script:rc -eq 1 -and -not ((LogSince $n) -match '"(stop|rename|run)"'))
    & docker rm -f luc-analytics-backup | Out-Null

    # 8. Edition mismatch between latest.json and the file.
    Publish 'luc-analytics:beta-3434343' 'amd64' -Mismatch
    $n = Calls; Install @('-NoBackup')
    Expect 'edition mismatch: refused, no change' ($script:rc -eq 1 -and $script:out -match 'download folder changed during the download' -and -not ((LogSince $n) -match '"(stop|rename|run)"'))

    # 9. Offline -ImageFile (versioned name inside the checksum file; only the hash counts).
    Publish 'luc-analytics:beta-4444444' 'amd64'
    $img = Join-Path $t 'work\luc-analytics-beta-4444444-amd64.tar.gz'
    Copy-Item (Join-Path $t 'www\amd64\luc-analytics-latest-amd64.tar.gz') $img
    $hash = ((Get-Content (Join-Path $t 'www\amd64\luc-analytics-latest-amd64.tar.gz.sha256')) -split '\s+')[0]
    [IO.File]::WriteAllText("$img.sha256", "$hash  some-other-name.tar.gz`n")
    Remove-Item (Join-Path $t 'www\latest.json')
    $h = HttpMark; Install @('-ImageFile', $img, '-NoBackup')
    Expect 'offline image file: upgraded, file kept' ($script:rc -eq 0 -and $script:out -match 'upgraded to beta-4444444' -and (Test-Path $img))
    Expect 'offline image file: nothing downloaded' (-not ((HttpSince $h) -match 'latest'))
    Install @('-ImageFile', (Join-Path $t 'work\missing.tar.gz'))
    Expect 'offline image file: a missing file is refused' ($script:rc -eq 1 -and $script:out -match 'does not exist')
    $v4 = (Ctr 'luc-analytics').image

    # 10. -PruneOld.
    Publish 'luc-analytics:beta-5555555' 'amd64'
    Install @('-PruneOld', '-NoBackup')
    Expect 'prune: current + previous kept, older removed' ($script:rc -eq 0 -and (((Tags) | Where-Object { $_ -match 'beta' }) -join ',') -eq 'luc-analytics:beta-4444444,luc-analytics:beta-5555555')
    Expect 'prune: the previous one is the one in use before' ($null -ne (St).images.$v4)
    $v5 = (Ctr 'luc-analytics').image

    # 11. -Rollback: back to the previous image; again = forward; without a previous image: refused.
    Install @('-Rollback', '-NoBackup')
    $c = Ctr 'luc-analytics'
    Expect 'rollback: previous image runs, env kept' ($script:rc -eq 0 -and $script:out -match 'back on beta-4444444' -and $c.image -eq $v4 -and @($c.env) -contains 'LUC_ANALYTICS_ACCESS_KEY=my-own-key-1234567890')
    Expect 'rollback: the opened link has the key, no welcome=1' ((OpenLine) -match [regex]::Escape("http://localhost:$port/?access_key=fakekey-0123456789abcdef") + '$')
    Install @('-Rollback', '-NoBackup')
    Expect 'rollback twice: forward again' ($script:rc -eq 0 -and (Ctr 'luc-analytics').image -eq $v5)
    & docker image rm luc-analytics:previous | Out-Null
    $n = Calls; Install @('-Rollback')
    Expect 'rollback without a previous image: refused, no change' ($script:rc -eq 1 -and -not ((LogSince $n) -match '"(stop|rename|run)"'))

    # 12. -Force: downloads again; the same image is not tagged previous.
    $h = HttpMark; Install @('-Force', '-NoBackup')
    Expect 'force: same edition made again, downloaded' ($script:rc -eq 0 -and $script:out -match 'beta-5555555 runs in a new container' -and ((HttpSince $h) -match 'tar\.gz HTTP'))
    Expect 'force: the same image is not tagged previous' (-not (@((St).images.$v5.tags) -contains 'luc-analytics:previous'))

    # 13. Architecture.
    Publish 'luc-analytics:beta-6666666' 'arm64'
    $env:FAKE_DOCKER_ARCH = 'arm64'; Install @('-NoBackup'); $env:FAKE_DOCKER_ARCH = ''
    Expect 'arch: engine arm64 -> arm64 download' ($script:rc -eq 0 -and $script:out -match '/arm64/luc-analytics-latest-arm64\.tar\.gz')
    $saved = $env:PROCESSOR_ARCHITEW6432; $env:PROCESSOR_ARCHITEW6432 = 'ARM64'; $env:FAKE_DOCKER_ARCH = 'arm64'
    Publish 'luc-analytics:beta-6666667' 'arm64'
    Install @('-NoBackup')
    $env:PROCESSOR_ARCHITEW6432 = $saved; $env:FAKE_DOCKER_ARCH = ''
    Expect 'arch: PROCESSOR_ARCHITEW6432=ARM64 (x64 PowerShell on ARM) -> arm64, no engine override' ($script:rc -eq 0 -and $script:out -match '/arm64/luc-analytics-latest-arm64' -and $script:out -notmatch 'Docker engine runs')
    Publish 'luc-analytics:beta-7777777' 'amd64'
    $f7 = Join-Path $t 'www\amd64\luc-analytics-latest-amd64.tar.gz'
    Install @('-Arch', 'arm64', '-ImageFile', $f7)
    Expect 'arch: amd64 image for arm64 refused' ($script:rc -eq 1 -and $script:out -match 'image is for amd64')

    # 14. Shortcut switches: -NoShortcut writes none; with no readable key the bare URL opens and no shortcut is written.
    Remove-Item -Recurse -Force $deskDir, $menuDir -ErrorAction SilentlyContinue
    Install @('-Force', '-NoBackup', '-NoShortcut')
    Expect 'no-shortcut: exit 0, link has the key, nothing written' ($script:rc -eq 0 -and (OpenLine) -match 'access_key=' -and -not (Test-Path $deskDir) -and -not (Test-Path $menuDir))
    $env:FAKE_NO_KEY = '1'; Install @('-Force', '-NoBackup'); $env:FAKE_NO_KEY = ''
    Expect 'no key: bare URL, says where the key is, no shortcut, says why' ($script:rc -eq 0 -and (OpenLine) -match [regex]::Escape("http://localhost:$port/") + '$' -and $script:out -match 'docker logs luc-analytics' -and $script:out -match 'No shortcut written' -and -not (Test-Path $deskDir) -and -not (Test-Path $menuDir))
    Install @('-Force', '-NoBackup')
    Expect 'shortcut after a keyed run: both folders, private-link notice' ($script:rc -eq 0 -and (ShortcutUrl $deskDir) -ne '' -and (ShortcutUrl $menuDir) -ne '' -and $script:out -match 'Keep it private')
    $acl = (& icacls.exe (Join-Path $deskDir 'LUC Analytics.url') | Out-String)
    Expect 'shortcut ACL: only the current user (inheritance removed)' ($acl -match [regex]::Escape($env:USERNAME) -and $acl -notmatch 'BUILTIN\\Users|Everyone|Authenticated Users')

    # 15. A shortcut folder that cannot be created: one closing line for one or no write.
    Expect 'both shortcut folders written: no write failed, the all-written line' (([regex]::Matches($script:out, 'Could not write the shortcut')).Count -eq 0 -and $script:out -match 'shortcut is on your Desktop and in the Start menu')
    $blocker = Join-Path $t 'blocker'
    [IO.File]::WriteAllText($blocker, 'a regular file')
    $savedDesk = $env:LUCA_DESKTOP_DIR; $savedMenu = $env:LUCA_START_MENU_DIR
    try {
        Remove-Item -Recurse -Force $deskDir, $menuDir -ErrorAction SilentlyContinue
        $env:LUCA_DESKTOP_DIR = Join-Path $blocker 'Desktop'
        Install @('-Force', '-NoBackup')
        Expect 'one shortcut folder failed: exit 0, one write failed, the written file is named' ($script:rc -eq 0 -and ([regex]::Matches($script:out, 'Could not write the shortcut')).Count -eq 1 -and $script:out -match [regex]::Escape((Join-Path $menuDir 'LUC Analytics.url')) -and $script:out -match 'shortcut is written to .* only' -and $script:out -notmatch 'shortcut is on your Desktop' -and $script:out -notmatch 'Could not create the shortcut')
        $env:LUCA_START_MENU_DIR = Join-Path $blocker 'Programs'
        Install @('-Force', '-NoBackup')
        Expect 'no shortcut folder can be made: exit 0, two writes failed, the none-written line' ($script:rc -eq 0 -and ([regex]::Matches($script:out, 'Could not write the shortcut')).Count -eq 2 -and $script:out -notmatch 'Shortcut written' -and $script:out -notmatch 'shortcut is written to' -and $script:out -notmatch 'shortcut is on your Desktop' -and $script:out -match 'Could not create the shortcut')
    } finally {
        $env:LUCA_DESKTOP_DIR = $savedDesk
        $env:LUCA_START_MENU_DIR = $savedMenu
    }
} finally {
    Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 300
    Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
}
Write-Host "passed=$($script:passed) failed=$($script:failed)"
if ($script:failed -ne 0) { exit 1 }
exit 0
