<#
.SYNOPSIS
  Pure/static checks for the Android location-injection PowerShell helpers.

.DESCRIPTION
  Exercises coordinate math, argument validation, the lng-first adb argv,
  role/serial resolution, dry-run CLI output and error handling without an
  emulator, adb device or API server. Run on the Windows host:

      pwsh -NoProfile -File scripts/android-geo-tests.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts/android-geo-tests.ps1
#>
#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'android-geo-lib.ps1')

$script:Passed = 0
$script:Failed = 0
$script:SavedEnv = @{}

function Get-EnvValue([string]$Name) { return [Environment]::GetEnvironmentVariable($Name) }
function Set-EnvValue([string]$Name, [string]$Value) {
    if ([string]::IsNullOrEmpty($Value)) {
        [Environment]::SetEnvironmentVariable($Name, $null)
    } else {
        [Environment]::SetEnvironmentVariable($Name, $Value)
    }
}
function Save-Env([string]$Name) {
    if (-not $script:SavedEnv.ContainsKey($Name)) {
        $script:SavedEnv[$Name] = Get-EnvValue $Name
    }
}
function Restore-AllEnv {
    foreach ($name in @($script:SavedEnv.Keys)) {
        [Environment]::SetEnvironmentVariable($name, $script:SavedEnv[$name])
    }
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "assertion failed: $Message" }
}
function Assert-Equal {
    param($Expected, $Actual, [string]$Message)
    if ($Expected -ne $Actual) {
        throw "assertion failed: $Message (expected '$Expected', got '$Actual')"
    }
}
function Assert-Throws {
    param([scriptblock]$Body, [string]$Message)
    $threw = $false
    try {
        & $Body | Out-Null
    } catch {
        $threw = $true
    }
    if (-not $threw) { throw "assertion failed: expected throw: $Message" }
}
function Test-Case {
    param([string]$Name, [scriptblock]$Body)
    try {
        & $Body
        $script:Passed += 1
        Write-Host ("[pass] {0}" -f $Name)
    } catch {
        $script:Failed += 1
        Write-Host ("[fail] {0}: {1}" -f $Name, $_.Exception.Message)
    }
}

$shellExe = (Get-Process -Id $PID).Path
if ([string]::IsNullOrWhiteSpace($shellExe)) { $shellExe = 'powershell.exe' }

function Invoke-ChildScript {
    param([string[]]$ScriptArgs)
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $shellExe @ScriptArgs 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    $lines = @()
    foreach ($line in @($output)) {
        if ($null -ne $line) { $lines += $line.ToString() }
    }
    return [pscustomobject]@{
        ExitCode = $code
        Output = ($lines -join "`n")
    }
}

$geoScript = Join-Path $PSScriptRoot 'android-geo.ps1'
$devicesScript = Join-Path $PSScriptRoot 'android-devices.ps1'
$trackScript = Join-Path $PSScriptRoot 'android-geo-track.ps1'
$pairScript = Join-Path $PSScriptRoot 'android-two-emulator.ps1'

