<#
.SYNOPSIS
  Inject GPS fixes into an Android emulator through the adb emulator console.

.DESCRIPTION
  Wraps:
      adb -s <serial> emu geo fix <longitude> <latitude>

  WARNING: the emulator console is LONGITUDE FIRST. This script is the single
  place that knows the argument order; never swap -Lat and -Lng.

  Commands: set (default), nudge, move, hold, discover. `-Discover` lists
  `adb devices -l` with `emu avd name` per emulator and shows the role -> serial
  mapping (env vars take priority: ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER,
  defaults emulator-5554 / emulator-5556).

  adb is located in this order: -Adb, the ADB environment variable, PATH, then
  %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe.

.PARAMETER Command
  set | nudge | move | hold | discover. Defaults to set (or move when
  -MoveFrom/-MoveTo is supplied, nudge when -NudgeMeters is explicitly given).

.PARAMETER Serial
  Explicit emulator serial, e.g. emulator-5554. Overrides -Role and env vars.

.PARAMETER Role
  rider | driver. Resolves ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER, then
  adb devices, then emulator-5554 / emulator-5556 (default role: rider).

.PARAMETER Lat
  Latitude in decimal degrees (-90..90). Together with -Lng this is the position
  for set/nudge/hold and the destination for move.

.PARAMETER Lng
  Longitude in decimal degrees (-180..180). Sent BEFORE latitude to adb.

.PARAMETER NudgeMeters
  Offset distance in metres (default 5) used by nudge and by hold refreshes so a
  new fix is emitted (stationary fixes are throttled by the location stack).

.PARAMETER Bearing
  Compass bearing in degrees, 0 = north (default 0).

.PARAMETER MoveFrom
  Start position for move, formatted as "lat,lng".

.PARAMETER MoveTo
  Destination for move, formatted as "lat,lng" (alternative to -Lat/-Lng).

.PARAMETER DurationMs
  Total approach duration for move (default 5000). Ignored when -SpeedMps > 0.

.PARAMETER Steps
  Interpolation steps for move (default 20). Automatically increased when
  needed so fixes are refreshed at least every -IntervalSec.

.PARAMETER SpeedMps
  Approach speed in metres/second for move (overrides -DurationMs).

.PARAMETER DurationSec
  For hold: total hold duration (default 30 s). For set/nudge/move: hold at the
  final point after the initial fix/walk (default 0 = stop when the move ends).
  Refreshes use -IntervalSec (default 10 s) so the driver fix never ages past
  the 30 s geo freshness window.

.PARAMETER IntervalSec
  Refresh interval in seconds (default 10, must be <= 10).

.PARAMETER Discover
  Print `adb devices -l`, the AVD name per emulator and the role -> serial map.

.PARAMETER DryRun
  Validate arguments and print the adb commands without executing adb or
  requiring a device.

.EXAMPLE
  pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006
  pwsh -File scripts/android-geo.ps1 nudge -Role rider -Lat 40.7128 -Lng -74.006 -NudgeMeters 8
  pwsh -File scripts/android-geo.ps1 move -Role driver -MoveFrom "40.7168,-74.006" -Lat 40.7128 -Lng -74.006 -DurationMs 5000 -Steps 20
  pwsh -File scripts/android-geo.ps1 move -Role driver -MoveFrom "40.7168,-74.006" -MoveTo "40.7128,-74.006" -SpeedMps 4
  pwsh -File scripts/android-geo.ps1 hold -Role driver -Lat 40.7128 -Lng -74.006 -DurationSec 30 -IntervalSec 10
  pwsh -File scripts/android-geo.ps1 -Discover
  pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006 -DryRun
  # From WSL use the Windows PowerShell on the host (no bash-only adb wrapper):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/android-geo.ps1 -Discover
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Command = '',
    [string]$Serial = '',
    [ValidateSet('', 'rider', 'driver')]
    [string]$Role = '',
    [string]$Lat = '',
    [string]$Lng = '',
    [double]$NudgeMeters = 5,
    [double]$Bearing = 0,
    [Alias('From')]
    [string]$MoveFrom = '',
    [Alias('To')]
    [string]$MoveTo = '',
    [double]$DurationMs = 5000,
    [int]$Steps = 20,
    [double]$DurationSec = -1,
    [double]$IntervalSec = 10,
    [double]$SpeedMps = 0,
    [switch]$Discover,
    [switch]$DryRun,
    [switch]$Help,
    [string]$Adb = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'android-geo-lib.ps1')

