<#
.SYNOPSIS
  Host-side location driver for the counterpart emulator during a Maestro run.

.DESCRIPTION
  Moves the driver emulator toward the ride pickup while the API reports the
  ride as `accepted`, using `adb -s <serial> emu geo fix <lng> <lat>` through
  scripts/android-geo.ps1's shared primitive. The real server geofence flips
  the ride to `driver_arrived` when the foreground driver app emits the injected
  fix; this script never fabricates arrival through a separate test endpoint.

  Sync signal is the real API (same login/HTTP shapes as e2e/maestro/api.js):
    POST /api/v1/auth/login
    GET  /api/v1/driver/rides/current   (driver role)
    GET  /api/v1/rides/current          (rider role)
    PUT  /api/v1/driver/rides/:id/status {status: in_progress|completed}
                                         (only with -ThenComplete, driver role)

  Freshness: fixes are refreshed at <= -IntervalSec (default 10 s, max 10 s),
  staying inside the strict geo repo's 30 s freshness window. Stationary fixes
  are throttled by the app, so refreshes alternate +/- -NudgeMeters around the
  target (default 5 m).

  The script is host-side test tooling only; it is not imported by apps or the
  server. It is credential-driven (-Email/-Password or env) and writes a
  token-free state file (role/serial/status/rideId/last fix) for the
  two-emulator runner's failure diagnostics.

.PARAMETER Role
  driver (default) approaches the pickup and optionally advances the ride;
  rider holds the rider emulator at the ride pickup while the ride is active.

.PARAMETER Serial
  Emulator serial to inject into. Defaults to env ANDROID_SERIAL_DRIVER /
  ANDROID_SERIAL_RIDER (or defaults emulator-5556 / emulator-5554).

.PARAMETER ApiBase
  API origin (default env API_BASE, then http://127.0.0.1:8099).

.PARAMETER Email
  Role account email. Env fallback: ANDROID_GEO_TRACK_EMAIL, then
  E2E_DRIVER_EMAIL / E2E_RIDER_EMAIL for the selected role.

.PARAMETER Password
  Role account password. Env fallback: ANDROID_GEO_TRACK_PASSWORD, then
  E2E_DRIVER_PASSWORD / E2E_RIDER_PASSWORD, then E2E_PASSWORD. Never logged.

.PARAMETER SpeedMps
  Approach speed in metres/second (overrides -DurationMs when > 0).

.PARAMETER DurationMs
  Approach duration when -SpeedMps is 0 (default 5000 ms).

.PARAMETER Steps
  Interpolation steps for the approach (default 20; auto-increased to keep
  fixes <= -IntervalSec apart).

.PARAMETER IntervalSec
  Maximum refresh interval in seconds (default 10, must be <= 10).

.PARAMETER DurationSec
  Hold at pickup for this many seconds after driver_arrived before stopping or
  completing (default 0 = stop immediately). For rider role, optional total
  hold duration instead of waiting for the ride to end.

.PARAMETER ThenComplete
  Driver role only: after driver_arrived, write in_progress then completed via
  PUT /api/v1/driver/rides/:id/status (same writes as e2e/maestro/api.js) for
  driverless-rider flows.

.PARAMETER StartLat
  Optional initial fix latitude for the approach. When omitted the last fix is
  read from -StateFile, then GET /api/v1/drivers/:id/location, then a point
  120 m north of the pickup.

.PARAMETER StartLng
  Optional initial fix longitude (requires -StartLat).

.PARAMETER StateFile
  Token-free JSON state file updated with status/last fix for the runner's
  failure report. Defaults to a temp file per role.

.PARAMETER TimeoutSec
  How long to wait for an active ride (default 180 s).

.PARAMETER ArrivalTimeoutSec
  How long to wait for the geofence to report driver_arrived after the walk
  reaches the pickup (default 30 s).

.PARAMETER PollMs
  API poll interval in milliseconds (default 500).

.PARAMETER DryRun
  Validate arguments and print the planned API/adb operations without calling
  adb or the API. Credentials are not required.

.EXAMPLE
  pwsh -File scripts/android-geo-track.ps1 -Role driver -Email driver@test.com -Password SecurePass1 -SpeedMps 8 -ThenComplete
  pwsh -File scripts/android-geo-track.ps1 -Role driver -Serial emulator-5556 -DurationMs 5000 -DurationSec 20
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('driver', 'rider')]
    [string]$Role = 'driver',
    [string]$Serial = '',
    [string]$Adb = '',
    [string]$ApiBase = '',
    [string]$Email = '',
    [string]$Password = '',
    [double]$SpeedMps = 0,
    [double]$DurationMs = 5000,
    [int]$Steps = 20,
    [double]$IntervalSec = 10,
    [double]$DurationSec = 0,
    [switch]$ThenComplete,
    [string]$StartLat = '',
    [string]$StartLng = '',
    [string]$StateFile = '',
    [double]$TimeoutSec = 180,
    [double]$ArrivalTimeoutSec = 30,
    [double]$PollMs = 500,
    [double]$NudgeMeters = 5,
    [switch]$DryRun,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'android-geo-lib.ps1')

