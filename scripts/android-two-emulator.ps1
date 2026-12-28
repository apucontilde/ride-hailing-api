<#
.SYNOPSIS
  Run the Maestro Android suite on two distinct emulators (rider + driver).

.DESCRIPTION
  Two-emulator counterpart to `npm run test:android` (which stays the unchanged
  single-emulator 2/2 gate). This runner:
    1. resolves distinct rider/driver serials (env ANDROID_SERIAL_RIDER /
       ANDROID_SERIAL_DRIVER -> adb devices -> defaults emulator-5554 /
       emulator-5556) and fails early unless two ready emulators exist;
    2. reuses a listening API at -ApiBase or starts
       `go run ./cmd/e2eserver -addr :8099` (stopped on exit only if started
       here);
    3. runs `maestro --device <serial> test <flow>` for the rider flow on the
       rider emulator and, by default, the driver flow on the driver emulator
       concurrently, or replaces the driver flow with
       scripts/android-geo-track.ps1 (-DriverSide track);
    4. captures per-job logs and exit codes, tears down remaining jobs and the
       API it started;
    5. on failure prints `adb devices -l` and the last host-injected fix per role
       from the token-free state files, plus log paths/tails.

  `maestro 2.13.0` requires the global `--device <serial>` flag before `test`.

.PARAMETER RiderSerial
  Rider emulator serial override. Also ANDROID_SERIAL_RIDER.

.PARAMETER DriverSerial
  Driver emulator serial override. Also ANDROID_SERIAL_DRIVER.

.PARAMETER Adb
  adb executable path (default ADB env -> PATH -> LOCALAPPDATA SDK).

.PARAMETER ApiBase
  API origin (default http://127.0.0.1:8099).

.PARAMETER DriverSide
  driver-core (default) runs maestro/driver-core.yaml on the driver emulator;
  track runs scripts/android-geo-track.ps1 on the driver emulator instead (use
  with a custom -RiderFlow that logs into host-known accounts and -TrackEmail/
  -TrackPassword or env); none skips the driver side.

.PARAMETER RiderFlow
  Flow path relative to e2e/ (default maestro/rider-core.yaml). Empty skips.

.PARAMETER DriverFlow
  Flow path relative to e2e/ (default maestro/driver-core.yaml). Used with
  -DriverSide driver-core.

.PARAMETER TrackRole
  driver (default) or rider: role whose emulator the track loop moves/reads.

.PARAMETER TrackEmail
  Track account email; env ANDROID_GEO_TRACK_EMAIL / E2E_DRIVER_EMAIL /
  E2E_RIDER_EMAIL. Never logged or written to state.

.PARAMETER TrackPassword
  Track account password; env ANDROID_GEO_TRACK_PASSWORD / E2E_DRIVER_PASSWORD /
  E2E_RIDER_PASSWORD / E2E_PASSWORD. Never logged or written to state.

.PARAMETER SpeedMps
  Approach speed passed to android-geo-track.ps1.

.PARAMETER DurationMs
  Approach duration passed to android-geo-track.ps1.

.PARAMETER Steps
  Approach steps passed to android-geo-track.ps1.

.PARAMETER IntervalSec
  Refresh interval passed to android-geo-track.ps1 (<= 10).

.PARAMETER DurationSec
  Hold duration after arrival passed to android-geo-track.ps1.

.PARAMETER ThenComplete
  Pass -ThenComplete to android-geo-track.ps1 (driver role, driverless-rider
  flows).

.PARAMETER NoStartApi
  Do not start cmd/e2eserver; fail if -ApiBase is not listening.

.PARAMETER LogDir
  Directory for job logs (default a fresh temp directory). Printed on start.

.PARAMETER StateDir
  Directory for track state files (default <LogDir>\state).

.PARAMETER TimeoutSec
  Overall job timeout in seconds (default 600).

.PARAMETER DryRun
  Print resolved serials and planned commands without calling adb/API/maestro.

.PARAMETER Help
  Show help.
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RiderSerial = '',
    [string]$DriverSerial = '',
    [string]$Adb = '',
    [string]$ApiBase = 'http://127.0.0.1:8099',
    [ValidateSet('driver-core', 'track', 'none')]
    [string]$DriverSide = 'driver-core',
    [string]$RiderFlow = 'maestro/rider-core.yaml',
    [string]$DriverFlow = 'maestro/driver-core.yaml',
    [ValidateSet('driver', 'rider')]
    [string]$TrackRole = 'driver',
    [string]$TrackEmail = '',
    [string]$TrackPassword = '',
    [double]$SpeedMps = 0,
    [double]$DurationMs = 5000,
    [int]$Steps = 20,
    [double]$IntervalSec = 10,
    [double]$DurationSec = 0,
    [double]$NudgeMeters = 5,
    [switch]$ThenComplete,
    [switch]$NoStartApi,
    [string]$LogDir = '',
    [string]$StateDir = '',
    [double]$TimeoutSec = 600,
    [double]$ApiReadyTimeoutSec = 90,
    [switch]$DryRun,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'android-geo-lib.ps1')

