# Shared helpers for Android emulator location injection.
#
# This file is dot-sourced by scripts/android-geo.ps1,
# scripts/android-devices.ps1, scripts/android-geo-track.ps1 and
# scripts/android-two-emulator.ps1. It is not a CLI entry point.
#
# The only place that knows how to call adb for a location fix lives here:
#   adb -s <serial> emu geo fix <longitude> <latitude>
# Longitude comes FIRST. Everything else calls Get-AndroidGeoFixArgs /
# Invoke-AndroidGeoFix so the order cannot drift.

# ---------------------------------------------------------------------------
# Small numeric / coordinate primitives (mirrors e2e/web-geo.ts)
# ---------------------------------------------------------------------------

function ConvertTo-AndroidGeoRadians {
    param([parameter(Mandatory = $true)][double]$Degrees)
    return ($Degrees * [Math]::PI) / 180.0
}

function ConvertFrom-AndroidGeoRadians {
    param([parameter(Mandatory = $true)][double]$Radians)
    return ($Radians * 180.0) / [Math]::PI
}

function Get-AndroidGeoNormalizedLongitude {
    param([parameter(Mandatory = $true)][double]$Lng)
    $wrapped = (((($Lng + 180.0) % 360.0) + 360.0) % 360.0) - 180.0
    if ($wrapped -eq -180.0 -and $Lng -gt 0) { return 180.0 }
    return $wrapped
}

function Assert-AndroidGeoLatitude {
    param([parameter(Mandatory = $true)][double]$Lat, [string]$Label = 'latitude')
    if ([double]::IsNaN($Lat) -or [double]::IsInfinity($Lat)) {
        throw "$Label must be a finite number"
    }
    if ($Lat -lt -90.0 -or $Lat -gt 90.0) {
        throw "$Label must be between -90 and 90 (got $Lat)"
    }
    return $Lat
}

function Assert-AndroidGeoLongitude {
    param([parameter(Mandatory = $true)][double]$Lng, [string]$Label = 'longitude')
    if ([double]::IsNaN($Lng) -or [double]::IsInfinity($Lng)) {
        throw "$Label must be a finite number"
    }
    if ($Lng -lt -180.0 -or $Lng -gt 180.0) {
        throw "$Label must be between -180 and 180 (got $Lng)"
    }
    return $Lng
}

function Assert-AndroidGeoPosition {
    param([parameter(Mandatory = $true)][double]$Lat, [parameter(Mandatory = $true)][double]$Lng, [string]$Label = 'position')
    $null = Assert-AndroidGeoLatitude -Lat $Lat -Label "$Label latitude"
    $null = Assert-AndroidGeoLongitude -Lng $Lng -Label "$Label longitude"
    return @{ lat = [double]$Lat; lng = [double]$Lng }
}

function ConvertTo-AndroidGeoNumber {
    param([string]$Raw, [parameter(Mandatory = $true)][string]$Label)
    if ($null -eq $Raw -or $Raw.Trim() -eq '') {
        throw "$Label requires a number"
    }
    $trimmed = $Raw.Trim()
    [double]$value = 0.0
    if (-not [double]::TryParse(
            $trimmed,
            [System.Globalization.NumberStyles]::Float,
            [System.Globalization.CultureInfo]::InvariantCulture,
            [ref]$value)) {
        throw "$Label must be a finite number (got '$Raw')"
    }
    if ([double]::IsNaN($value) -or [double]::IsInfinity($value)) {
        throw "$Label must be a finite number (got '$Raw')"
    }
    return $value
}

function ConvertFrom-AndroidGeoLatLng {
    param([string]$Raw, [string]$Label = 'position')
    if ($null -eq $Raw -or $Raw.Trim() -eq '') {
        throw "$Label requires 'lat,lng'"
    }
    $parts = $Raw.Split(',')
    if ($parts.Length -ne 2) {
        throw "$Label must be formatted as 'lat,lng' (got '$Raw')"
    }
    $lat = ConvertTo-AndroidGeoNumber -Raw $parts[0] -Label "$Label latitude"
    $lng = ConvertTo-AndroidGeoNumber -Raw $parts[1] -Label "$Label longitude"
    return (Assert-AndroidGeoPosition -Lat $lat -Lng $lng -Label $Label)
}

function Format-AndroidGeoNumber {
    param([parameter(Mandatory = $true)][double]$Value)
    if ([double]::IsNaN($Value) -or [double]::IsInfinity($Value)) {
        throw 'coordinate must be a finite number'
    }
    if ([Math]::Abs($Value) -lt 1e-12) { $Value = 0.0 }
    $rounded = [Math]::Round($Value, 7)
    return $rounded.ToString('0.#######', [System.Globalization.CultureInfo]::InvariantCulture)
}