function Show-AndroidGeoTrackHelp {
    Write-Host @'
scripts/android-geo-track.ps1 - host-side location driver for a Maestro run

Moves the driver emulator from its last fix to the ride pickup while the API
reports the ride `accepted`, refreshing at <= 10 s. The foreground driver app
must emit the injected fix so the server geofence can flip the ride to
`driver_arrived`. Host-side test tooling only (never imported by app/server).

Usage:
  pwsh -File scripts/android-geo-track.ps1 -Role driver -Email <email> -Password <password>
        [-Serial emulator-5556] [-ApiBase http://127.0.0.1:8099]
        [-SpeedMps <m/s> | -DurationMs <ms>] [-Steps <n>] [-IntervalSec <=10]
        [-DurationSec <s>] [-ThenComplete] [-StartLat <lat> -StartLng <lng>]
        [-StateFile <path>] [-TimeoutSec <s>] [-ArrivalTimeoutSec <s>]
        [-PollMs <ms>] [-NudgeMeters <m>] [-DryRun]

Credentials (never logged):
  -Email/-Password, or ANDROID_GEO_TRACK_EMAIL / ANDROID_GEO_TRACK_PASSWORD,
  or E2E_DRIVER_EMAIL/E2E_DRIVER_PASSWORD (rider: E2E_RIDER_* / E2E_PASSWORD).

Sync:
  POST /api/v1/auth/login
  GET  /api/v1/driver/rides/current (rider: GET /api/v1/rides/current)
  while accepted -> interpolate driver emulator from last fix to ride pickup
                    via adb -s <serial> emu geo fix <lng> <lat> (lng FIRST)
  driver_arrived  -> stop, or hold at pickup for -DurationSec; with
                    -ThenComplete write in_progress then completed
                    (PUT /api/v1/driver/rides/:id/status)

Last fix resolution: -StartLat/-StartLng -> -StateFile -> driver's server
location -> 120 m north of pickup (so the approach still moves).

Examples:
  pwsh -File scripts/android-geo-track.ps1 -Role driver -Email driver@test.com -Password SecurePass1 -SpeedMps 8 -ThenComplete
  pwsh -File scripts/android-geo-track.ps1 -Role driver -DurationMs 5000 -DurationSec 20
  $env:ANDROID_GEO_TRACK_EMAIL='driver@test.com'; $env:ANDROID_GEO_TRACK_PASSWORD='SecurePass1'
  pwsh -File scripts/android-geo-track.ps1 -Role driver
'@
}

$script:TrackRole = $Role
$script:TrackSerial = ''
$script:TrackAdbPath = ''
$script:TrackApiBase = ''
$script:TrackEmail = ''
$script:TrackStatePath = ''
$script:TrackToken = ''
$script:TrackRideId = ''
$script:TrackStatus = ''
$script:TrackLastFix = $null

function Update-TrackStatus {
    param([string]$Status, [string]$RideId = $script:TrackRideId, [string]$ErrorMessage = '')
    $script:TrackStatus = $Status
    if (-not [string]::IsNullOrWhiteSpace($RideId)) { $script:TrackRideId = $RideId }
    Write-AndroidGeoStateFile `
        -Path $script:TrackStatePath `
        -Role $script:TrackRole `
        -Serial $script:TrackSerial `
        -Status $script:TrackStatus `
        -RideId $script:TrackRideId `
        -Fix $script:TrackLastFix `
        -ErrorMessage $ErrorMessage
}

function Set-TrackFix {
    param(
        [parameter(Mandatory = $true)][hashtable]$Fix,
        [string]$Status = '',
        [string]$RideId = ''
    )
    $position = Assert-AndroidGeoPosition -Lat ([double]$Fix.lat) -Lng ([double]$Fix.lng) -Label 'track fix'
    $fixArgs = Get-AndroidGeoFixArgs -Serial $script:TrackSerial -Lat $position.lat -Lng $position.lng
    $null = Invoke-AndroidGeoAdb -AdbPath $script:TrackAdbPath -Arguments $fixArgs
    $script:TrackLastFix = @{ lat = [double]$position.lat; lng = [double]$position.lng }
    if (-not [string]::IsNullOrWhiteSpace($Status)) { $script:TrackStatus = $Status }
    if (-not [string]::IsNullOrWhiteSpace($RideId)) { $script:TrackRideId = $RideId }
    Write-AndroidGeoStateFile `
        -Path $script:TrackStatePath `
        -Role $script:TrackRole `
        -Serial $script:TrackSerial `
        -Status $script:TrackStatus `
        -RideId $script:TrackRideId `
        -Fix $script:TrackLastFix
    Write-Host ("[track {0} {1}] geo fix lng={2} lat={3} status={4}" -f `
            $script:TrackRole, `
            $script:TrackSerial, `
            (Format-AndroidGeoNumber -Value $position.lng), `
            (Format-AndroidGeoNumber -Value $position.lat), `
            $script:TrackStatus)
}