try {
    Test-Case 'lng-first adb argv is built explicitly and never swapped' {
        $fixArgs = @(Get-AndroidGeoFixArgs -Serial 'emulator-5554' -Lat 40.7128 -Lng -74.006)
        Assert-Equal 7 $fixArgs.Count 'argv length'
        Assert-Equal '-s' $fixArgs[0] 'serial flag'
        Assert-Equal 'emulator-5554' $fixArgs[1] 'serial value'
        Assert-Equal 'emu' $fixArgs[2] 'emu token'
        Assert-Equal 'geo' $fixArgs[3] 'geo token'
        Assert-Equal 'fix' $fixArgs[4] 'fix token'
        Assert-Equal '-74.006' $fixArgs[5] 'longitude comes first'
        Assert-Equal '40.7128' $fixArgs[6] 'latitude comes second'
        Assert-Equal 'adb -s emulator-5554 emu geo fix -74.006 40.7128' (
            Format-AndroidGeoFixCommand -Serial 'emulator-5554' -Lat 40.7128 -Lng -74.006
        ) 'formatted command'
        $positive = @(Get-AndroidGeoFixArgs -Serial 'emulator-5556' -Lat -12.5 -Lng 130.25)
        Assert-Equal '130.25' $positive[5] 'positive longitude first'
        Assert-Equal '-12.5' $positive[6] 'negative latitude second'
    }

    Test-Case 'coordinate validation rejects out-of-range and non-finite input' {
        Assert-Throws { Get-AndroidGeoFixArgs -Serial 'emulator-5554' -Lat 90.5 -Lng 0 } 'latitude > 90'
        Assert-Throws { Get-AndroidGeoFixArgs -Serial 'emulator-5554' -Lat 0 -Lng 180.1 } 'longitude > 180'
        Assert-Throws { ConvertTo-AndroidGeoNumber -Raw 'NaN' -Label 'Lat' } 'NaN number'
        Assert-Throws { ConvertTo-AndroidGeoNumber -Raw 'Infinity' -Label 'Lat' } 'Infinity number'
        Assert-Throws { ConvertTo-AndroidGeoNumber -Raw 'forty' -Label 'Lat' } 'non-numeric number'
        Assert-Throws { ConvertFrom-AndroidGeoLatLng -Raw '40.7' -Label 'MoveFrom' } 'one component'
        Assert-Throws { ConvertFrom-AndroidGeoLatLng -Raw '1,2,3' -Label 'MoveFrom' } 'three components'
        $parsed = ConvertFrom-AndroidGeoLatLng -Raw '40.7128,-74.006' -Label 'point'
        Assert-Equal 40.7128 $parsed.lat 'parsed lat'
        Assert-Equal -74.006 $parsed.lng 'parsed lng'
    }

    Test-Case 'number formatting is invariant and trims zeros' {
        Assert-Equal '40.7128' (Format-AndroidGeoNumber -Value 40.7128) 'lat format'
        Assert-Equal '-74.006' (Format-AndroidGeoNumber -Value -74.006) 'lng format'
        Assert-Equal '0' (Format-AndroidGeoNumber -Value -0.0) 'negative zero'
        Assert-Equal '123456.789' (Format-AndroidGeoNumber -Value 123456.789) 'large coordinate'
    }

    Test-Case 'nudge destination math is great-circle and reversible by haversine' {
        $north = Get-AndroidGeoDestinationPoint -Lat 40.7128 -Lng -74.006 -Meters 5 -BearingDeg 0
        Assert-True ($north.lat -gt 40.7128) 'north increases latitude'
        $dist = Get-AndroidGeoDistanceMeters -Lat1 40.7128 -Lng1 -74.006 -Lat2 $north.lat -Lng2 $north.lng
        Assert-True ([Math]::Abs($dist - 5.0) -lt 0.05) "5 m round-trip distance (got $dist)"
        $east = Get-AndroidGeoDestinationPoint -Lat 40.7128 -Lng -74.006 -Meters 80 -BearingDeg 90
        Assert-True ($east.lng -gt -74.006) 'east increases longitude'
        $eastDist = Get-AndroidGeoDistanceMeters -Lat1 40.7128 -Lng1 -74.006 -Lat2 $east.lat -Lng2 $east.lng
        Assert-True ([Math]::Abs($eastDist - 80.0) -lt 0.2) "80 m round-trip distance (got $eastDist)"
        Assert-True ([Math]::Abs($east.lat - 40.7128) -lt 0.002) 'east mostly changes longitude'
    }

    Test-Case 'great-circle interpolation hits endpoints and midpoint' {
        $fromLat = 40.7128; $fromLng = -74.006
        $toLat = 40.758; $toLng = -73.9855
        $start = Get-AndroidGeoInterpolation -FromLat $fromLat -FromLng $fromLng -ToLat $toLat -ToLng $toLng -T 0
        Assert-Equal $fromLat $start.lat 't=0 lat'
        Assert-Equal $fromLng $start.lng 't=0 lng'
        $end = Get-AndroidGeoInterpolation -FromLat $fromLat -FromLng $fromLng -ToLat $toLat -ToLng $toLng -T 1
        Assert-Equal $toLat $end.lat 't=1 lat'
        Assert-Equal $toLng $end.lng 't=1 lng'
        $mid = Get-AndroidGeoInterpolation -FromLat $fromLat -FromLng $fromLng -ToLat $toLat -ToLng $toLng -T 0.5
        $total = Get-AndroidGeoDistanceMeters -Lat1 $fromLat -Lng1 $fromLng -Lat2 $toLat -Lng2 $toLng
        $half = Get-AndroidGeoDistanceMeters -Lat1 $fromLat -Lng1 $fromLng -Lat2 $mid.lat -Lng2 $mid.lng
        Assert-True ([Math]::Abs($half - ($total / 2.0)) -lt 0.5) "midpoint is half the distance (total=$total half=$half)"
    }

    Test-Case 'fix plans cover set, nudge, hold and move' {
        $base = @{ lat = 40.7128; lng = -74.006 }
        $setPlan = @(New-AndroidGeoFixPlan -Command set -Position $base)
        Assert-Equal 1 $setPlan.Count 'set emits one fix'
        Assert-Equal $base.lat $setPlan[0].Lat 'set lat'
        Assert-Equal $base.lng $setPlan[0].Lng 'set lng'
        Assert-Equal 0 $setPlan[0].DelayMs 'set delay'

        $setHold = @(New-AndroidGeoFixPlan -Command set -Position $base -DurationSec 30 -IntervalSec 10)
        Assert-Equal 4 $setHold.Count 'set + 3 refreshes over 30 s'
        for ($i = 1; $i -lt $setHold.Count; $i++) {
            Assert-Equal 10000 $setHold[$i].DelayMs 'refresh delay'
            Assert-True (($setHold[$i].Lat -ne $base.lat) -or ($setHold[$i].Lng -ne $base.lng)) 'refresh nudged off stationary point'
            $d = Get-AndroidGeoDistanceMeters -Lat1 $base.lat -Lng1 $base.lng -Lat2 $setHold[$i].Lat -Lng2 $setHold[$i].Lng
            Assert-True ([Math]::Abs($d - 5.0) -lt 0.1) "refresh within 5 m ring (got $d)"
        }

        $nudgePlan = @(New-AndroidGeoFixPlan -Command nudge -Position $base -NudgeMeters 80 -Bearing 0)
        Assert-Equal 1 $nudgePlan.Count 'nudge emits one fix'
        $nudgeDist = Get-AndroidGeoDistanceMeters -Lat1 $base.lat -Lng1 $base.lng -Lat2 $nudgePlan[0].Lat -Lng2 $nudgePlan[0].Lng
        Assert-True ([Math]::Abs($nudgeDist - 80.0) -lt 0.2) "nudge offset is 80 m (got $nudgeDist)"

        $holdPlan = @(New-AndroidGeoFixPlan -Command hold -Position $base -DurationSec 20 -IntervalSec 10)
        Assert-Equal 3 $holdPlan.Count 'hold initial + 2 refreshes'
        Assert-True ($holdPlan[1].Lat -gt $base.lat) 'first refresh north'
        Assert-True ($holdPlan[2].Lat -lt $base.lat) 'second refresh south'

        $from = @{ lat = 40.7168; lng = -74.006 }
        $to = @{ lat = 40.7128; lng = -74.006 }
        $movePlan = @(New-AndroidGeoFixPlan -Command move -From $from -To $to -DurationMs 5000 -Steps 4 -IntervalSec 10)
        Assert-Equal 4 $movePlan.Count 'move step count'
        Assert-True ($movePlan[0].Lat -lt $from.lat -and $movePlan[0].Lat -gt $to.lat) 'first step interpolated'
        Assert-Equal $to.lat $movePlan[3].Lat 'final step exact destination lat'
        Assert-Equal $to.lng $movePlan[3].Lng 'final step exact destination lng'
        Assert-Equal 0 $movePlan[0].DelayMs 'first move fix immediate'
        $totalDelay = 0.0
        foreach ($fix in $movePlan) { $totalDelay += $fix.DelayMs }
        Assert-True ([Math]::Abs($totalDelay - 5000.0) -lt 1.0) "move delays sum to duration (got $totalDelay)"

        $longMove = @(New-AndroidGeoFixPlan -Command move -From $from -To $to -DurationMs 60000 -Steps 4 -IntervalSec 10)
        Assert-True ($longMove.Count -ge 7) "long move auto-increases steps for <=10 s refresh (got $($longMove.Count))"
        foreach ($fix in $longMove) { Assert-True ($fix.DelayMs -le 10000.1) 'no delay exceeds 10 s' }

        $speedMove = @(New-AndroidGeoFixPlan -Command move -From @{ lat = 40.7128; lng = -74.006 } -To @{ lat = 40.7228; lng = -74.006 } -SpeedMps 1 -Steps 4 -IntervalSec 10)
        Assert-True ($speedMove.Count -ge 9) "SpeedMps extends duration/steps (got $($speedMove.Count))"

        $zeroMove = @(New-AndroidGeoFixPlan -Command move -From $from -To $to -DurationMs 0 -Steps 20)
        Assert-Equal 1 $zeroMove.Count 'zero-duration move collapses to one fix'
        Assert-Equal $to.lat $zeroMove[0].Lat 'zero-duration move reaches destination'

        Assert-Throws { New-AndroidGeoFixPlan -Command hold -Position $base -DurationSec 10 -IntervalSec 11 } 'interval > 10 s rejected'
        Assert-Throws { New-AndroidGeoFixPlan -Command set -Position $base -DurationSec -1 } 'negative duration rejected'
        Assert-Throws { New-AndroidGeoFixPlan -Command move -From $from -To $to -Steps 0 } 'steps < 1 rejected'
    }

    Test-Case 'adb devices output parser handles device/offline/unauthorized/no-permissions' {
        $sample = @"
List of devices attached
emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
emulator-5556          offline transport_id:2
emulator-5558          unauthorized transport_id:3
abc123                 no permissions (user in plugdev group); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:4
"@
        $parsed = @(ConvertFrom-AndroidGeoDevicesOutput -Text $sample)
        Assert-Equal 4 $parsed.Count 'device line count'
        Assert-Equal 'emulator-5554' $parsed[0].Serial 'first serial'
        Assert-Equal 'device' $parsed[0].State 'first state'
        Assert-Equal 'emulator-5556' $parsed[1].Serial 'second serial'
        Assert-Equal 'offline' $parsed[1].State 'offline state'
        Assert-Equal 'unauthorized' $parsed[2].State 'unauthorized state'
        Assert-Equal 'no permissions' $parsed[3].State 'no permissions state'
    }

    Test-Case 'role resolution prefers env, then adb devices, then defaults' {
        Save-Env 'ANDROID_SERIAL_RIDER'
        Save-Env 'ANDROID_SERIAL_DRIVER'
        Set-EnvValue 'ANDROID_SERIAL_RIDER' ''
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' ''
        $defaults = Resolve-AndroidGeoRoleMap -NoAdb
        Assert-Equal 'emulator-5554' $defaults.RiderSerial 'default rider'
        Assert-Equal 'emulator-5556' $defaults.DriverSerial 'default driver'
        Assert-Equal 'default' $defaults.RiderSource 'default source'

        $fakeDevices = @(
            [pscustomobject]@{ Serial = 'emulator-5554'; State = 'device'; Info = @{} },
            [pscustomobject]@{ Serial = 'emulator-5556'; State = 'device'; Info = @{} }
        )
        $fromDevices = Resolve-AndroidGeoRoleMap -Devices $fakeDevices
        Assert-Equal 'emulator-5554' $fromDevices.RiderSerial 'device rider'
        Assert-Equal 'emulator-5556' $fromDevices.DriverSerial 'device driver'
        Assert-Equal 'adb' $fromDevices.RiderSource 'adb source'

        Set-EnvValue 'ANDROID_SERIAL_RIDER' 'emulator-6000'
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' 'emulator-6002'
        $fromEnv = Resolve-AndroidGeoRoleMap -Devices $fakeDevices
        Assert-Equal 'emulator-6000' $fromEnv.RiderSerial 'env rider wins over adb'
        Assert-Equal 'emulator-6002' $fromEnv.DriverSerial 'env driver wins over adb'
        Assert-Equal 'env' $fromEnv.RiderSource 'env source'

        Set-EnvValue 'ANDROID_SERIAL_RIDER' ''
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' 'emulator-5554'
        $partialEnv = Resolve-AndroidGeoRoleMap -Devices $fakeDevices
        Assert-Equal 'emulator-5556' $partialEnv.RiderSerial 'rider avoids driver env serial'
        Assert-Equal 'emulator-5554' $partialEnv.DriverSerial 'driver keeps env serial'

        Set-EnvValue 'ANDROID_SERIAL_RIDER' 'emulator-5554'
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' 'emulator-5554'
        Assert-Throws { Resolve-AndroidGeoRoleMap -Devices $fakeDevices -RequireDistinct } 'same serial distinct failure'
        $roleOverride = Resolve-AndroidGeoRoleSerial -Role rider -Serial 'emulator-7777' -NoAdb
        Assert-Equal 'emulator-7777' $roleOverride 'explicit serial override'
    }

    Test-Case 'dry-run CLI emits lng-first argv with no device or adb' {
        Save-Env 'ANDROID_SERIAL_RIDER'
        Save-Env 'ANDROID_SERIAL_DRIVER'
        Set-EnvValue 'ANDROID_SERIAL_RIDER' ''
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' ''

        $set = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'set', '-Role', 'rider', '-Lat', '40.7128', '-Lng', '-74.006', '-DryRun')
        Assert-Equal 0 $set.ExitCode "set dry-run exit (output: $($set.Output))"
        Assert-True ($set.Output -match 'adb -s emulator-5554 emu geo fix -74\.006 40\.7128') "set dry-run argv (output: $($set.Output))"

        $driver = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'set', '-Role', 'driver', '-Lat', '40.7128', '-Lng', '-74.006', '-DryRun')
        Assert-Equal 0 $driver.ExitCode 'driver dry-run exit'
        Assert-True ($driver.Output -match 'adb -s emulator-5556 emu geo fix -74\.006 40\.7128') 'driver serial mapping'

        $move = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'move', '-Role', 'driver', '-MoveFrom', '40.7168,-74.006', '-Lat', '40.7128', '-Lng', '-74.006',
            '-DurationMs', '4000', '-Steps', '3', '-DryRun')
        Assert-Equal 0 $move.ExitCode "move dry-run exit (output: $($move.Output))"
        $fixLines = @($move.Output -split "`n" | Where-Object { $_ -match 'emu geo fix' })
        Assert-Equal 3 $fixLines.Count 'move dry-run emits 3 fixes'
        Assert-True ($move.Output -match 'emu geo fix -74\.006 40\.7128') 'move final fix lng-first'
        Assert-True ($move.Output -match 'emu geo fix -74\.006 40\.7154') 'move first step interpolated lng-first'

        $nudge = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'nudge', '-Role', 'rider', '-Lat', '40.7128', '-Lng', '-74.006', '-NudgeMeters', '5', '-DryRun')
        Assert-Equal 0 $nudge.ExitCode 'nudge dry-run exit'
        Assert-True ($nudge.Output -match 'emu geo fix -74\.006 40\.7128\d+') 'nudge dry-run offsets latitude'

        $hold = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'hold', '-Role', 'driver', '-Lat', '40.7128', '-Lng', '-74.006', '-DurationSec', '20', '-IntervalSec', '10', '-DryRun')
        Assert-Equal 0 $hold.ExitCode 'hold dry-run exit'
        $holdFixLines = @($hold.Output -split "`n" | Where-Object { $_ -match 'emu geo fix' })
        Assert-Equal 3 $holdFixLines.Count 'hold dry-run emits initial + 2 refreshes'

        $discover = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript, '-Discover', '-DryRun')
        Assert-Equal 0 $discover.ExitCode 'discover dry-run exit'
        Assert-True ($discover.Output -match 'adb devices -l') 'discover dry-run lists devices command'
        Assert-True ($discover.Output -match 'rider\s+-> emulator-5554') 'discover dry-run rider mapping'
        Assert-True ($discover.Output -match 'driver\s+-> emulator-5556') 'discover dry-run driver mapping'

        $bad = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'set', '-Role', 'rider', '-Lat', '91', '-Lng', '0', '-DryRun')
        Assert-True ($bad.ExitCode -ne 0) 'out-of-range lat fails'

        $badInterval = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript,
            'hold', '-Role', 'rider', '-Lat', '40.7', '-Lng', '-74.0', '-IntervalSec', '15', '-DryRun')
        Assert-True ($badInterval.ExitCode -ne 0) 'interval > 10 s fails'

        $help = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $geoScript, '-Help')
        Assert-Equal 0 $help.ExitCode 'help exit'
        Assert-True ($help.Output -match 'LONGITUDE FIRST') 'help warns lng-first'
    }

    Test-Case 'devices resolver CLI dry-run works without adb' {
        Save-Env 'ANDROID_SERIAL_RIDER'
        Save-Env 'ANDROID_SERIAL_DRIVER'
        Set-EnvValue 'ANDROID_SERIAL_RIDER' ''
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' ''
        $result = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $devicesScript, '-DryRun')
        Assert-Equal 0 $result.ExitCode "devices dry-run exit (output: $($result.Output))"
        Assert-True ($result.Output -match 'rider\s+-> emulator-5554') 'devices dry-run rider'
        Assert-True ($result.Output -match 'driver\s+-> emulator-5556') 'devices dry-run driver'
        $same = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $devicesScript,
            '-RiderSerial', 'emulator-5554', '-DriverSerial', 'emulator-5554', '-DryRun', '-RequireDistinct')
        Assert-True ($same.ExitCode -ne 0) 'RequireDistinct fails on same serial'
    }

    Test-Case 'track and pair dry-runs validate without adb/API and redact passwords' {
        $track = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $trackScript,
            '-Role', 'driver', '-Serial', 'emulator-5556', '-Email', 'driver@test.com', '-Password', 'SuperSecret1', '-DryRun')
        Assert-Equal 0 $track.ExitCode "track dry-run exit (output: $($track.Output))"
        Assert-True ($track.Output -match '/api/v1/auth/login') 'track dry-run mentions login'
        Assert-True ($track.Output -match '/api/v1/driver/rides/current') 'track dry-run mentions driver ride poll'
        Assert-True ($track.Output -match 'lng FIRST') 'track dry-run warns lng-first'
        Assert-True ($track.Output -notmatch 'SuperSecret1') 'track dry-run does not print password'

        $trackBad = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $trackScript,
            '-Role', 'driver', '-Serial', 'emulator-5556', '-IntervalSec', '15', '-DryRun')
        Assert-True ($trackBad.ExitCode -ne 0) 'track rejects interval > 10 s'
        $trackRiderComplete = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $trackScript,
            '-Role', 'rider', '-Serial', 'emulator-5554', '-ThenComplete', '-DryRun')
        Assert-True ($trackRiderComplete.ExitCode -ne 0) 'rider role rejects ThenComplete'

        Save-Env 'ANDROID_SERIAL_RIDER'
        Save-Env 'ANDROID_SERIAL_DRIVER'
        Set-EnvValue 'ANDROID_SERIAL_RIDER' ''
        Set-EnvValue 'ANDROID_SERIAL_DRIVER' ''
        $pair = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $pairScript, '-DryRun')
        Assert-Equal 0 $pair.ExitCode "pair dry-run exit (output: $($pair.Output))"
        Assert-True ($pair.Output -match 'maestro --device emulator-5554 test maestro/rider-core\.yaml') 'pair dry-run rider command'
        Assert-True ($pair.Output -match 'maestro --device emulator-5556 test maestro/driver-core\.yaml') 'pair dry-run driver command'

        $pairTrack = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $pairScript,
            '-DryRun', '-DriverSide', 'track', '-TrackEmail', 'driver@test.com', '-TrackPassword', 'SuperSecret1')
        Assert-Equal 0 $pairTrack.ExitCode "pair track dry-run exit (output: $($pairTrack.Output))"
        Assert-True ($pairTrack.Output -match 'android-geo-track\.ps1') 'pair dry-run shows track script'
        Assert-True ($pairTrack.Output -match '<redacted>') 'pair dry-run redacts password'
        Assert-True ($pairTrack.Output -notmatch 'SuperSecret1') 'pair dry-run does not print password'

        $pairSame = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $pairScript,
            '-DryRun', '-RiderSerial', 'emulator-5554', '-DriverSerial', 'emulator-5554')
        Assert-True ($pairSame.ExitCode -ne 0) 'pair rejects same serial'

        $pairHelp = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $pairScript, '-Help')
        Assert-Equal 0 $pairHelp.ExitCode 'pair help exit'
        Assert-True ($pairHelp.Output -match '--device') 'pair help references --device'
        $trackHelp = Invoke-ChildScript @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $trackScript, '-Help')
        Assert-Equal 0 $trackHelp.ExitCode 'track help exit'
    }
} finally {
    Restore-AllEnv
}

Write-Host ("android-geo-tests: {0} passed, {1} failed" -f $script:Passed, $script:Failed)
if ($script:Failed -gt 0) { exit 1 }
exit 0