function Show-AndroidPairHelp {
    Write-Host @'
scripts/android-two-emulator.ps1 - two-emulator Android/Maestro runner

Runs the existing rider flow on the rider emulator and the driver flow (or the
host-side android-geo-track loop) on the distinct driver emulator. The
single-emulator `npm run test:android` gate is unchanged. Each Maestro flow is
launched as: maestro --device <serial> test <flow> (2.13.0 needs --device
before test).

Usage:
  pwsh -File scripts/android-two-emulator.ps1 [options]
  npm run test:android:pair

Emulator mapping:
  -RiderSerial / -DriverSerial, then env ANDROID_SERIAL_RIDER /
  ANDROID_SERIAL_DRIVER, then ready `adb devices` (prefers emulator-5554 /
  emulator-5556), then defaults emulator-5554 / emulator-5556. Both roles must
  resolve to distinct, ready emulators or the runner fails before starting.

Options:
  -DriverSide driver-core|track|none  driver flow (default) or track loop/none
  -RiderFlow <path>                    relative to e2e/ (default maestro/rider-core.yaml)
  -DriverFlow <path>                   relative to e2e/ (default maestro/driver-core.yaml)
  -TrackRole driver|rider              track role (default driver)
  -TrackEmail / -TrackPassword         track credentials (or env; never logged)
  -SpeedMps / -DurationMs / -Steps / -IntervalSec / -DurationSec / -NudgeMeters / -ThenComplete
  -ApiBase <url>                       default http://127.0.0.1:8099
  -NoStartApi                          require an already-listening API
  -LogDir / -StateDir                  logs and token-free last-fix state files
  -TimeoutSec <s>                      overall job timeout (default 600)
  -DryRun                              print serials/commands; no adb/API/maestro
  -Help                                show help

Examples:
  npm run test:android:pair
  pwsh -File scripts/android-two-emulator.ps1 -DryRun
  pwsh -File scripts/android-two-emulator.ps1 -DriverSide none -RiderFlow maestro/rider-core.yaml
  pwsh -File scripts/android-two-emulator.ps1 -DriverSide track -RiderFlow maestro/my-rider-flow.yaml -TrackEmail rider@test.com -TrackPassword SecurePass1
'@
}