function Get-AndroidGeoDestinationPoint {
    param(
        [parameter(Mandatory = $true)][double]$Lat,
        [parameter(Mandatory = $true)][double]$Lng,
        [parameter(Mandatory = $true)][double]$Meters,
        [double]$BearingDeg = 0.0
    )
    $null = Assert-AndroidGeoPosition -Lat $Lat -Lng $Lng -Label 'from'
    if ([double]::IsNaN($Meters) -or [double]::IsInfinity($Meters) -or $Meters -lt 0.0) {
        throw "Meters must be a finite number >= 0 (got $Meters)"
    }
    if ([double]::IsNaN($BearingDeg) -or [double]::IsInfinity($BearingDeg)) {
        throw 'BearingDeg must be a finite number'
    }
    if ($Meters -eq 0.0) { return @{ lat = [double]$Lat; lng = [double]$Lng } }

    $earthRadiusM = 6371008.8
    $angular = $Meters / $earthRadiusM
    $bearing = ConvertTo-AndroidGeoRadians -Degrees $BearingDeg
    $lat1 = ConvertTo-AndroidGeoRadians -Degrees $Lat
    $lng1 = ConvertTo-AndroidGeoRadians -Degrees $Lng
    $sinLat2 = ([Math]::Sin($lat1) * [Math]::Cos($angular)) +
        ([Math]::Cos($lat1) * [Math]::Sin($angular) * [Math]::Cos($bearing))
    $sinLat2 = [Math]::Max(-1.0, [Math]::Min(1.0, $sinLat2))
    $lat2 = [Math]::Asin($sinLat2)
    $lng2 = $lng1 + [Math]::Atan2(
        [Math]::Sin($bearing) * [Math]::Sin($angular) * [Math]::Cos($lat1),
        [Math]::Cos($angular) - ([Math]::Sin($lat1) * [Math]::Sin($lat2)))
    return @{
        lat = ConvertFrom-AndroidGeoRadians -Radians $lat2
        lng = Get-AndroidGeoNormalizedLongitude -Lng (ConvertFrom-AndroidGeoRadians -Radians $lng2)
    }
}

function Get-AndroidGeoDistanceMeters {
    param(
        [parameter(Mandatory = $true)][double]$Lat1,
        [parameter(Mandatory = $true)][double]$Lng1,
        [parameter(Mandatory = $true)][double]$Lat2,
        [parameter(Mandatory = $true)][double]$Lng2
    )
    $null = Assert-AndroidGeoPosition -Lat $Lat1 -Lng $Lng1 -Label 'from'
    $null = Assert-AndroidGeoPosition -Lat $Lat2 -Lng $Lng2 -Label 'to'
    $earthRadiusM = 6371008.8
    $dLat = ConvertTo-AndroidGeoRadians -Degrees ($Lat2 - $Lat1)
    $dLng = ConvertTo-AndroidGeoRadians -Degrees ($Lng2 - $Lng1)
    $lat1Rad = ConvertTo-AndroidGeoRadians -Degrees $Lat1
    $lat2Rad = ConvertTo-AndroidGeoRadians -Degrees $Lat2
    $a = ([Math]::Sin($dLat / 2.0) * [Math]::Sin($dLat / 2.0)) +
        ([Math]::Cos($lat1Rad) *
         [Math]::Cos($lat2Rad) *
         [Math]::Sin($dLng / 2.0) * [Math]::Sin($dLng / 2.0))
    $c = 2.0 * [Math]::Atan2([Math]::Sqrt($a), [Math]::Sqrt([Math]::Max(0.0, 1.0 - $a)))
    return $earthRadiusM * $c
}

function ConvertTo-AndroidGeoUnitVector {
    param([parameter(Mandatory = $true)][double]$Lat, [parameter(Mandatory = $true)][double]$Lng)
    $latRad = ConvertTo-AndroidGeoRadians -Degrees $Lat
    $lngRad = ConvertTo-AndroidGeoRadians -Degrees $Lng
    $cosLat = [Math]::Cos($latRad)
    $x = $cosLat * [Math]::Cos($lngRad)
    $y = $cosLat * [Math]::Sin($lngRad)
    $z = [Math]::Sin($latRad)
    return @($x, $y, $z)
}

function ConvertFrom-AndroidGeoUnitVector {
    param([double]$X, [double]$Y, [double]$Z)
    $norm = [Math]::Sqrt(($X * $X) + ($Y * $Y) + ($Z * $Z))
    $nx = if ($norm -eq 0.0) { 0.0 } else { $X / $norm }
    $ny = if ($norm -eq 0.0) { 0.0 } else { $Y / $norm }
    $nz = if ($norm -eq 0.0) { 0.0 } else { $Z / $norm }
    return @{
        lat = ConvertFrom-AndroidGeoRadians -Radians ([Math]::Asin([Math]::Max(-1.0, [Math]::Min(1.0, $nz))))
        lng = Get-AndroidGeoNormalizedLongitude -Lng (ConvertFrom-AndroidGeoRadians -Radians ([Math]::Atan2($ny, $nx)))
    }
}