function Get-TrackCurrentRide {
    $path = if ($Role -eq 'driver') { '/api/v1/driver/rides/current' } else { '/api/v1/rides/current' }
    $response = Invoke-AndroidGeoHttp -Method GET -Uri ($script:TrackApiBase + $path) -Token $script:TrackToken
    if (-not $response.Ok) {
        throw "GET $path failed (HTTP $($response.StatusCode)): $($response.Error)"
    }
    if ($null -eq $response.Data -or $null -eq $response.Data.ride) { return $null }
    return $response.Data.ride
}

function Get-TrackDriverServerFix {
    param([string]$UserId)
    if ([string]::IsNullOrWhiteSpace($UserId)) { return $null }
    $response = Invoke-AndroidGeoHttp -Method GET -Uri ($script:TrackApiBase + '/api/v1/drivers/' + $UserId + '/location') -Token $script:TrackToken -TimeoutSec 5
    if (-not $response.Ok -or $null -eq $response.Data) { return $null }
    try {
        $lat = [double]$response.Data.lat
        $lng = [double]$response.Data.lng
        return (Assert-AndroidGeoPosition -Lat $lat -Lng $lng -Label 'server driver location')
    } catch {
        return $null
    }
}

function Invoke-TrackAdvanceStatus {
    param([parameter(Mandatory = $true)][string]$Status)
    $uri = $script:TrackApiBase + '/api/v1/driver/rides/' + $script:TrackRideId + '/status'
    $response = Invoke-AndroidGeoHttp -Method PUT -Uri $uri -Body @{ status = $Status } -Token $script:TrackToken
    if (-not $response.Ok) {
        throw "PUT ride status '$Status' failed (HTTP $($response.StatusCode)): $($response.Error)"
    }
    Update-TrackStatus -Status $Status
    Write-Host ("[track {0} {1}] status -> {2} (ride {3})" -f $script:TrackRole, $script:TrackSerial, $Status, $script:TrackRideId)
}