function Format-ProcessArgument {
    param([string]$Value)
    if ($null -eq $Value -or $Value -eq '') { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    $escaped = $Value -replace '(\\*)"', '$1$1\"'
    if ($escaped -match '\\+$') { $escaped = $escaped + $escaped }
    return '"' + $escaped + '"'
}

function Join-ProcessArguments {
    param([string[]]$ArgumentList = @())
    $parts = @()
    foreach ($argument in $ArgumentList) {
        $parts += (Format-ProcessArgument -Value $argument)
    }
    return ($parts -join ' ')
}

function Resolve-CommandFilePath {
    param([parameter(Mandatory = $true)][string]$Name)
    $command = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { return $null }
    if ($command.Path) { return $command.Path }
    if ($command.Source) { return $command.Source }
    return $command.Definition
}

function Start-LoggedProcess {
    param(
        [parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [string]$WorkingDirectory = '',
        [parameter(Mandatory = $true)][string]$OutLog,
        [parameter(Mandatory = $true)][string]$ErrLog
    )
    $outDir = Split-Path -Parent $OutLog
    if ($outDir -and -not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
    $joined = Join-ProcessArguments -ArgumentList $ArgumentList
    $startParams = @{
        RedirectStandardOutput = $OutLog
        RedirectStandardError = $ErrLog
        WindowStyle = 'Hidden'
        PassThru = $true
    }
    if ($WorkingDirectory) { $startParams['WorkingDirectory'] = $WorkingDirectory }
    if ($FilePath -match '\.(cmd|bat)$') {
        $comspec = $env:ComSpec
        if (-not $comspec) { $comspec = 'cmd.exe' }
        $quoted = '"' + $FilePath + '"'
        if ($joined) { $quoted = $quoted + ' ' + $joined }
        $startParams['FilePath'] = $comspec
        $startParams['ArgumentList'] = @('/d', '/s', '/c', ('"' + $quoted + '"'))
    } else {
        $startParams['FilePath'] = $FilePath
        $startParams['ArgumentList'] = @($ArgumentList)
    }
    return (Start-Process @startParams)
}

function Test-ProcessHasExited {
    param($Process)
    if ($null -eq $Process) { return $true }
    try {
        return [bool]$Process.HasExited
    } catch {
        return $true
    }
}

function Get-ProcessExitCodeSafe {
    param($Process)
    if ($null -eq $Process) { return $null }
    try {
        if ($Process.HasExited) { return [int]$Process.ExitCode }
    } catch {
        return $null
    }
    return $null
}

function Stop-ProcessTree {
    param([int]$ProcessId)
    if ($ProcessId -le 0) { return }
    $isWindows = ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
    if ($isWindows) {
        try {
            $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
            if (Test-Path -LiteralPath $taskkill) {
                & $taskkill /PID $ProcessId /T /F 2>&1 | Out-Null
            } else {
                Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
            }
        } catch {
            try { Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue } catch { }
        }
    } else {
        try { Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue } catch { }
    }
}

function Get-LogTail {
    param([string]$Path, [int]$Lines = 20)
    if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)) { return '' }
    try {
        $content = @(Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction Stop)
        return ($content -join "`n")
    } catch {
        return ''
    }
}

function Test-AndroidApiListening {
    param([string]$Base)
    $response = Invoke-AndroidGeoHttp -Method GET -Uri ($Base + '/health') -TimeoutSec 1
    return [bool]$response.Ok
}

function Resolve-TrackCredentialValue {
    param([string]$Provided, [string[]]$EnvNames)
    if (-not [string]::IsNullOrWhiteSpace($Provided)) { return $Provided }
    foreach ($name in $EnvNames) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if (-not [string]::IsNullOrWhiteSpace($value)) { return $value }
    }
    return ''
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$e2eDir = Join-Path $repoRoot 'e2e'
$apiBaseValue = $ApiBase.Trim()
while ($apiBaseValue.EndsWith('/')) { $apiBaseValue = $apiBaseValue.Substring(0, $apiBaseValue.Length - 1) }
if ([string]::IsNullOrWhiteSpace($apiBaseValue)) { $apiBaseValue = 'http://127.0.0.1:8099' }

try {
    if ($Help) {
        Show-AndroidPairHelp
        exit 0
    }
    if ($IntervalSec -le 0.0 -or [double]::IsNaN($IntervalSec) -or [double]::IsInfinity($IntervalSec) -or $IntervalSec -gt 10.0) {
        throw '-IntervalSec must be > 0 and <= 10 seconds'
    }
    if ($Steps -lt 1) { throw '-Steps must be >= 1' }
    if ($TimeoutSec -le 0.0 -or [double]::IsNaN($TimeoutSec) -or [double]::IsInfinity($TimeoutSec)) { throw '-TimeoutSec must be > 0' }
    if ($ApiReadyTimeoutSec -le 0.0 -or [double]::IsNaN($ApiReadyTimeoutSec) -or [double]::IsInfinity($ApiReadyTimeoutSec)) { throw '-ApiReadyTimeoutSec must be > 0' }
    if ($DurationMs -lt 0.0 -or [double]::IsNaN($DurationMs) -or [double]::IsInfinity($DurationMs)) { throw '-DurationMs must be >= 0' }
    if ($SpeedMps -lt 0.0 -or [double]::IsNaN($SpeedMps) -or [double]::IsInfinity($SpeedMps)) { throw '-SpeedMps must be >= 0' }
    if ($DurationSec -lt 0.0 -or [double]::IsNaN($DurationSec) -or [double]::IsInfinity($DurationSec)) { throw '-DurationSec must be >= 0' }
    if ($NudgeMeters -lt 0.0 -or [double]::IsNaN($NudgeMeters) -or [double]::IsInfinity($NudgeMeters)) { throw '-NudgeMeters must be >= 0' }

    $uri = $null
    try { $uri = [Uri]$apiBaseValue } catch { throw "-ApiBase must be an absolute http(s) URL (got '$ApiBase')" }
    if ($uri.Scheme -ne 'http' -and $uri.Scheme -ne 'https') {
        throw "-ApiBase must be an absolute http(s) URL (got '$ApiBase')"
    }
    $apiPort = if ($uri.Port -gt 0) { $uri.Port } else { 8099 }

    $trackEmailResolved = Resolve-TrackCredentialValue -Provided $TrackEmail -EnvNames @('ANDROID_GEO_TRACK_EMAIL', $(if ($TrackRole -eq 'driver') { 'E2E_DRIVER_EMAIL' } else { 'E2E_RIDER_EMAIL' }))
    $trackPasswordResolved = Resolve-TrackCredentialValue -Provided $TrackPassword -EnvNames @('ANDROID_GEO_TRACK_PASSWORD', $(if ($TrackRole -eq 'driver') { 'E2E_DRIVER_PASSWORD' } else { 'E2E_RIDER_PASSWORD' }), 'E2E_PASSWORD')

    if ($DryRun) {
        $map = Resolve-AndroidGeoRoleMap -RiderSerial $RiderSerial -DriverSerial $DriverSerial -NoAdb -RequireDistinct
        Write-Host ("[dry-run] rider  serial={0} (source: {1})" -f $map.RiderSerial, $map.RiderSource)
        Write-Host ("[dry-run] driver serial={0} (source: {1})" -f $map.DriverSerial, $map.DriverSource)
        Write-Host ("[dry-run] API: reuse {0} if listening, else go run ./cmd/e2eserver -addr :{1}" -f $apiBaseValue, $apiPort)
        if (-not [string]::IsNullOrWhiteSpace($RiderFlow)) {
            Write-Host ("[dry-run] (cwd e2e) maestro --device {0} test {1}" -f $map.RiderSerial, $RiderFlow)
        }
        if ($DriverSide -eq 'driver-core' -and -not [string]::IsNullOrWhiteSpace($DriverFlow)) {
            Write-Host ("[dry-run] (cwd e2e) maestro --device {0} test {1}" -f $map.DriverSerial, $DriverFlow)
        } elseif ($DriverSide -eq 'track') {
            $trackSerial = if ($TrackRole -eq 'rider') { $map.RiderSerial } else { $map.DriverSerial }
            $emailDisplay = if ($trackEmailResolved) { $trackEmailResolved } else { '<email>' }
            $passwordDisplay = if ($trackPasswordResolved) { '<redacted>' } else { '<password>' }
            $stateDirDisplay = if ($StateDir) { $StateDir } else { '<LogDir>\state' }
            $trackStateDisplay = Join-Path $stateDirDisplay ("android-geo-{0}.json" -f $TrackRole)
            $trackArgs = @(
                '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'android-geo-track.ps1'),
                '-Role', $TrackRole,
                '-Serial', $trackSerial,
                '-ApiBase', $apiBaseValue,
                '-Email', $emailDisplay,
                '-Password', $passwordDisplay,
                '-SpeedMps', (Format-AndroidGeoNumber -Value $SpeedMps),
                '-DurationMs', (Format-AndroidGeoNumber -Value $DurationMs),
                '-Steps', [string]$Steps,
                '-IntervalSec', (Format-AndroidGeoNumber -Value $IntervalSec),
                '-DurationSec', (Format-AndroidGeoNumber -Value $DurationSec),
                '-NudgeMeters', (Format-AndroidGeoNumber -Value $NudgeMeters),
                '-StateFile', $trackStateDisplay
            )
            if ($ThenComplete) { $trackArgs += '-ThenComplete' }
            Write-Host ("[dry-run] pwsh " + (Join-ProcessArguments -ArgumentList $trackArgs))
        }
        exit 0
    }

    $script:PairAdbPath = ''
    $script:PairLogDir = $LogDir
    $script:PairStateDir = $StateDir
    $script:PairApiBase = $apiBaseValue
    $script:PairDiagnostics = $false

    $script:PairAdbPath = Resolve-AndroidGeoAdbPath -AdbOverride $Adb
    $rawDevices = Get-AndroidGeoDevicesListing -AdbPath $script:PairAdbPath
    $devices = @(ConvertFrom-AndroidGeoDevicesOutput -Text $rawDevices)
    $riderSerialValue = ''
    $driverSerialValue = ''
    try {
        $map = Resolve-AndroidGeoRoleMap -RiderSerial $RiderSerial -DriverSerial $DriverSerial -Devices $devices -RequireDistinct
        $riderSerialValue = $map.RiderSerial
        $driverSerialValue = $map.DriverSerial
        if ($riderSerialValue -eq $driverSerialValue) {
            throw "rider and driver must resolve to distinct emulator serials (both resolved to '$riderSerialValue')"
        }
        foreach ($serial in @($riderSerialValue, $driverSerialValue)) {
            if ($serial -notlike 'emulator-*') {
                throw "Only Android emulators are supported by adb emu geo fix (serial '$serial' is not emulator-*)."
            }
        }
        $null = Assert-AndroidGeoDeviceReady -AdbPath $script:PairAdbPath -Serial $riderSerialValue -Devices $devices
        $null = Assert-AndroidGeoDeviceReady -AdbPath $script:PairAdbPath -Serial $driverSerialValue -Devices $devices
    } catch {
        Write-Host 'adb devices -l:'
        Write-Host $rawDevices
        $riderDisplay = if ($riderSerialValue) { $riderSerialValue } else { '<unresolved>' }
        $driverDisplay = if ($driverSerialValue) { $driverSerialValue } else { '<unresolved>' }
        throw "Two distinct ready emulators are required (rider=$riderDisplay, driver=$driverDisplay): $($_.Exception.Message)"
    }

    if (-not $LogDir) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $script:PairLogDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ride-hailing-android-pair-$stamp")
    }
    if (-not (Test-Path -LiteralPath $script:PairLogDir)) {
        New-Item -ItemType Directory -Path $script:PairLogDir -Force | Out-Null
    }
    $script:PairLogDir = (Resolve-Path -LiteralPath $script:PairLogDir).Path
    if (-not $StateDir) {
        $script:PairStateDir = Join-Path $script:PairLogDir 'state'
    }
    if (-not (Test-Path -LiteralPath $script:PairStateDir)) {
        New-Item -ItemType Directory -Path $script:PairStateDir -Force | Out-Null
    }
    $script:PairStateDir = (Resolve-Path -LiteralPath $script:PairStateDir).Path

    Write-Host ("[pair] rider={0} ({1}) driver={2} ({3})" -f $riderSerialValue, $map.RiderSource, $driverSerialValue, $map.DriverSource)
    Write-Host ("[pair] logs: {0}" -f $script:PairLogDir)
    Write-Host ("[pair] state: {0}" -f $script:PairStateDir)

    $script:PairJobs = @()
    $apiProc = $null
    $startedApi = $false
    $pairExitCode = 0
    $pairTimedOut = $false
    $pairFailFast = $false

    try {
        if (Test-AndroidApiListening -Base $apiBaseValue) {
            Write-Host ("[pair] API already listening at {0}" -f $apiBaseValue)
        } elseif ($NoStartApi) {
            throw "API is not listening at $apiBaseValue and -NoStartApi was set."
        } else {
            $goPath = Resolve-CommandFilePath -Name 'go'
            if (-not $goPath) {
                throw 'go was not found on PATH; install Go or start cmd/e2eserver manually with -NoStartApi.'
            }
            $apiOutLog = Join-Path $script:PairLogDir 'e2eserver.out.log'
            $apiErrLog = Join-Path $script:PairLogDir 'e2eserver.err.log'
            Write-Host ("[pair] starting go run ./cmd/e2eserver -addr :{0} (log: {1})" -f $apiPort, $apiOutLog)
            $apiProc = Start-LoggedProcess -FilePath $goPath -ArgumentList @('run', './cmd/e2eserver', '-addr', (':' + $apiPort)) -WorkingDirectory $repoRoot -OutLog $apiOutLog -ErrLog $apiErrLog
            $startedApi = $true
            $readyDeadline = (Get-Date).AddSeconds($ApiReadyTimeoutSec)
            $ready = $false
            while ((Get-Date) -lt $readyDeadline) {
                if (Test-ProcessHasExited -Process $apiProc) {
                    $code = Get-ProcessExitCodeSafe -Process $apiProc
                    throw "e2eserver exited before becoming ready (exit $code). stderr: $(Get-LogTail -Path $apiErrLog -Lines 20)"
                }
                if (Test-AndroidApiListening -Base $apiBaseValue) { $ready = $true; break }
                Start-Sleep -Milliseconds 500
            }
            if (-not $ready) {
                throw "e2eserver did not become ready at $apiBaseValue within $ApiReadyTimeoutSec s (stderr: $(Get-LogTail -Path $apiErrLog -Lines 20))"
            }
            Write-Host ("[pair] e2eserver ready at {0}" -f $apiBaseValue)
        }

        $pwshExe = if ($PSVersionTable.PSVersion.Major -ge 6) { Join-Path $PSHOME 'pwsh.exe' } else { Join-Path $PSHOME 'powershell.exe' }
        if (-not (Test-Path -LiteralPath $pwshExe)) {
            try { $pwshExe = (Get-Process -Id $PID).Path } catch { $pwshExe = 'powershell.exe' }
        }

        $maestroPath = $null
        if ((-not [string]::IsNullOrWhiteSpace($RiderFlow)) -or ($DriverSide -eq 'driver-core' -and -not [string]::IsNullOrWhiteSpace($DriverFlow))) {
            $maestroPath = Resolve-CommandFilePath -Name 'maestro'
            if (-not $maestroPath) {
                throw 'maestro was not found on PATH (Maestro 2.13.0 is required for the Android gates).'
            }
        }

        if (-not [string]::IsNullOrWhiteSpace($RiderFlow)) {
            $flowPath = if ([System.IO.Path]::IsPathRooted($RiderFlow)) { $RiderFlow } else { Join-Path $e2eDir $RiderFlow }
            if (-not (Test-Path -LiteralPath $flowPath -PathType Leaf)) {
                throw "rider flow not found: $flowPath"
            }
            $outLog = Join-Path $script:PairLogDir 'rider-flow.log'
            $errLog = Join-Path $script:PairLogDir 'rider-flow.err.log'
            $proc = Start-LoggedProcess -FilePath $maestroPath -ArgumentList @('--device', $riderSerialValue, 'test', $RiderFlow) -WorkingDirectory $e2eDir -OutLog $outLog -ErrLog $errLog
            $script:PairJobs += @{ Name = 'rider-flow'; Serial = $riderSerialValue; Process = $proc; OutLog = $outLog; ErrLog = $errLog; ExitCode = $null; TimedOut = $false }
            Write-Host ("[pair] started rider-flow on {0}: maestro --device {1} test {2} (log: {3})" -f $riderSerialValue, $riderSerialValue, $RiderFlow, $outLog)
        }

        if ($DriverSide -eq 'driver-core' -and -not [string]::IsNullOrWhiteSpace($DriverFlow)) {
            $flowPath = if ([System.IO.Path]::IsPathRooted($DriverFlow)) { $DriverFlow } else { Join-Path $e2eDir $DriverFlow }
            if (-not (Test-Path -LiteralPath $flowPath -PathType Leaf)) {
                throw "driver flow not found: $flowPath"
            }
            $outLog = Join-Path $script:PairLogDir 'driver-flow.log'
            $errLog = Join-Path $script:PairLogDir 'driver-flow.err.log'
            $proc = Start-LoggedProcess -FilePath $maestroPath -ArgumentList @('--device', $driverSerialValue, 'test', $DriverFlow) -WorkingDirectory $e2eDir -OutLog $outLog -ErrLog $errLog
            $script:PairJobs += @{ Name = 'driver-flow'; Serial = $driverSerialValue; Process = $proc; OutLog = $outLog; ErrLog = $errLog; ExitCode = $null; TimedOut = $false }
            Write-Host ("[pair] started driver-flow on {0}: maestro --device {1} test {2} (log: {3})" -f $driverSerialValue, $driverSerialValue, $DriverFlow, $outLog)
        } elseif ($DriverSide -eq 'track') {
            $trackScript = Join-Path $PSScriptRoot 'android-geo-track.ps1'
            if (-not (Test-Path -LiteralPath $trackScript -PathType Leaf)) { throw "track script missing: $trackScript" }
            if ([string]::IsNullOrWhiteSpace($trackEmailResolved)) {
                throw 'DriverSide track requires -TrackEmail or ANDROID_GEO_TRACK_EMAIL / E2E_DRIVER_EMAIL / E2E_RIDER_EMAIL.'
            }
            if ([string]::IsNullOrWhiteSpace($trackPasswordResolved)) {
                throw 'DriverSide track requires -TrackPassword or ANDROID_GEO_TRACK_PASSWORD / E2E_DRIVER_PASSWORD / E2E_RIDER_PASSWORD / E2E_PASSWORD.'
            }
            $trackSerial = if ($TrackRole -eq 'rider') { $riderSerialValue } else { $driverSerialValue }
            $stateFile = Join-Path $script:PairStateDir ("android-geo-{0}.json" -f $TrackRole)
            $trackArgs = @(
                '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $trackScript,
                '-Role', $TrackRole,
                '-Serial', $trackSerial,
                '-ApiBase', $apiBaseValue,
                '-Email', $trackEmailResolved,
                '-Password', $trackPasswordResolved,
                '-SpeedMps', (Format-AndroidGeoNumber -Value $SpeedMps),
                '-DurationMs', (Format-AndroidGeoNumber -Value $DurationMs),
                '-Steps', [string]$Steps,
                '-IntervalSec', (Format-AndroidGeoNumber -Value $IntervalSec),
                '-DurationSec', (Format-AndroidGeoNumber -Value $DurationSec),
                '-NudgeMeters', (Format-AndroidGeoNumber -Value $NudgeMeters),
                '-StateFile', $stateFile
            )
            if ($ThenComplete) { $trackArgs += '-ThenComplete' }
            $outLog = Join-Path $script:PairLogDir 'track.log'
            $errLog = Join-Path $script:PairLogDir 'track.err.log'
            $proc = Start-LoggedProcess -FilePath $pwshExe -ArgumentList $trackArgs -WorkingDirectory $repoRoot -OutLog $outLog -ErrLog $errLog
            $script:PairJobs += @{ Name = 'track'; Serial = $trackSerial; Process = $proc; OutLog = $outLog; ErrLog = $errLog; ExitCode = $null; TimedOut = $false }
            Write-Host ("[pair] started track ({0}) on {1} (log: {2})" -f $TrackRole, $trackSerial, $outLog)
        }

        if ($script:PairJobs.Count -eq 0) {
            throw 'No jobs configured (RiderFlow empty and DriverSide none).'
        }

        $jobsDeadline = (Get-Date).AddSeconds($TimeoutSec)
        while ($true) {
            $anyRunning = $false
            foreach ($job in $script:PairJobs) {
                if (-not (Test-ProcessHasExited -Process $job.Process)) {
                    $anyRunning = $true
                }
            }
            if (-not $anyRunning) { break }
            if ((Get-Date) -ge $jobsDeadline) {
                $pairTimedOut = $true
                break
            }
            foreach ($job in $script:PairJobs) {
                if (Test-ProcessHasExited -Process $job.Process) {
                    $job.ExitCode = Get-ProcessExitCodeSafe -Process $job.Process
                    if ($null -ne $job.ExitCode -and $job.ExitCode -ne 0) {
                        $pairFailFast = $true
                        break
                    }
                }
            }
            if ($pairFailFast) { break }
            Start-Sleep -Milliseconds 500
        }

        if ($pairTimedOut) {
            foreach ($job in $script:PairJobs) {
                if (-not (Test-ProcessHasExited -Process $job.Process)) {
                    $job.TimedOut = $true
                    Stop-ProcessTree -ProcessId $job.Process.Id
                }
            }
        }
    } catch {
        $pairExitCode = 1
        [Console]::Error.WriteLine("[pair] ERROR: " + $_.Exception.Message)
    } finally {
        foreach ($job in $script:PairJobs) {
            if (-not (Test-ProcessHasExited -Process $job.Process)) {
                Stop-ProcessTree -ProcessId $job.Process.Id
            }
            if ($null -eq $job.ExitCode) {
                $job.ExitCode = Get-ProcessExitCodeSafe -Process $job.Process
            }
        }
        if ($startedApi -and $null -ne $apiProc) {
            if (-not (Test-ProcessHasExited -Process $apiProc)) {
                Stop-ProcessTree -ProcessId $apiProc.Id
            }
        }
    }

    foreach ($job in $script:PairJobs) {
        Write-Host ("[pair] job {0} serial={1} exit={2}{3} log={4} err={5}" -f `
                $job.Name, $job.Serial, `
                $(if ($null -eq $job.ExitCode) { 'running/killed' } else { $job.ExitCode }), `
                $(if ($job.TimedOut) { ' (timeout)' } else { '' }), `
                $job.OutLog, $job.ErrLog)
    }

    $jobFailed = $false
    if ($pairExitCode -ne 0 -or $pairTimedOut -or $pairFailFast) { $jobFailed = $true }
    foreach ($job in $script:PairJobs) {
        if ($null -eq $job.ExitCode -or $job.ExitCode -ne 0 -or $job.TimedOut) { $jobFailed = $true }
    }

    if ($jobFailed) {
        Write-Host '[pair] failure diagnostics:'
        Write-Host 'adb devices -l:'
        try {
            if ([string]::IsNullOrWhiteSpace($script:PairAdbPath)) { $script:PairAdbPath = Resolve-AndroidGeoAdbPath -AdbOverride $Adb }
            Write-Host (Get-AndroidGeoDevicesListing -AdbPath $script:PairAdbPath)
        } catch {
            Write-Host ("  <adb devices failed: {0}>" -f $_.Exception.Message)
        }
        Write-Host 'last host-injected fix per role:'
        foreach ($roleName in @('rider', 'driver')) {
            $statePath = Join-Path $script:PairStateDir ("android-geo-{0}.json" -f $roleName)
            if (Test-Path -LiteralPath $statePath) {
                try {
                    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
                    $fixText = if ($null -ne $state.lastLng -and $null -ne $state.lastLat) {
                        "lng={0} lat={1}" -f (Format-AndroidGeoNumber -Value ([double]$state.lastLng)), (Format-AndroidGeoNumber -Value ([double]$state.lastLat))
                    } else { '(no fix injected)' }
                    Write-Host ("  {0}: serial={1} status={2} rideId={3} lastFix={4} error={5}" -f `
                            $roleName, $state.serial, $state.status, $state.rideId, $fixText, $state.error)
                } catch {
                    Write-Host ("  {0}: could not read state file {1}: {2}" -f $roleName, $statePath, $_.Exception.Message)
                }
            } else {
                Write-Host ("  {0}: no host-injected fix recorded ({1} absent; Maestro flows use setLocation)" -f $roleName, $statePath)
            }
        }
        foreach ($job in $script:PairJobs) {
            $tail = Get-LogTail -Path $job.OutLog -Lines 15
            if ($tail) {
                Write-Host ("--- {0} stdout tail ({1}) ---" -f $job.Name, $job.OutLog)
                Write-Host $tail
            }
            $errTail = Get-LogTail -Path $job.ErrLog -Lines 15
            if ($errTail) {
                Write-Host ("--- {0} stderr tail ({1}) ---" -f $job.Name, $job.ErrLog)
                Write-Host $errTail
            }
        }
        if ($pairTimedOut) { Write-Host ("[pair] timed out after {0} s" -f $TimeoutSec) }
        exit 1
    }

    Write-Host '[pair] all jobs passed'
    exit 0
} catch {
    [Console]::Error.WriteLine("[pair] ERROR: " + $_.Exception.Message)
    exit 1
}