function Get-AndroidGeoInterpolation {
    param(
        [parameter(Mandatory = $true)][double]$FromLat,
        [parameter(Mandatory = $true)][double]$FromLng,
        [parameter(Mandatory = $true)][double]$ToLat,
        [parameter(Mandatory = $true)][double]$ToLng,
        [parameter(Mandatory = $true)][double]$T
    )
    $null = Assert-AndroidGeoPosition -Lat $FromLat -Lng $FromLng -Label 'from'
    $null = Assert-AndroidGeoPosition -Lat $ToLat -Lng $ToLng -Label 'to'
    if ([double]::IsNaN($T) -or [double]::IsInfinity($T)) {
        throw 'T must be a finite number'
    }
    if ($T -le 0.0) { return @{ lat = [double]$FromLat; lng = [double]$FromLng } }
    if ($T -ge 1.0) { return @{ lat = [double]$ToLat; lng = [double]$ToLng } }

    $a = @(ConvertTo-AndroidGeoUnitVector -Lat $FromLat -Lng $FromLng)
    $b = @(ConvertTo-AndroidGeoUnitVector -Lat $ToLat -Lng $ToLng)
    $dot = ($a[0] * $b[0]) + ($a[1] * $b[1]) + ($a[2] * $b[2])
    $dot = [Math]::Max(-1.0, [Math]::Min(1.0, $dot))
    $omega = [Math]::Acos($dot)
    if ($omega -lt 1e-12) { return @{ lat = [double]$FromLat; lng = [double]$FromLng } }
    $sinOmega = [Math]::Sin($omega)
    if ([Math]::Abs($sinOmega) -lt 1e-12) {
        return (ConvertFrom-AndroidGeoUnitVector `
                -X ($a[0] + (($b[0] - $a[0]) * $T)) `
                -Y ($a[1] + (($b[1] - $a[1]) * $T)) `
                -Z ($a[2] + (($b[2] - $a[2]) * $T)))
    }
    $weightA = [Math]::Sin((1.0 - $T) * $omega) / $sinOmega
    $weightB = [Math]::Sin($T * $omega) / $sinOmega
    return (ConvertFrom-AndroidGeoUnitVector `
            -X (($weightA * $a[0]) + ($weightB * $b[0])) `
            -Y (($weightA * $a[1]) + ($weightB * $b[1])) `
            -Z (($weightA * $a[2]) + ($weightB * $b[2])))
}

# ---------------------------------------------------------------------------
# adb location primitive (longitude first)
# ---------------------------------------------------------------------------

function Get-AndroidGeoFixArgs {
    param(
        [parameter(Mandatory = $true)][string]$Serial,
        [parameter(Mandatory = $true)][double]$Lat,
        [parameter(Mandatory = $true)][double]$Lng
    )
    if ([string]::IsNullOrWhiteSpace($Serial)) { throw 'serial is required' }
    $null = Assert-AndroidGeoLatitude -Lat $Lat -Label 'latitude'
    $null = Assert-AndroidGeoLongitude -Lng $Lng -Label 'longitude'
    # adb emu geo fix <longitude> <latitude>: longitude is FIRST.
    return @(
        '-s', $Serial.Trim(),
        'emu', 'geo', 'fix',
        (Format-AndroidGeoNumber -Value $Lng),
        (Format-AndroidGeoNumber -Value $Lat)
    )
}

function Format-AndroidGeoCommand {
    param([string]$Executable = 'adb', [string[]]$Arguments = @())
    $parts = @($Executable)
    foreach ($arg in $Arguments) {
        if ($arg -match '\s') { $parts += ('"' + $arg + '"') } else { $parts += $arg }
    }
    return ($parts -join ' ')
}

function Format-AndroidGeoFixCommand {
    param(
        [parameter(Mandatory = $true)][string]$Serial,
        [parameter(Mandatory = $true)][double]$Lat,
        [parameter(Mandatory = $true)][double]$Lng,
        [string]$AdbDisplay = 'adb'
    )
    return (Format-AndroidGeoCommand -Executable $AdbDisplay -Arguments (Get-AndroidGeoFixArgs -Serial $Serial -Lat $Lat -Lng $Lng))
}

# ---------------------------------------------------------------------------
# Plan builder (pure; used by DryRun and by live execution)
# ---------------------------------------------------------------------------

function New-AndroidGeoHoldFixes {
    param(
        [parameter(Mandatory = $true)][string]$Kind,
        [parameter(Mandatory = $true)][hashtable]$Target,
        [double]$NudgeMeters = 5.0,
        [double]$Bearing = 0.0,
        [double]$DurationSec = 0.0,
        [double]$IntervalSec = 10.0
    )
    $fixes = @()
    if ($DurationSec -le 0.0) { return $fixes }
    if ($IntervalSec -le 0.0) { throw 'IntervalSec must be > 0' }
    $intervalMs = $IntervalSec * 1000.0
    $durationMs = $DurationSec * 1000.0
    $refresh = 0
    [double]$at = $intervalMs
    while ($at -le ($durationMs + 0.0001)) {
        $refresh += 1
        $offsetBearing = if (($refresh % 2) -eq 1) { $Bearing } else { $Bearing + 180.0 }
        $point = Get-AndroidGeoDestinationPoint -Lat $Target.lat -Lng $Target.lng -Meters $NudgeMeters -BearingDeg $offsetBearing
        $fixes += [pscustomobject]@{
            Lat = [double]$point.lat
            Lng = [double]$point.lng
            DelayMs = [double]$intervalMs
            Kind = $Kind
        }
        $at += $intervalMs
    }
    return $fixes
}

function New-AndroidGeoFixPlan {
    param(
        [parameter(Mandatory = $true)]
        [ValidateSet('set', 'nudge', 'move', 'hold')]
        [string]$Command,
        [hashtable]$Position = $null,
        [hashtable]$From = $null,
        [hashtable]$To = $null,
        [double]$NudgeMeters = 5.0,
        [double]$Bearing = 0.0,
        [double]$DurationMs = 5000.0,
        [int]$Steps = 20,
        [double]$DurationSec = 0.0,
        [double]$IntervalSec = 10.0,
        [double]$SpeedMps = 0.0
    )
    if ($Steps -lt 1) { throw 'Steps must be >= 1' }
    if ($IntervalSec -le 0.0) { throw 'IntervalSec must be > 0' }
    if ($IntervalSec -gt 10.0) { throw 'IntervalSec must be <= 10 seconds (the strict geo freshness window is 30 s)' }
    if ($NudgeMeters -lt 0.0 -or [double]::IsNaN($NudgeMeters) -or [double]::IsInfinity($NudgeMeters)) {
        throw 'NudgeMeters must be a finite number >= 0'
    }
    if ($DurationMs -lt 0.0 -or [double]::IsNaN($DurationMs) -or [double]::IsInfinity($DurationMs)) {
        throw 'DurationMs must be a finite number >= 0'
    }
    if ($DurationSec -lt 0.0 -or [double]::IsNaN($DurationSec) -or [double]::IsInfinity($DurationSec)) {
        throw 'DurationSec must be a finite number >= 0'
    }
    if ($SpeedMps -lt 0.0 -or [double]::IsNaN($SpeedMps) -or [double]::IsInfinity($SpeedMps)) {
        throw 'SpeedMps must be a finite number >= 0'
    }

    $fixes = @()
    switch ($Command) {
        'set' {
            if ($null -eq $Position) { throw 'set requires -Lat and -Lng' }
            $target = Assert-AndroidGeoPosition -Lat $Position.lat -Lng $Position.lng -Label 'position'
            $fixes += [pscustomobject]@{ Lat = [double]$target.lat; Lng = [double]$target.lng; DelayMs = 0.0; Kind = 'set' }
            $fixes += @(New-AndroidGeoHoldFixes -Kind 'hold' -Target $target -NudgeMeters $NudgeMeters -Bearing $Bearing -DurationSec $DurationSec -IntervalSec $IntervalSec)
        }
        'nudge' {
            if ($null -eq $Position) { throw 'nudge requires -Lat and -Lng' }
            $base = Assert-AndroidGeoPosition -Lat $Position.lat -Lng $Position.lng -Label 'position'
            $target = Get-AndroidGeoDestinationPoint -Lat $base.lat -Lng $base.lng -Meters $NudgeMeters -BearingDeg $Bearing
            $target = Assert-AndroidGeoPosition -Lat $target.lat -Lng $target.lng -Label 'nudged position'
            $fixes += [pscustomobject]@{ Lat = [double]$target.lat; Lng = [double]$target.lng; DelayMs = 0.0; Kind = 'nudge' }
            $fixes += @(New-AndroidGeoHoldFixes -Kind 'hold' -Target $target -NudgeMeters $NudgeMeters -Bearing $Bearing -DurationSec $DurationSec -IntervalSec $IntervalSec)
        }
        'hold' {
            if ($null -eq $Position) { throw 'hold requires -Lat and -Lng' }
            $target = Assert-AndroidGeoPosition -Lat $Position.lat -Lng $Position.lng -Label 'position'
            $fixes += [pscustomobject]@{ Lat = [double]$target.lat; Lng = [double]$target.lng; DelayMs = 0.0; Kind = 'hold' }
            $fixes += @(New-AndroidGeoHoldFixes -Kind 'hold' -Target $target -NudgeMeters $NudgeMeters -Bearing $Bearing -DurationSec $DurationSec -IntervalSec $IntervalSec)
        }
        'move' {
            if ($null -eq $From -or $null -eq $To) { throw 'move requires -MoveFrom and a destination (-Lat/-Lng or -MoveTo)' }
            $start = Assert-AndroidGeoPosition -Lat $From.lat -Lng $From.lng -Label 'move start'
            $end = Assert-AndroidGeoPosition -Lat $To.lat -Lng $To.lng -Label 'move destination'
            $effectiveDurationMs = $DurationMs
            if ($SpeedMps -gt 0.0) {
                $distanceM = Get-AndroidGeoDistanceMeters -Lat1 $start.lat -Lng1 $start.lng -Lat2 $end.lat -Lng2 $end.lng
                $effectiveDurationMs = ($distanceM / $SpeedMps) * 1000.0
            }
            if ($effectiveDurationMs -lt 0.0) { $effectiveDurationMs = 0.0 }
            $effectiveSteps = $Steps
            if ($effectiveDurationMs -gt 0.0) {
                $minimumSteps = [int][Math]::Ceiling($effectiveDurationMs / ($IntervalSec * 1000.0)) + 1
                if ($minimumSteps -gt $effectiveSteps) { $effectiveSteps = $minimumSteps }
                if ($effectiveSteps -gt 10000) { $effectiveSteps = 10000 }
            } else {
                $effectiveSteps = 1
            }
            $stepDelayMs = if ($effectiveSteps -gt 1) { $effectiveDurationMs / [double]($effectiveSteps - 1) } else { 0.0 }
            for ($step = 1; $step -le $effectiveSteps; $step++) {
                if ($step -eq $effectiveSteps) {
                    $point = $end
                } else {
                    $t = [double]$step / [double]$effectiveSteps
                    $point = Get-AndroidGeoInterpolation -FromLat $start.lat -FromLng $start.lng -ToLat $end.lat -ToLng $end.lng -T $t
                }
                $delay = if ($step -eq 1) { 0.0 } else { $stepDelayMs }
                $fixes += [pscustomobject]@{
                    Lat = [double]$point.lat
                    Lng = [double]$point.lng
                    DelayMs = [double]$delay
                    Kind = 'move'
                }
            }
            $fixes += @(New-AndroidGeoHoldFixes -Kind 'hold' -Target $end -NudgeMeters $NudgeMeters -Bearing $Bearing -DurationSec $DurationSec -IntervalSec $IntervalSec)
        }
    }
    return $fixes
}

# ---------------------------------------------------------------------------
# adb discovery / preflight
# ---------------------------------------------------------------------------

function Resolve-AndroidGeoExecutablePath {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $null }
    $candidate = $Value.Trim().Trim('"')
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        return (Resolve-Path -LiteralPath $candidate).Path
    }
    if (Test-Path -LiteralPath $candidate -PathType Container) {
        foreach ($name in @('adb.exe', 'adb')) {
            $child = Join-Path $candidate $name
            if (Test-Path -LiteralPath $child -PathType Leaf) {
                return (Resolve-Path -LiteralPath $child).Path
            }
        }
    }
    $command = Get-Command $candidate -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        if ($command.Path) { return $command.Path }
        if ($command.Source) { return $command.Source }
        return $command.Definition
    }
    return $null
}

