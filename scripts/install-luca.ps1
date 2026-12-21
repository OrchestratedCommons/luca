# SPDX-License-Identifier: Apache-2.0
<#
.SYNOPSIS
    Install or upgrade LUC Analytics with one command (Windows, Docker Desktop). PowerShell 5.1 and 7.

.DESCRIPTION
    Reads <BaseUrl>/latest.json for the current edition first; if the container already runs it, it stops
    there. Otherwise it downloads <BaseUrl>/<arch>/luc-analytics-latest-<arch>.tar.gz and its .sha256, checks
    the hash, loads and tags the image, then starts the container (first install) or replaces it (back up the
    volume, keep the volume, port, environment and restart policy). If the new container does not answer
    /api/health in time, the old one comes back. The previous image stays: -Rollback goes back to it.

    powershell -ExecutionPolicy Bypass -File .\install-luca.ps1
    powershell -ExecutionPolicy Bypass -File .\install-luca.ps1 -Rollback
    powershell -ExecutionPolicy Bypass -File .\install-luca.ps1 -ImageFile .\luc-analytics-beta-1234567-amd64.tar.gz

.PARAMETER BaseUrl
    Download location (or the environment variable LUCA_BASE_URL). The script reads <BaseUrl>/latest.json and
    downloads <BaseUrl>/<arch>/luc-analytics-latest-<arch>.tar.gz and <BaseUrl>/<arch>/luc-analytics-latest-<arch>.tar.gz.sha256.
.PARAMETER ImageFile
    Use an image file that you already have. Its checksum file (ImageFile.sha256) must be next to it.
.PARAMETER NoShortcut
    Do not write the "LUC Analytics" shortcut (Desktop and Start menu), for servers and scripted installs.
.PARAMETER Rollback
    Go back to the previous image (luc-analytics:previous) with the same settings. Run it again to undo.
#>
[CmdletBinding()]
param(
    [string]$BaseUrl = '',
    [string]$ImageFile = '',
    [string]$Sha256File = '',
    [ValidateSet('', 'amd64', 'arm64')][string]$Arch = '',
    [int]$Port = 0,
    [string]$BackupDir = '',
    [switch]$NoBackup,
    [int]$HealthTimeout = 180,
    [switch]$Force,
    [switch]$Rollback,
    [switch]$PruneOld,
    [switch]$NoBrowser,
    [switch]$NoShortcut
)

# The one place for the download location: <base>/latest.json and <base>/<arch>/luc-analytics-latest-<arch>.tar.gz.
$LucaBaseUrlDefault = 'https://luca.orchestratedcommons.org'

# The names and the run command of the docs (01-install-and-start.md "Start the container").
$Name = 'luc-analytics'
$BackupName = 'luc-analytics-backup'
$Volume = 'luc-analytics-data'
$Image = 'luc-analytics'
$Previous = 'luc-analytics:previous'
$HostIpDefault = '127.0.0.1'
$PortDefault = 8000

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:LUCA_NO_BROWSER) { $NoBrowser = $true }
if (-not $BaseUrl) { $BaseUrl = $env:LUCA_BASE_URL }
if (-not $BaseUrl) { $BaseUrl = $LucaBaseUrlDefault }
if (-not $BackupDir) { $BackupDir = (Get-Location).Path }
$WorkDir = Join-Path ([IO.Path]::GetTempPath()) ('luca.' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $WorkDir | Out-Null

function Say([string]$Msg) { Write-Host "install-luca: $Msg" }
function Stop-Install([string]$Msg) {
    Write-Host "install-luca: ERROR: $Msg" -ForegroundColor Red
    Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
    exit 1
}

# Runs docker; stderr is shown, or hidden with -Quiet. The exit code is in $script:Rc.
function Invoke-Docker([string[]]$DockerArgs, [switch]$Quiet) {
    $eap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($Quiet) { $out = & docker @DockerArgs 2>$null } else { $out = & docker @DockerArgs }
    } finally { $ErrorActionPreference = $eap }
    $script:Rc = $LASTEXITCODE
    return $out
}

function Get-DetectedArch {
    $a = $env:PROCESSOR_ARCHITEW6432
    if (-not $a) { $a = $env:PROCESSOR_ARCHITECTURE }
    switch ("$a".ToUpper()) { 'AMD64' { return 'amd64' } 'ARM64' { return 'arm64' } default { return '' } }
}