try {
    if ($Help) {
        Show-AndroidGeoTrackHelp
        exit 0
    }

    if ($ThenComplete -and $Role -ne 'driver') {
        throw '-ThenComplete is only supported with -Role driver (status writes use the driver token)'
    }
    if ($IntervalSec -le 0.0 -or [double]::IsNaN($IntervalSec) -or [double]::IsInfinity($IntervalSec)) {
        throw '-IntervalSec must be > 0'
    }
    if ($IntervalSec -gt 10.0) {
        throw '-IntervalSec must be <= 10 seconds so fixes stay inside the 30 s geo freshness window'
    }
    if ($DurationMs -lt 0.0 -or [double]::IsNaN($DurationMs) -or [double]::IsInfinity($DurationMs)) {
        throw '-DurationMs must be a finite number >= 0'
    }
    if ($SpeedMps -lt 0.0 -or [double]::IsNaN($SpeedMps) -or [double]::IsInfinity($SpeedMps)) {
        throw '-SpeedMps must be a finite number >= 0'
    }
    if ($Steps -lt 1) { throw '-Steps must be >= 1' }
    if ($DurationSec -lt 0.0 -or [double]::IsNaN($DurationSec) -or [double]::IsInfinity($DurationSec)) {
        throw '-DurationSec must be a finite number >= 0'
    }
    if ($TimeoutSec -le 0.0 -or [double]::IsNaN($TimeoutSec) -or [double]::IsInfinity($TimeoutSec)) {
        throw '-TimeoutSec must be > 0'
    }
    if ($ArrivalTimeoutSec -le 0.0 -or [double]::IsNaN($ArrivalTimeoutSec) -or [double]::IsInfinity($ArrivalTimeoutSec)) {
        throw '-ArrivalTimeoutSec must be > 0'
    }
    if ($PollMs -le 0.0 -or [double]::IsNaN($PollMs) -or [double]::IsInfinity($PollMs)) {
        throw '-PollMs must be > 0'
    }
    if ($NudgeMeters -lt 0.0 -or [double]::IsNaN($NudgeMeters) -or [double]::IsInfinity($NudgeMeters)) {
        throw '-NudgeMeters must be a finite number >= 0'
    }
    $hasStartLat = -not [string]::IsNullOrWhiteSpace($StartLat)
    $hasStartLng = -not [string]::IsNullOrWhiteSpace($StartLng)
    if ($hasStartLat -ne $hasStartLng) {
        throw '-StartLat and -StartLng must be supplied together'
    }
    $explicitStart = $null
    if ($hasStartLat) {
        $startLatValue = ConvertTo-AndroidGeoNumber -Raw $StartLat -Label 'StartLat'
        $startLngValue = ConvertTo-AndroidGeoNumber -Raw $StartLng -Label 'StartLng'
        $explicitStart = Assert-AndroidGeoPosition -Lat $startLatValue -Lng $startLngValue -Label 'start position'
    }

    $script:TrackApiBase = $ApiBase
    if ([string]::IsNullOrWhiteSpace($script:TrackApiBase)) {
        $envBase = [Environment]::GetEnvironmentVariable('API_BASE')
        if ([string]::IsNullOrWhiteSpace($envBase)) { $envBase = [Environment]::GetEnvironmentVariable('E2E_API_BASE') }
        if ([string]::IsNullOrWhiteSpace($envBase)) { $envBase = 'http://127.0.0.1:8099' }
        $script:TrackApiBase = $envBase
    }
    $script:TrackApiBase = $script:TrackApiBase.Trim()
    while ($script:TrackApiBase.EndsWith('/')) { $script:TrackApiBase = $script:TrackApiBase.Substring(0, $script:TrackApiBase.Length - 1) }

    $roleEmailEnv = if ($Role -eq 'driver') { 'E2E_DRIVER_EMAIL' } else { 'E2E_RIDER_EMAIL' }
    $rolePasswordEnv = if ($Role -eq 'driver') { 'E2E_DRIVER_PASSWORD' } else { 'E2E_RIDER_PASSWORD' }
    $emailValue = $Email
    if ([string]::IsNullOrWhiteSpace($emailValue)) {
        $emailValue = [Environment]::GetEnvironmentVariable('ANDROID_GEO_TRACK_EMAIL')
    }
    if ([string]::IsNullOrWhiteSpace($emailValue)) {
        $emailValue = [Environment]::GetEnvironmentVariable($roleEmailEnv)
    }
    if ([string]::IsNullOrWhiteSpace($emailValue)) { $emailValue = '' } else { $emailValue = $emailValue.Trim() }

    $passwordValue = $Password
    if ([string]::IsNullOrWhiteSpace($passwordValue)) {
        $passwordValue = [Environment]::GetEnvironmentVariable('ANDROID_GEO_TRACK_PASSWORD')
    }
    if ([string]::IsNullOrWhiteSpace($passwordValue)) {
        $passwordValue = [Environment]::GetEnvironmentVariable($rolePasswordEnv)
    }
    if ([string]::IsNullOrWhiteSpace($passwordValue)) {
        $passwordValue = [Environment]::GetEnvironmentVariable('E2E_PASSWORD')
    }

    if ($DryRun) {
        if (-not [string]::IsNullOrWhiteSpace($Serial)) {
            $script:TrackSerial = $Serial.Trim()
        } else {
            $script:TrackSerial = Resolve-AndroidGeoRoleSerial -Role $Role -NoAdb
        }
        $ridePath = if ($Role -eq 'driver') { '/api/v1/driver/rides/current' } else { '/api/v1/rides/current' }
        Write-Host ("[dry-run] role={0} serial={1} api={2}" -f $Role, $script:TrackSerial, $script:TrackApiBase)
        Write-Host ("[dry-run] POST {0}/api/v1/auth/login" -f $script:TrackApiBase)
        Write-Host ("[dry-run] poll GET {0}{1} every {2} ms (timeout {3} s)" -f $script:TrackApiBase, $ridePath, [int]$PollMs, $TimeoutSec)
        Write-Host ("[dry-run] while accepted: adb -s {0} emu geo fix <lng> <lat> (lng FIRST) interpolate last fix -> pickup at <= {1} s refresh; speed={2} m/s duration={3} ms steps={4}" -f $script:TrackSerial, $IntervalSec, $SpeedMps, $DurationMs, $Steps)
        if ($Role -eq 'driver') {
            $after = if ($ThenComplete) { 'write in_progress then completed via PUT /api/v1/driver/rides/:id/status' } else { 'stop' }
            if ($DurationSec -gt 0.0) { $after = "hold at pickup for $DurationSec s, then $after" }
            Write-Host ("[dry-run] after driver_arrived: {0}" -f $after)
        } else {
            Write-Host ("[dry-run] rider role: hold rider emulator at ride pickup while active (durationSec={0})" -f $DurationSec)
        }
        Write-Host ("[dry-run] state file: {0}" -f $(if ($StateFile) { $StateFile } else { 'temp per role' }))
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($emailValue)) {
        throw 'No email supplied. Pass -Email or set ANDROID_GEO_TRACK_EMAIL (or E2E_DRIVER_EMAIL / E2E_RIDER_EMAIL).'
    }
    if ([string]::IsNullOrWhiteSpace($passwordValue)) {
        throw 'No password supplied. Pass -Password or set ANDROID_GEO_TRACK_PASSWORD (or E2E_DRIVER_PASSWORD / E2E_RIDER_PASSWORD / E2E_PASSWORD).'
    }
    $script:TrackEmail = $emailValue

    $script:TrackAdbPath = Resolve-AndroidGeoAdbPath -AdbOverride $Adb
    $rawDevices = Get-AndroidGeoDevicesListing -AdbPath $script:TrackAdbPath
    $devices = @(ConvertFrom-AndroidGeoDevicesOutput -Text $rawDevices)
    if (-not [string]::IsNullOrWhiteSpace($Serial)) {
        $script:TrackSerial = $Serial.Trim()
    } else {
        $script:TrackSerial = Resolve-AndroidGeoRoleSerial -Role $Role -Devices $devices
    }
    $null = Assert-AndroidGeoDeviceReady -AdbPath $script:TrackAdbPath -Serial $script:TrackSerial -Devices $devices

    if ([string]::IsNullOrWhiteSpace($StateFile)) {
        $script:TrackStatePath = Join-Path ([System.IO.Path]::GetTempPath()) ("ride-hailing-android-geo-{0}.json" -f $Role)
    } else {
        $script:TrackStatePath = $StateFile
    }
    if ($null -ne $explicitStart) {
        $script:TrackLastFix = $explicitStart
    } elseif (-not [string]::IsNullOrWhiteSpace($script:TrackStatePath) -and (Test-Path -LiteralPath $script:TrackStatePath)) {
        try {
            $existing = Get-Content -LiteralPath $script:TrackStatePath -Raw | ConvertFrom-Json
            if ($null -ne $existing.lastLat -and $null -ne $existing.lastLng) {
                $script:TrackLastFix = Assert-AndroidGeoPosition -Lat ([double]$existing.lastLat) -Lng ([double]$existing.lastLng) -Label 'state last fix'
            }
        } catch {
            $script:TrackLastFix = $null
        }
    }

    $login = Invoke-AndroidGeoHttp -Method POST -Uri ($script:TrackApiBase + '/api/v1/auth/login') -Body @{ email = $emailValue; password = $passwordValue }
    if (-not $login.Ok) {
        throw "login failed for role ${Role} (HTTP $($login.StatusCode)): $($login.Error)"
    }
    $script:TrackToken = [string]$login.Data.access_token
    if ([string]::IsNullOrWhiteSpace($script:TrackToken)) {
        throw 'login response did not include access_token'
    }
    $userId = ''
    if ($login.Data.user -and $login.Data.user.id) { $userId = [string]$login.Data.user.id }
    Write-Host ("[track {0} {1}] logged in (api {2})" -f $Role, $script:TrackSerial, $script:TrackApiBase)

    if ($null -eq $script:TrackLastFix -and $Role -eq 'driver') {
        $serverFix = Get-TrackDriverServerFix -UserId $userId
        if ($null -ne $serverFix) { $script:TrackLastFix = $serverFix }
    }
    Update-TrackStatus -Status 'starting' -RideId ''

    $pollDelayMs = [int][Math]::Max(1, [Math]::Round($PollMs))
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $ride = $null
    while ((Get-Date) -lt $deadline) {
        $ride = Get-TrackCurrentRide
        if ($null -ne $ride) { break }
        Update-TrackStatus -Status 'waiting' -RideId ''
        Start-Sleep -Milliseconds $pollDelayMs
    }
    if ($null -eq $ride) {
        throw "timed out after $TimeoutSec s waiting for an active ride (role $Role)"
    }

    $rideId = [string]$ride.id
    $status = [string]$ride.status
    $pickup = Assert-AndroidGeoPosition -Lat ([double]$ride.pickup_lat) -Lng ([double]$ride.pickup_lng) -Label 'ride pickup'
    $script:TrackRideId = $rideId
    $script:TrackStatus = $status

    if ($Role -eq 'driver') {
        if ($status -eq 'accepted') {
            if ($null -eq $script:TrackLastFix) {
                # No last fix anywhere: start outside the default 80 m arrive
                # radius so the approach moves and the app emits fresh fixes.
                $fallback = Get-AndroidGeoDestinationPoint -Lat $pickup.lat -Lng $pickup.lng -Meters 120.0 -BearingDeg 0.0
                $script:TrackLastFix = Assert-AndroidGeoPosition -Lat $fallback.lat -Lng $fallback.lng -Label 'fallback start'
                Write-Host ("[track {0} {1}] no last fix found; starting 120 m north of pickup" -f $Role, $script:TrackSerial)
            }
            Write-Host ("[track {0} {1}] ride {2} accepted; driving from lng={3} lat={4} to pickup lng={5} lat={6}" -f `
                    $Role, $script:TrackSerial, $rideId, `
                    (Format-AndroidGeoNumber -Value $script:TrackLastFix.lng), `
                    (Format-AndroidGeoNumber -Value $script:TrackLastFix.lat), `
                    (Format-AndroidGeoNumber -Value $pickup.lng), `
                    (Format-AndroidGeoNumber -Value $pickup.lat))
            $approachPlan = @(New-AndroidGeoFixPlan `
                    -Command 'move' `
                    -From $script:TrackLastFix `
                    -To $pickup `
                    -NudgeMeters $NudgeMeters `
                    -Bearing 0 `
                    -DurationMs $DurationMs `
                    -Steps $Steps `
                    -DurationSec 0 `
                    -IntervalSec $IntervalSec `
                    -SpeedMps $SpeedMps)
            foreach ($fix in $approachPlan) {
                if ($fix.DelayMs -gt 0) {
                    Start-Sleep -Milliseconds ([int][Math]::Round($fix.DelayMs))
                }
                Set-TrackFix -Fix @{ lat = $fix.Lat; lng = $fix.Lng } -Status 'accepted' -RideId $rideId
                $check = Get-TrackCurrentRide
                if ($null -eq $check) {
                    throw "ride $rideId disappeared during approach"
                }
                if ([string]$check.status -ne 'accepted') {
                    $ride = $check
                    $rideId = [string]$check.id
                    $status = [string]$check.status
                    $script:TrackRideId = $rideId
                    $script:TrackStatus = $status
                    break
                }
            }

            if ($status -eq 'accepted') {
                $arrivalDeadline = (Get-Date).AddSeconds($ArrivalTimeoutSec)
                $lastInjection = Get-Date
                $refreshIndex = 0
                while ((Get-Date) -lt $arrivalDeadline) {
                    $check = Get-TrackCurrentRide
                    if ($null -eq $check) {
                        throw "ride $rideId disappeared while waiting for driver_arrived"
                    }
                    $ride = $check
                    $status = [string]$check.status
                    $script:TrackStatus = $status
                    if ($status -ne 'accepted') { break }
                    if (((Get-Date) - $lastInjection).TotalMilliseconds -ge ($IntervalSec * 1000.0)) {
                        $refreshIndex += 1
                        $offsetBearing = if (($refreshIndex % 2) -eq 1) { 0.0 } else { 180.0 }
                        $refreshPoint = Get-AndroidGeoDestinationPoint -Lat $pickup.lat -Lng $pickup.lng -Meters $NudgeMeters -BearingDeg $offsetBearing
                        Set-TrackFix -Fix $refreshPoint -Status 'accepted' -RideId $rideId
                        $lastInjection = Get-Date
                    }
                    Start-Sleep -Milliseconds $pollDelayMs
                }
                if ($status -eq 'accepted') {
                    throw "timed out after $ArrivalTimeoutSec s waiting for driver_arrived. Keep the driver app foregrounded on $($script:TrackSerial) so it emits the injected fixes (generated by scripts/android-geo.ps1)."
                }
                Update-TrackStatus -Status $status -RideId $rideId
            }
        } else {
            Update-TrackStatus -Status $status -RideId $rideId
        }

        if ($status -eq 'driver_arrived') {
            if ($DurationSec -gt 0.0) {
                Write-Host ("[track {0} {1}] holding at pickup for {2} s" -f $Role, $script:TrackSerial, $DurationSec)
                $holdPlan = @(New-AndroidGeoFixPlan `
                        -Command 'hold' `
                        -Position $pickup `
                        -NudgeMeters $NudgeMeters `
                        -Bearing 0 `
                        -DurationSec $DurationSec `
                        -IntervalSec $IntervalSec)
                $skipFirst = $true
                foreach ($fix in $holdPlan) {
                    if ($skipFirst) { $skipFirst = $false; continue }
                    if ($fix.DelayMs -gt 0) {
                        Start-Sleep -Milliseconds ([int][Math]::Round($fix.DelayMs))
                    }
                    Set-TrackFix -Fix @{ lat = $fix.Lat; lng = $fix.Lng } -Status 'driver_arrived' -RideId $rideId
                }
            }
            if ($ThenComplete) {
                Invoke-TrackAdvanceStatus -Status 'in_progress'
                Invoke-TrackAdvanceStatus -Status 'completed'
                $status = 'completed'
            }
            exit 0
        }

        if ($ThenComplete) {
            if ($status -eq 'in_progress') {
                Invoke-TrackAdvanceStatus -Status 'completed'
                exit 0
            }
            if ($status -eq 'completed') {
                Update-TrackStatus -Status 'completed' -RideId $rideId
                exit 0
            }
        }
        Update-TrackStatus -Status $status -RideId $rideId
        Write-Host ("[track {0} {1}] ride status is {2}; stopping" -f $Role, $script:TrackSerial, $status)
        exit 0
    }

    # Rider role: hold the rider emulator at the ride pickup while active.
    $riderDeadline = if ($DurationSec -gt 0.0) { (Get-Date).AddSeconds($DurationSec) } else { (Get-Date).AddSeconds($TimeoutSec) }
    $lastInjection = Get-Date
    $refreshIndex = 0
    Set-TrackFix -Fix $pickup -Status $status -RideId $rideId
    while ((Get-Date) -lt $riderDeadline) {
        Start-Sleep -Milliseconds $pollDelayMs
        $check = Get-TrackCurrentRide
        if ($null -eq $check) { $status = 'completed'; break }
        $status = [string]$check.status
        if ($status -eq 'completed') { break }
        if (((Get-Date) - $lastInjection).TotalMilliseconds -ge ($IntervalSec * 1000.0)) {
            $refreshIndex += 1
            $offsetBearing = if (($refreshIndex % 2) -eq 1) { 0.0 } else { 180.0 }
            $refreshPoint = Get-AndroidGeoDestinationPoint -Lat $pickup.lat -Lng $pickup.lng -Meters $NudgeMeters -BearingDeg $offsetBearing
            Set-TrackFix -Fix $refreshPoint -Status $status -RideId $rideId
            $lastInjection = Get-Date
        }
    }
    Update-TrackStatus -Status $status -RideId $rideId
    Write-Host ("[track {0} {1}] rider hold finished (status {2})" -f $Role, $script:TrackSerial, $status)
    exit 0
} catch {
    $message = $_.Exception.Message
    if (-not [string]::IsNullOrWhiteSpace($script:TrackStatePath)) {
        try {
            Write-AndroidGeoStateFile `
                -Path $script:TrackStatePath `
                -Role $script:TrackRole `
                -Serial $script:TrackSerial `
                -Status $(if ($script:TrackStatus) { $script:TrackStatus } else { 'error' }) `
                -RideId $script:TrackRideId `
                -Fix $script:TrackLastFix `
                -ErrorMessage $message
        } catch {
            # Best-effort state write; the original error below is what matters.
        }
    }
    [Console]::Error.WriteLine("android-geo-track: " + $message)
    exit 1
}