function Resolve-AndroidGeoAdbPath {
    param([string]$AdbOverride = '')
    if (-not [string]::IsNullOrWhiteSpace($AdbOverride)) {
        $resolved = Resolve-AndroidGeoExecutablePath -Value $AdbOverride
        if (-not $resolved) { throw "adb override '$AdbOverride' was not found (pass -Adb <path to adb>)"; }
        return $resolved
    }

    $envAdb = [Environment]::GetEnvironmentVariable('ADB')
    if (-not [string]::IsNullOrWhiteSpace($envAdb)) {
        $resolved = Resolve-AndroidGeoExecutablePath -Value $envAdb
        if (-not $resolved) { throw "ADB environment variable '$envAdb' does not point to an adb executable"; }
        return $resolved
    }

    $fromPath = Resolve-AndroidGeoExecutablePath -Value 'adb'
    if ($fromPath) { return $fromPath }

    $localAppData = [Environment]::GetEnvironmentVariable('LOCALAPPDATA')
    if ([string]::IsNullOrWhiteSpace($localAppData)) {
        $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
    }
    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($localAppData)) {
        $candidates += (Join-Path $localAppData 'Android\Sdk\platform-tools\adb.exe')
        $candidates += (Join-Path $localAppData 'Android\Sdk\platform-tools\adb')
    }
    foreach ($sdkVar in @('ANDROID_HOME', 'ANDROID_SDK_ROOT')) {
        $sdk = [Environment]::GetEnvironmentVariable($sdkVar)
        if (-not [string]::IsNullOrWhiteSpace($sdk)) {
            $candidates += (Join-Path $sdk 'platform-tools\adb.exe')
            $candidates += (Join-Path $sdk 'platform-tools\adb')
        }
    }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }

    throw "adb not found. Set the ADB environment variable, add adb to PATH, or install the Android SDK at %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe."
}