# The one definition of the run command: docker run -d --name luc-analytics -p 127.0.0.1:8000:8000
# -v luc-analytics-data:/data luc-analytics, plus the restart policy and env file of an upgraded install.
function Start-LucaContainer([string]$Ip, [int]$HostPort, [string]$Vol, [string]$Restart, [string]$EnvFile) {
    if ($Ip) { $pub = "${Ip}:${HostPort}:8000" } else { $pub = "${HostPort}:8000" }
    $runArgs = @('run', '-d', '--name', $Name)
    if ($Restart) { $runArgs += @('--restart', $Restart) }
    if ($EnvFile) { $runArgs += @('--env-file', $EnvFile) }
    $runArgs += @('-p', $pub, '-v', "${Vol}:/data", $Image)
    Invoke-Docker $runArgs | Out-Null
    return ($script:Rc -eq 0)
}

function Wait-Healthy([string]$Ip, [int]$HostPort) {
    if (-not $Ip -or $Ip -eq '0.0.0.0' -or $Ip -eq '::') { $Ip = '127.0.0.1' }
    $deadline = (Get-Date).AddSeconds($HealthTimeout)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri "http://${Ip}:${HostPort}/api/health"
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Open-Url([string]$Url) {
    Say "Open LUC Analytics at: $Url"
    if (-not $NoBrowser) { try { Start-Process $Url } catch { } }
}

# The one place the link to the app is made: http://localhost:<port>/?access_key=<key> from the key in the
# container, or the bare URL when no key is readable. -Welcome adds &welcome=1 (the first-run link only).
function Get-AccessLink([int]$LinkPort, [switch]$Welcome) {
    $k = "$(Invoke-Docker @('exec', $Name, 'cat', '/data/state/access-key') -Quiet)".Trim()
    if ($script:Rc -ne 0 -or -not $k) { return "http://localhost:$LinkPort/" }
    if ($Welcome) { return "http://localhost:$LinkPort/?access_key=${k}&welcome=1" }
    return "http://localhost:$LinkPort/?access_key=$k"
}

# One shortcut file, readable only by the current user (the file holds the access key).
function Write-OneShortcut([string]$Dir, [string]$Link) {
    try {
        New-Item -ItemType Directory -Force $Dir | Out-Null
        $f = Join-Path $Dir 'LUC Analytics.url'
        [IO.File]::WriteAllText($f, "[InternetShortcut]`r`nURL=$Link`r`n")
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        & icacls.exe $f /inheritance:r /grant:r "${me}:(F)" | Out-Null
        if ($LASTEXITCODE -ne 0) { Remove-Item -Force $f -ErrorAction SilentlyContinue; throw 'icacls failed' }
        Say "Shortcut written: $f"
        return $true
    } catch { Say "Could not write the shortcut in ${Dir}: $($_.Exception.Message)"; return $false }
}

# The "LUC Analytics" shortcut on the Desktop and in the Start menu: always the key link without welcome=1.
function Write-Shortcut([string]$Link) {
    if ($NoShortcut) { return }
    $Link = $Link -replace '&welcome=1$', ''
    if ($Link -notmatch 'access_key=') {
        Say 'No shortcut written: the access key could not be read, and a link without it opens the locked page. Run this script again when the app runs.'
        return
    }
    $desk = $env:LUCA_DESKTOP_DIR
    if (-not $desk) { $desk = [Environment]::GetFolderPath('Desktop') }
    $menu = $env:LUCA_START_MENU_DIR
    if (-not $menu) { $menu = [Environment]::GetFolderPath('Programs') }
    $written = @(); $failed = 0
    foreach ($d in @($desk, $menu)) {
        if (-not $d) { continue }
        $f = Join-Path $d 'LUC Analytics.url'
        if (Write-OneShortcut $d $Link) { $written += $f } else { $failed++ }
    }
    if ($written.Count -gt 0 -and $failed -eq 0) {
        Say 'Your "LUC Analytics" shortcut is on your Desktop and in the Start menu. Keep it private: it holds your access key.'
    } elseif ($written.Count -gt 0) {
        Say ('Your "LUC Analytics" shortcut is written to ' + ($written -join ', ') + ' only; the other place could not be written (see above). Keep it private: it holds your access key.')
    } else {
        Say 'Could not create the shortcut. The app still runs; re-run this script to try again.'
    }
}

# Open-App: print and open the app link, then (re)write the shortcut.
function Open-App([int]$LinkPort, [switch]$Welcome) {
    $link = Get-AccessLink $LinkPort -Welcome:$Welcome
    if ($link -match 'access_key=') { Say 'Keep this link private: anyone with it can use the app.' }
    else { Say "Find the link with the access key with: docker logs $Name" }
    Open-Url $link
    Write-Shortcut $link
}

function Remove-OldImages([string]$Keep1, [string]$Keep2) {
    $lines = Invoke-Docker @('image', 'ls', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}', $Image)
    foreach ($line in @($lines)) {
        $parts = "$line".Split(' ')
        if ($parts.Count -lt 2 -or $parts[0] -like '*<none>*') { continue }
        if ($parts[1] -ne $Keep1 -and $parts[1] -ne $Keep2) {
            Say "Removing the old image $($parts[0])"
            Invoke-Docker @('image', 'rm', $parts[0]) -Quiet | Out-Null
            if ($script:Rc -ne 0) { Say "Could not remove $($parts[0]) (it is possibly in use)." }
        }
    }
}

function Test-Container([string]$N) {
    Invoke-Docker @('container', 'inspect', $N) -Quiet | Out-Null
    return ($script:Rc -eq 0)
}

# The parsed `docker image inspect` of an image, or $null.
function Get-ImageInfo([string]$Ref) {
    $json = Invoke-Docker @('image', 'inspect', $Ref) -Quiet
    if ($script:Rc -ne 0) { return $null }
    return @($json | Out-String | ConvertFrom-Json)[0]
}
function Get-BuildCommit($Info) {
    foreach ($e in @($Info.Config.Env)) { if ("$e" -like 'LUC_ANALYTICS_BUILD_COMMIT=*') { return "$e".Substring(27) } }
    return ''
}
# The edition of an image: its luc-analytics:<edition> tag (not latest or previous), else its build commit.
function Get-Edition($Info) {
    foreach ($t in @($Info.RepoTags)) {
        if ("$t" -match '^luc-analytics:(.+)$' -and $Matches[1] -ne 'latest' -and $Matches[1] -ne 'previous') { return $Matches[1] }
    }
    return 'build-' + (Get-BuildCommit $Info)
}

function Exit-Current([string]$Ver) {
    $c = @((Invoke-Docker @('container', 'inspect', $Name)) | Out-String | ConvertFrom-Json)[0]
    if (-not $c.State.Running) { Invoke-Docker @('start', $Name) | Out-Null }
    $hp = $PortDefault
    if ($c.HostConfig.PortBindings -and $c.HostConfig.PortBindings.'8000/tcp') { $hp = @($c.HostConfig.PortBindings.'8000/tcp')[0].HostPort }
    Say "LUC Analytics $Ver is already up to date. Nothing was downloaded. Use -Force to make the container again."
    Open-App ([int]$hp)
    Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
    exit 0
}

# 1. Docker: the command must exist and the engine must run.
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Stop-Install 'Docker is not installed. Install Docker Desktop, start it, then run this script again.'
}
$serverArch = "$(Invoke-Docker @('version', '--format', '{{.Server.Arch}}') -Quiet)".Trim()
if ($script:Rc -ne 0) {
    Stop-Install 'Docker does not run. Start Docker Desktop, wait until the engine runs, then run this script again.'
}
if ($Rollback -and $ImageFile) { Stop-Install 'Use -Rollback or -ImageFile, not both.' }

