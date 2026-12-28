<#
.SYNOPSIS
  Resolve and display Android emulator serials for the rider/driver roles.

.DESCRIPTION
  Prints `adb devices -l`, the `emu avd name` of each ready emulator, and the
  role mapping. Resolution order per role: explicit parameter -> env
  ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER -> ready devices from
  `adb devices` (prefers emulator-5554 / emulator-5556) -> defaults
  emulator-5554 (rider) / emulator-5556 (driver).

  -RequireDistinct fails when both roles resolve to the same serial (used by
  the two-emulator runner). -RequirePresent fails when either mapped serial is
  missing or not in state `device`.

.EXAMPLE
  pwsh -File scripts/android-devices.ps1 -Discover
  pwsh -File scripts/android-devices.ps1 -RequireDistinct -RequirePresent
  pwsh -File scripts/android-devices.ps1 -DryRun
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RiderSerial = '',
    [string]$DriverSerial = '',
    [string]$Adb = '',
    [switch]$Discover,
    [switch]$RequireDistinct,
    [switch]$RequirePresent,
    [switch]$DryRun,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'android-geo-lib.ps1')

function Show-AndroidDevicesHelp {
    Write-Host @'
scripts/android-devices.ps1 - rider/driver emulator serial resolver

Resolution order: parameters -> ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER ->
ready devices from `adb devices` (prefers emulator-5554 / emulator-5556) ->
defaults emulator-5554 (rider) / emulator-5556 (driver).

Options:
  -RiderSerial <serial>   override rider serial (or ANDROID_SERIAL_RIDER)
  -DriverSerial <serial>  override driver serial (or ANDROID_SERIAL_DRIVER)
  -RequireDistinct        fail if rider and driver map to the same serial
  -RequirePresent         fail if either mapped serial is not a ready device
  -Discover               include the raw `adb devices -l` and AVD listing
  -DryRun                 print resolution without calling adb
  -Adb <path>             adb executable (default: ADB env -> PATH -> LOCALAPPDATA)
  -Help                   show this help

Examples:
  pwsh -File scripts/android-devices.ps1 -Discover
  pwsh -File scripts/android-devices.ps1 -RequireDistinct -RequirePresent
'@
}

function Write-AndroidDevicesMapping {
    param($Map)
    Write-Host 'Role mapping:'
    Write-Host ("  rider  -> {0} (source: {1})" -f $Map.RiderSerial, $Map.RiderSource)
    Write-Host ("  driver -> {0} (source: {1})" -f $Map.DriverSerial, $Map.DriverSource)
}

try {
    if ($Help) {
        Show-AndroidDevicesHelp
        exit 0
    }

    if ($DryRun) {
        $map = Resolve-AndroidGeoRoleMap -RiderSerial $RiderSerial -DriverSerial $DriverSerial -NoAdb -RequireDistinct:$RequireDistinct
        Write-Host '[dry-run] adb devices -l'
        Write-AndroidDevicesMapping -Map $map
        Write-Host ("[dry-run] adb -s {0} emu avd name" -f $map.RiderSerial)
        Write-Host ("[dry-run] adb -s {0} emu avd name" -f $map.DriverSerial)
        exit 0
    }

    $adbPath = Resolve-AndroidGeoAdbPath -AdbOverride $Adb
    $discovery = Get-AndroidGeoDiscovery -AdbPath $adbPath -RiderSerial $RiderSerial -DriverSerial $DriverSerial -RequireDistinct:$RequireDistinct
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
    Write-AndroidDevicesMapping -Map $discovery.Map

    if ($RequirePresent) {
        if ($discovery.Map.RiderSerial -eq $discovery.Map.DriverSerial) {
            throw "rider and driver resolve to the same serial '$($discovery.Map.RiderSerial)' (boot two emulators or set ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER)"
        }
        $null = Assert-AndroidGeoDeviceReady -AdbPath $adbPath -Serial $discovery.Map.RiderSerial
        $null = Assert-AndroidGeoDeviceReady -AdbPath $adbPath -Serial $discovery.Map.DriverSerial
    }
    exit 0
} catch {
    [Console]::Error.WriteLine("android-devices: " + $_.Exception.Message)
    exit 1
}