function Invoke-AndroidGeoAdb {
    param(
        [parameter(Mandatory = $true)][string]$AdbPath,
        [parameter(Mandatory = $true)][string[]]$Arguments,
        [int]$TimeoutSec = 30
    )
    if (-not (Test-Path -LiteralPath $AdbPath -PathType Leaf)) {
        throw "adb executable not found at '$AdbPath'"
    }
    $quoted = @()
    foreach ($argument in $Arguments) {
        if ($argument -match '\s') { $quoted += ('"' + ($argument -replace '"', '\"') + '"') } else { $quoted += $argument }
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $AdbPath
    $psi.Arguments = ($quoted -join ' ')
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    try {
        if (-not $process.Start()) {
            throw "could not start adb at '$AdbPath'"
        }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        $timeoutMs = if ($TimeoutSec -gt 0) { $TimeoutSec * 1000 } else { 30000 }
        if (-not $process.WaitForExit($timeoutMs)) {
            try { $process.Kill() } catch { }
            throw "adb $($Arguments -join ' ') timed out after $TimeoutSec s"
        }
        $stdoutText = $stdoutTask.Result
        $stderrText = $stderrTask.Result
        $text = (@($stdoutText, $stderrText) | Where-Object { -not [string]::IsNullOrEmpty($_) }) -join "`n"
        if ($process.ExitCode -ne 0) {
            throw "adb $($Arguments -join ' ') failed (exit $($process.ExitCode)): $text"
        }
        return $text
    } finally {
        $process.Dispose()
    }
}

function ConvertFrom-AndroidGeoDevicesOutput {
    param([string]$Text)
    $devices = @()
    if ($null -eq $Text) { return @() }
    foreach ($line in ($Text -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed -eq '') { continue }
        if ($trimmed -like 'List of devices attached*') { continue }
        if ($trimmed -like '*daemon not running*') { continue }
        if ($trimmed -like '*daemon started successfully*') { continue }
        if ($trimmed -like 'adb server*') { continue }
        if ($trimmed.StartsWith('*')) { continue }
        $parts = @($trimmed -split '\s+')
        if ($parts.Length -lt 2) { continue }
        $serial = $parts[0]
        $state = $parts[1]
        $infoStart = 2
        if ($state -eq 'no' -and $parts.Length -ge 3 -and $parts[2] -eq 'permissions') {
            $state = 'no permissions'
            $infoStart = 3
        }
        $info = @{}
        for ($i = $infoStart; $i -lt $parts.Length; $i++) {
            if ($parts[$i] -match '^([^:]+):(.*)$') {
                $info[$Matches[1]] = $Matches[2]
            }
        }
        $devices += [pscustomobject]@{
            Serial = $serial
            State = $state
            Info = $info
        }
    }
    return $devices
}

function Get-AndroidGeoDevicesListing {
    param([parameter(Mandatory = $true)][string]$AdbPath)
    return (Invoke-AndroidGeoAdb -AdbPath $AdbPath -Arguments @('devices', '-l'))
}

function Get-AndroidGeoDevices {
    param([parameter(Mandatory = $true)][string]$AdbPath)
    $raw = Get-AndroidGeoDevicesListing -AdbPath $AdbPath
    return @(ConvertFrom-AndroidGeoDevicesOutput -Text $raw)
}

function Get-AndroidGeoAvdName {
    param([parameter(Mandatory = $true)][string]$AdbPath, [parameter(Mandatory = $true)][string]$Serial)
    $text = Invoke-AndroidGeoAdb -AdbPath $AdbPath -Arguments @('-s', $Serial, 'emu', 'avd', 'name')
    $lines = @()
    foreach ($line in ($text -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed -eq '' -or $trimmed -eq 'OK') { continue }
        $lines += $trimmed
    }
    if ($lines.Length -eq 0) {
        throw "could not read AVD name for $Serial (is it an Android emulator?)"
    }
    if ($lines[0].StartsWith('KO')) {
        throw "emulator console rejected 'avd name' for ${Serial}: $($lines[0])"
    }
    return $lines[0]
}

function Assert-AndroidGeoDeviceReady {
    param(
        [parameter(Mandatory = $true)][string]$AdbPath,
        [parameter(Mandatory = $true)][string]$Serial,
        [object[]]$Devices = $null
    )
    if ([string]::IsNullOrWhiteSpace($Serial)) {
        throw 'No emulator serial specified. Pass -Serial or -Role rider|driver, or set ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER.'
    }
    $list = $Devices
    if ($null -eq $list) { $list = @(Get-AndroidGeoDevices -AdbPath $AdbPath) }
    $match = $list | Where-Object { $_.Serial -eq $Serial } | Select-Object -First 1
    if (-not $match) {
        throw "Device '$Serial' is not present in 'adb devices -l'. Run -Discover to list emulators/AVDs."
    }
    if ($match.State -ne 'device') {
        throw "Device '$Serial' is not ready (state '$($match.State)'; expected 'device')."
    }
    if ($Serial -like 'emulator-*') {
        $avd = Get-AndroidGeoAvdName -AdbPath $AdbPath -Serial $Serial
        if ([string]::IsNullOrWhiteSpace($avd)) {
            throw "Device '$Serial' did not return an AVD name from 'adb -s $Serial emu avd name'."
        }
    }
    return $match
}

# ---------------------------------------------------------------------------
# Role -> serial resolution (D2)
# ---------------------------------------------------------------------------

function Resolve-AndroidGeoRoleMap {
    param(
        [string]$RiderSerial = '',
        [string]$DriverSerial = '',
        [string]$AdbPath = '',
        [object[]]$Devices = $null,
        [switch]$NoAdb,
        [switch]$RequireDistinct
    )
    $rider = $RiderSerial
    $riderSource = 'parameter'
    if ([string]::IsNullOrWhiteSpace($rider)) {
        $rider = [Environment]::GetEnvironmentVariable('ANDROID_SERIAL_RIDER')
        $riderSource = 'env'
    }
    if ([string]::IsNullOrWhiteSpace($rider)) {
        $rider = ''
        $riderSource = ''
    } else {
        $rider = $rider.Trim()
    }

    $driver = $DriverSerial
    $driverSource = 'parameter'
    if ([string]::IsNullOrWhiteSpace($driver)) {
        $driver = [Environment]::GetEnvironmentVariable('ANDROID_SERIAL_DRIVER')
        $driverSource = 'env'
    }
    if ([string]::IsNullOrWhiteSpace($driver)) {
        $driver = ''
        $driverSource = ''
    } else {
        $driver = $driver.Trim()
    }

    $serialPool = @()
    $haveDevices = $false
    if ($PSBoundParameters.ContainsKey('Devices') -and $null -ne $Devices) {
        $haveDevices = $true
    } elseif (-not $NoAdb) {
        if ([string]::IsNullOrWhiteSpace($AdbPath)) {
            $AdbPath = Resolve-AndroidGeoAdbPath
        }
        $Devices = @(Get-AndroidGeoDevices -AdbPath $AdbPath)
        $haveDevices = $true
    }
    if ($haveDevices) {
        $serialPool = @($Devices |
            Where-Object { $_.State -eq 'device' -and $_.Serial -like 'emulator-*' } |
            ForEach-Object { $_.Serial } |
            Select-Object -Unique)
        if ($serialPool.Count -eq 0) {
            $serialPool = @($Devices |
                Where-Object { $_.State -eq 'device' } |
                ForEach-Object { $_.Serial } |
                Select-Object -Unique)
        }
    }

    if ([string]::IsNullOrWhiteSpace($rider)) {
        if (($serialPool -contains 'emulator-5554') -and ($driver -ne 'emulator-5554')) {
            $rider = 'emulator-5554'
            $riderSource = 'adb'
        } else {
            $candidate = @($serialPool | Where-Object { $_ -ne $driver } | Select-Object -First 1)
            if ($candidate.Count -gt 0 -and $candidate[0]) {
                $rider = $candidate[0]
                $riderSource = 'adb'
            } else {
                $rider = 'emulator-5554'
                $riderSource = 'default'
            }
        }
    }
    if ([string]::IsNullOrWhiteSpace($driver)) {
        if (($serialPool -contains 'emulator-5556') -and ($rider -ne 'emulator-5556')) {
            $driver = 'emulator-5556'
            $driverSource = 'adb'
        } else {
            $candidate = @($serialPool | Where-Object { $_ -ne $rider } | Select-Object -First 1)
            if ($candidate.Count -gt 0 -and $candidate[0]) {
                $driver = $candidate[0]
                $driverSource = 'adb'
            } else {
                $driver = 'emulator-5556'
                $driverSource = 'default'
            }
        }
    }

    if ($RequireDistinct -and $rider -eq $driver) {
        throw "rider and driver resolve to the same emulator serial '$rider'. Boot two emulators or set ANDROID_SERIAL_RIDER / ANDROID_SERIAL_DRIVER to distinct serials (run scripts/android-devices.ps1 -Discover)."
    }

    return [pscustomobject]@{
        RiderSerial = $rider
        DriverSerial = $driver
        RiderSource = $riderSource
        DriverSource = $driverSource
    }
}

function Resolve-AndroidGeoRoleSerial {
    param(
        [parameter(Mandatory = $true)]
        [ValidateSet('rider', 'driver')]
        [string]$Role,
        [string]$Serial = '',
        [string]$AdbPath = '',
        [object[]]$Devices = $null,
        [switch]$NoAdb
    )
    if (-not [string]::IsNullOrWhiteSpace($Serial)) { return $Serial.Trim() }
    if ($Role -eq 'rider') {
        $map = Resolve-AndroidGeoRoleMap -RiderSerial $Serial -AdbPath $AdbPath -Devices $Devices -NoAdb:$NoAdb
        return $map.RiderSerial
    }
    $map = Resolve-AndroidGeoRoleMap -DriverSerial $Serial -AdbPath $AdbPath -Devices $Devices -NoAdb:$NoAdb
    return $map.DriverSerial
}

function Get-AndroidGeoDiscovery {
    param(
        [parameter(Mandatory = $true)][string]$AdbPath,
        [string]$RiderSerial = '',
        [string]$DriverSerial = '',
        [switch]$RequireDistinct
    )
    $raw = Get-AndroidGeoDevicesListing -AdbPath $AdbPath
    $devices = @(ConvertFrom-AndroidGeoDevicesOutput -Text $raw)
    $entries = @()
    foreach ($device in $devices) {
        $avd = ''
        $avdError = ''
        if ($device.Serial -like 'emulator-*' -and $device.State -eq 'device') {
            try {
                $avd = Get-AndroidGeoAvdName -AdbPath $AdbPath -Serial $device.Serial
            } catch {
                $avdError = $_.Exception.Message
            }
        }
        $entries += [pscustomobject]@{
            Serial = $device.Serial
            State = $device.State
            Info = $device.Info
            Avd = $avd
            AvdError = $avdError
        }
    }
    $map = Resolve-AndroidGeoRoleMap -RiderSerial $RiderSerial -DriverSerial $DriverSerial -Devices $devices -RequireDistinct:$RequireDistinct
    return [pscustomobject]@{
        Raw = $raw
        Devices = $entries
        Map = $map
    }
}

# ---------------------------------------------------------------------------
# Minimal HTTP helper for the host-side track loop (PowerShell 5.1/7 safe)
# ---------------------------------------------------------------------------

function Invoke-AndroidGeoHttp {
    param(
        [parameter(Mandatory = $true)][string]$Method,
        [parameter(Mandatory = $true)][string]$Uri,
        $Body = $null,
        [string]$Token = '',
        [int]$TimeoutSec = 10
    )
    $headers = @{ Accept = 'application/json' }
    if (-not [string]::IsNullOrWhiteSpace($Token)) {
        $headers['Authorization'] = "Bearer $Token"
    }
    $params = @{
        Method = $Method
        Uri = $Uri
        Headers = $headers
        TimeoutSec = $TimeoutSec
        ErrorAction = 'Stop'
    }
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        $params['UseBasicParsing'] = $true
    }
    if ($null -ne $Body) {
        $params['ContentType'] = 'application/json'
        $params['Body'] = ($Body | ConvertTo-Json -Depth 10 -Compress)
    }
    try {
        $response = Invoke-WebRequest @params
        $data = $null
        $content = $response.Content
        if ($null -ne $content -and "$content" -ne '') {
            try { $data = $content | ConvertFrom-Json } catch { $data = $content }
        }
        return [pscustomobject]@{
            Ok = $true
            StatusCode = [int]$response.StatusCode
            Data = $data
            Error = ''
        }
    } catch {
        $status = 0
        $message = $_.Exception.Message
        $raw = ''
        try {
            if ($_.Exception.Response) {
                $status = [int]$_.Exception.Response.StatusCode
            }
        } catch {
            $status = 0
        }
        try {
            if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
                $raw = $_.ErrorDetails.Message
            }
        } catch {
            $raw = ''
        }
        if ([string]::IsNullOrWhiteSpace($raw) -and $_.Exception.Response) {
            try {
                $stream = $_.Exception.Response.GetResponseStream()
                if ($stream) {
                    $reader = New-Object System.IO.StreamReader($stream)
                    $raw = $reader.ReadToEnd()
                    $reader.Dispose()
                }
            } catch {
                $raw = ''
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
            try {
                $parsed = $raw | ConvertFrom-Json
                if ($parsed.error -and $parsed.error.message) {
                    $message = "$($parsed.error.code): $($parsed.error.message)"
                } elseif ($parsed.message) {
                    $message = [string]$parsed.message
                } else {
                    $message = $raw
                }
            } catch {
                $message = $raw
            }
        }
        return [pscustomobject]@{
            Ok = $false
            StatusCode = $status
            Data = $null
            Error = $message
        }
    }
}

function Write-AndroidGeoStateFile {
    param(
        [string]$Path,
        [string]$Role = '',
        [string]$Serial = '',
        [string]$Status = '',
        [string]$RideId = '',
        $Fix = $null,
        [string]$ErrorMessage = ''
    )
    if ([string]::IsNullOrWhiteSpace($Path)) { return }
    try {
        $directory = Split-Path -Parent $Path
        if (-not [string]::IsNullOrWhiteSpace($directory) -and -not (Test-Path -LiteralPath $directory)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        $data = [ordered]@{
            role = $Role
            serial = $Serial
            status = $Status
            rideId = $RideId
            lastLat = $null
            lastLng = $null
            updatedAt = (Get-Date).ToUniversalTime().ToString('o')
            error = $ErrorMessage
        }
        if ($null -ne $Fix) {
            $data['lastLat'] = [double]$Fix.lat
            $data['lastLng'] = [double]$Fix.lng
        }
        ($data | ConvertTo-Json -Depth 5) | Set-Content -LiteralPath $Path -Encoding UTF8
    } catch {
        Write-Warning "could not write state file '$Path': $($_.Exception.Message)"
    }
}