function Show-AndroidGeoHelp {
    Write-Host @'
scripts/android-geo.ps1 - inject a GPS fix into an Android emulator

adb emu geo fix is LONGITUDE FIRST:
    adb -s <serial> emu geo fix <longitude> <latitude>
This script builds that argv explicitly; never swap -Lat and -Lng.

Usage:
  pwsh -File scripts/android-geo.ps1 <set|nudge|move|hold|discover> [options]
  pwsh -File scripts/android-geo.ps1 -Discover

Commands (default: set):
  set     Pin an exact position once; with -DurationSec also hold around it.
  nudge   Offset -Lat/-Lng by -NudgeMeters (default 5 m) at -Bearing so a
          stationary, throttled receiver emits a fresh fix; with -DurationSec
          keep refreshing around the nudged point.
  move    Great-circle interpolate -MoveFrom "lat,lng" to -Lat/-Lng (or
          -MoveTo "lat,lng") over -DurationMs (default 5000) / -Steps (20), or
          at -SpeedMps metres/second. With -DurationSec hold at the destination.
  hold    Refresh fixes around -Lat/-Lng for -DurationSec (default 30 s) every
          -IntervalSec (default 10 s, max 10 s) so the 30 s geo freshness window
          never drops the driver. Refreshes alternate +/- -NudgeMeters.
  discover  Print `adb devices -l`, `emu avd name` per emulator and the
            rider/driver -> serial mapping.

Target selection:
  -Serial <serial>       explicit emulator serial
  -Role rider|driver     env ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER ->
                         adb devices -> defaults emulator-5554 (rider) /
                         emulator-5556 (driver). Default role: rider.
  adb lookup: -Adb -> ADB env -> PATH ->
              %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe

Options:
  -DryRun                validate and print the adb argv; no device/adb needed
  -Help                  show this help

Examples (negative longitudes are fine as parameter values):
  pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006
  pwsh -File scripts/android-geo.ps1 nudge -Role rider -Lat 40.7128 -Lng -74.006 -NudgeMeters 8
  pwsh -File scripts/android-geo.ps1 move -Role driver -MoveFrom "40.7168,-74.006" -Lat 40.7128 -Lng -74.006 -DurationMs 5000 -Steps 20
  pwsh -File scripts/android-geo.ps1 hold -Role driver -Lat 40.7128 -Lng -74.006 -DurationSec 30
  pwsh -File scripts/android-geo.ps1 -Discover
  pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006 -DryRun

From WSL, call the Windows PowerShell on the host:
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/android-geo.ps1 -Discover
'@
}

function Get-AndroidGeoRoleOverrides {
    param([string]$RoleValue, [string]$SerialValue)
    $effectiveRole = if ([string]::IsNullOrWhiteSpace($RoleValue)) { 'rider' } else { $RoleValue }
    $riderOverride = if ($effectiveRole -eq 'rider') { $SerialValue } else { '' }
    $driverOverride = if ($effectiveRole -eq 'driver') { $SerialValue } else { '' }
    return [pscustomobject]@{
        Role = $effectiveRole
        RiderSerial = $riderOverride
        DriverSerial = $driverOverride
    }
}