# 2. Architecture: PROCESSOR_ARCHITEW6432 first, so that x64 PowerShell on an ARM laptop finds arm64.
if (-not $Arch) {
    $Arch = Get-DetectedArch
    if (-not $Arch) { Stop-Install "Unknown processor type. Use -Arch amd64 or -Arch arm64." }
    if ($serverArch -and $serverArch -ne $Arch -and ($serverArch -eq 'amd64' -or $serverArch -eq 'arm64')) {
        Say "This computer reports $Arch, but the Docker engine runs $serverArch. The script uses $serverArch."
        $Arch = $serverArch
    }
}

$oldId = ''
if (Test-Container $Name) { $oldId = @((Invoke-Docker @('container', 'inspect', $Name)) | Out-String | ConvertFrom-Json)[0].Image }

# 3. The image to run: the previous one (-Rollback), a local file, or the edition of latest.json.
$newId = ''
$version = ''
$downloaded = $false
if ($Rollback) {
    if (-not $oldId) { Stop-Install 'LUC Analytics is not installed, so there is nothing to roll back.' }
    $prev = Get-ImageInfo $Previous
    if (-not $prev) { Stop-Install "There is no previous image on this computer ($Previous). Nothing was changed." }
    $newId = $prev.Id
    if ($newId -eq $oldId) { Stop-Install 'The previous image is the one that runs now. Nothing was changed.' }
    $version = Get-Edition $prev
    Say "Going back to the previous image $version"
    $Force = $true
} elseif (-not $ImageFile) {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch { }
    $BaseUrl = $BaseUrl.TrimEnd('/')
    $manifestFile = Join-Path $WorkDir 'latest.json'
    Say "Reading $BaseUrl/latest.json"
    try { Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/latest.json" -OutFile $manifestFile }
    catch {
        Stop-Install "Could not read $BaseUrl/latest.json, so the script cannot tell which edition is current. Make sure that you are online, or use -ImageFile. Nothing was changed."
    }
    try { $version = "$((Get-Content -Raw -LiteralPath $manifestFile | ConvertFrom-Json).$Arch.edition)" } catch { $version = '' }
    if ($version -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
        Stop-Install "Could not find the $Arch edition in $BaseUrl/latest.json (the file cannot be parsed). Nothing was changed."
    }
    Say "The current $Arch edition is $version"
    $tagInfo = Get-ImageInfo "${Image}:$version"
    if ($oldId -and -not $Force) {
        if ($tagInfo -and $tagInfo.Id -eq $oldId) { Exit-Current $version }
        $oldInfo = Get-ImageInfo $oldId
        if ($oldInfo) {
            $c = Get-BuildCommit $oldInfo
            if ($c -and $c -ne 'unknown' -and ($version -split '-')[-1] -eq $c) { Exit-Current $version }
        }
    }
    if ($tagInfo -and -not $Force) {
        $newId = $tagInfo.Id
        Say "The image ${Image}:$version is already on this computer. Nothing to download."
    } else {
        $file = "luc-analytics-latest-$Arch.tar.gz"
        $ImageFile = Join-Path $WorkDir $file
        $Sha256File = Join-Path $WorkDir "$file.sha256"
        $downloaded = $true
        Say "Downloading $BaseUrl/$Arch/$file.sha256"
        try { Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/$Arch/$file.sha256" -OutFile $Sha256File }
        catch { Stop-Install "Could not download $BaseUrl/$Arch/$file.sha256. Make sure that you are online, or use -ImageFile. Nothing was changed." }
        Say "Downloading $BaseUrl/$Arch/$file (approximately 300 MB)"
        try { Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/$Arch/$file" -OutFile $ImageFile }
        catch {
            Remove-Item -Force $ImageFile -ErrorAction SilentlyContinue
            Stop-Install "Could not download $BaseUrl/$Arch/$file. Make sure that you are online, or use -ImageFile. Nothing was changed."
        }
    }
} else {
    if (-not (Test-Path -LiteralPath $ImageFile -PathType Leaf)) { Stop-Install "The image file $ImageFile does not exist." }
    $ImageFile = (Resolve-Path -LiteralPath $ImageFile).Path
    if (-not $Sha256File) { $Sha256File = "$ImageFile.sha256" }
    if (-not (Test-Path -LiteralPath $Sha256File -PathType Leaf)) {
        Stop-Install "The checksum file $Sha256File does not exist. Put it next to the image file or use -Sha256File."
    }
    Say "Using the image file $ImageFile"
}

# 4. A file to load: check the hash ("hash  filename"; only the hash counts), load it, tag it with the edition.
if (-not $newId) {
    $expected = ''
    foreach ($line in (Get-Content -LiteralPath $Sha256File)) {
        if ("$line".Trim()) { $expected = ("$line".Trim() -split '\s+')[0].ToLower(); break }
    }
    if ($expected -notmatch '^[0-9a-f]{64}$') { Stop-Install "The checksum file $Sha256File does not contain a SHA-256 value. Nothing was changed." }
    Say "Checking $((Get-Item -LiteralPath $ImageFile).Length) bytes"
    $actual = (Get-FileHash -LiteralPath $ImageFile -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $expected) {
        if ($downloaded) { Remove-Item -Force $ImageFile -ErrorAction SilentlyContinue }
        Stop-Install 'The image file is not correct (checksum mismatch). Download it again. Nothing was changed.'
    }
    Say "Checksum OK ($actual)"
    $loadOut = Invoke-Docker @('load', '-i', $ImageFile)
    if ($script:Rc -ne 0) { Stop-Install 'docker load failed. Nothing was changed.' }
    if ($downloaded) { Remove-Item -Force $ImageFile -ErrorAction SilentlyContinue }
    $ref = ''
    foreach ($line in @($loadOut)) { if ("$line" -match '^Loaded image: (.+)$') { $ref = $Matches[1].Trim() } }
    if (-not $ref) { foreach ($line in @($loadOut)) { if ("$line" -match '^Loaded image ID: (.+)$') { $ref = $Matches[1].Trim() } } }
    if (-not $ref) { Stop-Install 'docker load did not report an image.' }
    $loadedInfo = Get-ImageInfo $ref
    if (-not $loadedInfo) { Stop-Install "Cannot read the loaded image $ref." }
    $newId = $loadedInfo.Id
    $loaded = ''
    if ($ref -match '^luc-analytics:(.+)$') { $loaded = $Matches[1] }
    if ($version -and $loaded -and $loaded -ne $version) {
        Stop-Install "The download folder changed during the download (latest.json says $version, the file is $loaded). Run the script again. Nothing was changed."
    }
    if (-not $version) { if ($loaded) { $version = $loaded } else { $version = Get-Edition $loadedInfo } }
    Invoke-Docker @('tag', $newId, "${Image}:$version") | Out-Null
    if ($script:Rc -ne 0) { Stop-Install 'docker tag failed.' }
    Say "Loaded ${Image}:$version"
}
$newInfo = Get-ImageInfo $newId
if ($newInfo -and $newInfo.Architecture -and $newInfo.Architecture -ne $Arch) {
    Stop-Install "The image is for $($newInfo.Architecture), but this computer needs $Arch. Get the $Arch image file."
}

# 5a. First install (no container): the docs' run command; the volume and the access key come on the first start.
if (-not $oldId) {
    Invoke-Docker @('tag', $newId, $Image) | Out-Null
    if ($script:Rc -ne 0) { Stop-Install 'docker tag failed.' }
    $hostPort = $PortDefault
    if ($Port -gt 0) { $hostPort = $Port }
    Say "Starting a new container $Name on port $hostPort (volume $Volume)"
    if (-not (Start-LucaContainer $HostIpDefault $hostPort $Volume '' '')) {
        Stop-Install "docker run failed. If port $hostPort is in use, run this script again with -Port 8080."
    }
    if (-not (Wait-Healthy $HostIpDefault $hostPort)) {
        Stop-Install "The app did not answer in $HealthTimeout seconds. Read the log with: docker logs $Name"
    }
    if ($PruneOld) { Remove-OldImages $newId $newId }
    Say "LUC Analytics $version is installed."
    Open-App ([int]$hostPort) -Welcome
    Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
    exit 0
}

# 5b. Replace the container: read the settings of the old one.
if ($newId -eq $oldId -and -not $Force) { Exit-Current $version }
$old = @((Invoke-Docker @('container', 'inspect', $Name)) | Out-String | ConvertFrom-Json)[0]
$oldIp = $HostIpDefault
$oldPort = $PortDefault
$bindings = $null
if ($old.HostConfig.PortBindings) { $bindings = $old.HostConfig.PortBindings.'8000/tcp' }
if ($bindings) {
    $oldIp = "$(@($bindings)[0].HostIp)"
    $oldPort = [int]@($bindings)[0].HostPort
}
if ($Port -gt 0) { $oldPort = $Port }
$oldVol = $Volume
foreach ($m in @($old.Mounts)) {
    if ($m.Destination -eq '/data') { if ($m.Type -eq 'bind') { $oldVol = $m.Source } else { $oldVol = $m.Name } }
}
$restart = "$($old.HostConfig.RestartPolicy.Name)"
if ($restart -eq 'no') { $restart = '' }
if ($restart -and [int]$old.HostConfig.RestartPolicy.MaximumRetryCount -gt 0) {
    $restart = "${restart}:$($old.HostConfig.RestartPolicy.MaximumRetryCount)"
}
$running = [bool]$old.State.Running
$oldInfo = Get-ImageInfo $oldId
$oldVersion = 'build-unknown'
if ($oldInfo) { $oldVersion = Get-Edition $oldInfo }
if (Test-Container $BackupName) {
    Stop-Install "A container $BackupName exists from an earlier upgrade. Remove it (docker rm $BackupName) or rename it, then run this script again. Nothing was changed."
}

# Your settings in the environment (for example LUC_ANALYTICS_ACCESS_KEY): the container's variables that
# the old image does not set. They go to the new container in a private file, not on the command line.
$containerEnv = @($old.Config.Env | Where-Object { $_ })
if ($oldInfo) {
    $imageEnv = @($oldInfo.Config.Env)
    $userEnv = @($containerEnv | Where-Object { $imageEnv -notcontains $_ })
} else {
    $userEnv = @($containerEnv | Where-Object { $_ -like 'LUC_ANALYTICS_*' -and $_ -notmatch '^LUC_ANALYTICS_(CONFIG|STATE_DIR|BUILD_COMMIT)=' })
}
$envFile = ''
if ($userEnv.Count -gt 0) {
    $envFile = Join-Path $WorkDir 'env.user'
    [IO.File]::WriteAllLines($envFile, [string[]]$userEnv, (New-Object Text.UTF8Encoding $false))
    Say ("Keeping your environment settings: " + (($userEnv | ForEach-Object { $_.Split('=')[0] }) -join ' '))
}

Say "Stopping $Name"
Invoke-Docker @('stop', $Name) | Out-Null
if ($script:Rc -ne 0) { Stop-Install 'docker stop failed.' }
$backupFile = ''
if (-not $NoBackup) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    $BackupDir = (Resolve-Path -LiteralPath $BackupDir).Path
    $backupFile = 'luc-analytics-data-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.tgz'
    Say "Writing the backup $(Join-Path $BackupDir $backupFile)"
    Invoke-Docker @('run', '--rm', '--user', '0', '--entrypoint', 'tar', '-v', "${oldVol}:/data", '-v', "${BackupDir}:/backup",
        $oldId, '-C', '/data', '-czf', "/backup/$backupFile", '.') | Out-Null
    if ($script:Rc -ne 0) {
        Invoke-Docker @('start', $Name) -Quiet | Out-Null
        Stop-Install 'The backup failed. The old container runs again. Nothing was changed.'
    }
}
Invoke-Docker @('rename', $Name, $BackupName) | Out-Null
if ($script:Rc -ne 0) {
    Invoke-Docker @('start', $Name) -Quiet | Out-Null
    Stop-Install 'docker rename failed. Nothing was changed.'
}

function Invoke-Rollback {
    Say 'The new version did not start correctly. Going back to the old container.'
    Invoke-Docker @('logs', '--tail', '30', $Name) -Quiet | ForEach-Object { Write-Host "    $_" }
    Invoke-Docker @('rm', '-f', $Name) -Quiet | Out-Null
    Invoke-Docker @('rename', $BackupName, $Name) | Out-Null
    Invoke-Docker @('tag', $oldId, $Image) -Quiet | Out-Null
    if ($running) { Invoke-Docker @('start', $Name) | Out-Null }
    Say "ROLLED BACK: the old container $Name is back, with the same volume."
    if ($backupFile) {
        Say "If the old version shows errors with your data, restore the backup $(Join-Path $BackupDir $backupFile) (see the user guide, `"Upgrade to a new image`")."
    }
    Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
    exit 1
}

Invoke-Docker @('tag', $newId, $Image) | Out-Null
if ($script:Rc -ne 0) { Invoke-Rollback }
Say "Starting $version in a new container $Name (port $oldPort, volume $oldVol)"
if (-not (Start-LucaContainer $oldIp $oldPort $oldVol $restart $envFile)) { Invoke-Rollback }
if (-not (Wait-Healthy $oldIp $oldPort)) { Invoke-Rollback }
Invoke-Docker @('rm', $BackupName) | Out-Null
if ($script:Rc -ne 0) { Say "Could not remove the container $BackupName. Remove it later with: docker rm $BackupName" }
if ($oldId -ne $newId) {
    Invoke-Docker @('tag', $oldId, $Previous) | Out-Null
    if ($script:Rc -ne 0) { Say "Could not tag the previous image as $Previous." }
}
if ($PruneOld) {
    $keep = $oldId
    $prevInfo = Get-ImageInfo $Previous
    if ($prevInfo) { $keep = $prevInfo.Id }
    Remove-OldImages $newId $keep
}
if ($oldId -eq $newId) {
    Say "LUC Analytics $version runs in a new container."
} elseif ($Rollback) {
    Say "LUC Analytics is back on $version. To go to $oldVersion again, run this script with -Rollback."
} else {
    Say "LUC Analytics is upgraded to $version. The previous image ($oldVersion) stays: to go back, run this script with -Rollback."
}
if ($backupFile) { Say "Backup of your data: $(Join-Path $BackupDir $backupFile)" }
Open-App ([int]$oldPort)
Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
exit 0