try {
    if ($Help -or $Command -eq 'help' -or $Command -eq '-h' -or $Command -eq '--help') {
        Show-AndroidGeoHelp
        exit 0
    }

    $validCommands = @('set', 'nudge', 'move', 'hold', 'discover')
    if ($Command -ne '' -and $validCommands -notcontains $Command) {
        throw "Unknown command '$Command'. Expected one of: set, nudge, move, hold, discover (or -Discover)."
    }
    if ($Discover -and $Command -ne '' -and $Command -ne 'discover') {
        throw "-Discover cannot be combined with command '$Command'."
    }

    $effectiveCommand = ''
    if ($Discover -or $Command -eq 'discover') {
        $effectiveCommand = 'discover'
    } elseif ($Command -ne '') {
        $effectiveCommand = $Command
    } elseif (-not [string]::IsNullOrWhiteSpace($MoveFrom) -or -not [string]::IsNullOrWhiteSpace($MoveTo)) {
        $effectiveCommand = 'move'
    } elseif ($PSBoundParameters.ContainsKey('NudgeMeters')) {
        $effectiveCommand = 'nudge'
    } else {
        $effectiveCommand = 'set'
    }

    if ($DurationSec -lt -1.0 -or [double]::IsNaN($DurationSec) -or [double]::IsInfinity($DurationSec)) {
        throw '-DurationSec must be >= 0'
    }
    $effectiveDurationSec = 0.0
    if ($DurationSec -ge 0.0) {
        $effectiveDurationSec = $DurationSec
    } elseif ($effectiveCommand -eq 'hold') {
        $effectiveDurationSec = 30.0
    }

    if ($IntervalSec -le 0.0 -or [double]::IsNaN($IntervalSec) -or [double]::IsInfinity($IntervalSec)) {
        throw '-IntervalSec must be > 0'
    }
    if ($IntervalSec -gt 10.0) {
        throw '-IntervalSec must be <= 10 seconds (the strict geo freshness window is 30 s)'
    }
    if ($Steps -lt 1) { throw '-Steps must be >= 1' }
    if ($NudgeMeters -lt 0.0 -or [double]::IsNaN($NudgeMeters) -or [double]::IsInfinity($NudgeMeters)) {
        throw '-NudgeMeters must be a finite number >= 0'
    }
    if ($Bearing -lt -360000 -or $Bearing -gt 360000 -or [double]::IsNaN($Bearing) -or [double]::IsInfinity($Bearing)) {
        throw '-Bearing must be a finite number'
    }
    if ($DurationMs -lt 0.0 -or [double]::IsNaN($DurationMs) -or [double]::IsInfinity($DurationMs)) {
        throw '-DurationMs must be a finite number >= 0'
    }
    if ($SpeedMps -lt 0.0 -or [double]::IsNaN($SpeedMps) -or [double]::IsInfinity($SpeedMps)) {
        throw '-SpeedMps must be a finite number >= 0'
    }

    $overrides = Get-AndroidGeoRoleOverrides -RoleValue $Role -SerialValue $Serial

    if ($effectiveCommand -eq 'discover') {
        if ($DryRun) {
            $map = Resolve-AndroidGeoRoleMap -RiderSerial $overrides.RiderSerial -DriverSerial $overrides.DriverSerial -NoAdb
            Write-Host '[dry-run] adb devices -l'
            Write-Host ("[dry-run] role rider  -> {0} (source: {1})" -f $map.RiderSerial, $map.RiderSource)
            Write-Host ("[dry-run] role driver -> {0} (source: {1})" -f $map.DriverSerial, $map.DriverSource)
            Write-Host ("[dry-run] adb -s {0} emu avd name" -f $map.RiderSerial)
            Write-Host ("[dry-run] adb -s {0} emu avd name" -f $map.DriverSerial)
            exit 0
        }
        $adbPath = Resolve-AndroidGeoAdbPath -AdbOverride $Adb
        $discovery = Get-AndroidGeoDiscovery -AdbPath $adbPath -RiderSerial $overrides.RiderSerial -DriverSerial $overrides.DriverSerial
        Write-Host 'adb devices -l:'
        Write-Host $discovery.Raw
        Write-Host 'Emulators:'
        if ($discovery.Devices.Count -eq 0) {
            Write-Host '  (none)'
        } else {
            foreach ($entry in $discovery.Devices) {
                if ($entry.AvdError) {
                    Write-Host ("  {0}  state={1}  avd=<error: {2}>" -f $entry.Serial, $entry.State, $entry.AvdError)
                } elseif ($entry.Avd) {
                    Write-Host ("  {0}  state={1}  avd={2}" -f $entry.Serial, $entry.State, $entry.Avd)
                } else {
                    Write-Host ("  {0}  state={1}  avd=-" -f $entry.Serial, $entry.State)
                }
            }
        }
        Write-Host 'Role mapping:'
        Write-Host ("  rider  -> {0} (source: {1})" -f $discovery.Map.RiderSerial, $discovery.Map.RiderSource)
        Write-Host ("  driver -> {0} (source: {1})" -f $discovery.Map.DriverSerial, $discovery.Map.DriverSource)
        exit 0
    }

    # Build the coordinate inputs for the requested command.
    $position = $null
    $from = $null
    $to = $null
    if ($effectiveCommand -eq 'move') {
        if ([string]::IsNullOrWhiteSpace($MoveFrom)) {
            throw 'move requires -MoveFrom "lat,lng"'
        }
        $from = ConvertFrom-AndroidGeoLatLng -Raw $MoveFrom -Label 'MoveFrom'
        $hasLat = -not [string]::IsNullOrWhiteSpace($Lat)
        $hasLng = -not [string]::IsNullOrWhiteSpace($Lng)
        $hasTo = -not [string]::IsNullOrWhiteSpace($MoveTo)
        if ($hasTo -and ($hasLat -or $hasLng)) {
            throw 'move accepts either -MoveTo "lat,lng" or -Lat/-Lng, not both'
        }
        if ($hasTo) {
            $to = ConvertFrom-AndroidGeoLatLng -Raw $MoveTo -Label 'MoveTo'
        } elseif ($hasLat -or $hasLng) {
            if (-not ($hasLat -and $hasLng)) {
                throw 'move requires both -Lat and -Lng (or -MoveTo "lat,lng")'
            }
            $latNumber = ConvertTo-AndroidGeoNumber -Raw $Lat -Label 'Lat'
            $lngNumber = ConvertTo-AndroidGeoNumber -Raw $Lng -Label 'Lng'
            $to = Assert-AndroidGeoPosition -Lat $latNumber -Lng $lngNumber -Label 'destination'
        } else {
            throw 'move requires a destination: -Lat and -Lng, or -MoveTo "lat,lng"'
        }
    } else {
        if (-not [string]::IsNullOrWhiteSpace($MoveFrom) -or -not [string]::IsNullOrWhiteSpace($MoveTo)) {
            throw "-MoveFrom/-MoveTo are only valid for move (got command '$effectiveCommand')"
        }
        $hasLat = -not [string]::IsNullOrWhiteSpace($Lat)
        $hasLng = -not [string]::IsNullOrWhiteSpace($Lng)
        if (-not ($hasLat -and $hasLng)) {
            throw "$effectiveCommand requires both -Lat and -Lng"
        }
        $latNumber = ConvertTo-AndroidGeoNumber -Raw $Lat -Label 'Lat'
        $lngNumber = ConvertTo-AndroidGeoNumber -Raw $Lng -Label 'Lng'
        $position = Assert-AndroidGeoPosition -Lat $latNumber -Lng $lngNumber -Label 'position'
    }

    $plan = @(New-AndroidGeoFixPlan `
            -Command $effectiveCommand `
            -Position $position `
            -From $from `
            -To $to `
            -NudgeMeters $NudgeMeters `
            -Bearing $Bearing `
            -DurationMs $DurationMs `
            -Steps $Steps `
            -DurationSec $effectiveDurationSec `
            -IntervalSec $IntervalSec `
            -SpeedMps $SpeedMps)

    if ($plan.Count -eq 0) {
        throw 'nothing to inject (empty fix plan)'
    }

    $serialValue = ''
    $adbPath = ''
    if ($DryRun) {
        if (-not [string]::IsNullOrWhiteSpace($Serial)) {
            $serialValue = $Serial.Trim()
        } else {
            $map = Resolve-AndroidGeoRoleMap -RiderSerial $overrides.RiderSerial -DriverSerial $overrides.DriverSerial -NoAdb
            $serialValue = if ($overrides.Role -eq 'rider') { $map.RiderSerial } else { $map.DriverSerial }
        }
        foreach ($fix in $plan) {
            if ($fix.DelayMs -gt 0) {
                Write-Host ("[dry-run] wait {0} ms" -f [int][Math]::Round($fix.DelayMs))
            }
            Write-Host ("[dry-run] " + (Format-AndroidGeoFixCommand -Serial $serialValue -Lat $fix.Lat -Lng $fix.Lng))
        }
        exit 0
    }

    $adbPath = Resolve-AndroidGeoAdbPath -AdbOverride $Adb
    $rawDevices = Get-AndroidGeoDevicesListing -AdbPath $adbPath
    $devices = @(ConvertFrom-AndroidGeoDevicesOutput -Text $rawDevices)
    $map = Resolve-AndroidGeoRoleMap -RiderSerial $overrides.RiderSerial -DriverSerial $overrides.DriverSerial -Devices $devices
    $serialValue = if ($overrides.Role -eq 'rider') { $map.RiderSerial } else { $map.DriverSerial }
    $null = Assert-AndroidGeoDeviceReady -AdbPath $adbPath -Serial $serialValue -Devices $devices

    foreach ($fix in $plan) {
        if ($fix.DelayMs -gt 0) {
            Start-Sleep -Milliseconds ([int][Math]::Round($fix.DelayMs))
        }
        $fixArgs = Get-AndroidGeoFixArgs -Serial $serialValue -Lat $fix.Lat -Lng $fix.Lng
        $null = Invoke-AndroidGeoAdb -AdbPath $adbPath -Arguments $fixArgs
        Write-Host ("[android-geo] " + (Format-AndroidGeoCommand -Executable $adbPath -Arguments $fixArgs))
    }
    exit 0
} catch {
    [Console]::Error.WriteLine("android-geo: " + $_.Exception.Message)
    exit 1
}
