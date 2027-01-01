<#
.SYNOPSIS
  Boot the Android emulator and launch the Rider app against a WSL-hosted API.

.DESCRIPTION
  Windows-host helper for the native Android gate when the Go API is running in WSL.
  It:
    1. resolves the WSL API origin from `wsl.exe hostname -I` and checks
       `/health/ready` on the selected port (or uses an explicit `-ApiBase`);
    2. starts the Android emulator AVD on the requested console port if it is not
       already attached (`emulator -avd <Avd> -port <port>`), then waits for
       `sys.boot_completed=1`;
    3. optionally configures `adb reverse tcp:<port> tcp:<port>` and switches the
       app origin to `http://127.0.0.1:<port>` for environments where the emulator
       cannot route to the WSL IP directly;
    4. launches Rider with `EXPO_PUBLIC_API_BASE_URL` set, either via
       `npx expo run:android` (default; builds/installs the debug app) or by
       starting an already-installed package (`-LaunchMode installed`).

  Run this from native Windows (not WSL): Android gates require the Windows host.
  The AVD default is Pixel_6_API_33; the default emulator port 5554 maps to
  adb serial emulator-5554. The emulator console/API never receive credentials.

.PARAMETER Avd
  Android Virtual Device name (default Pixel_6_API_33).

.PARAMETER EmulatorPort
  Console port for the emulator (default 5554 -> emulator-5554).

.PARAMETER ApiPort
  WSL API port to probe/use (default 8080).

.PARAMETER ApiBase
  Explicit API origin (e.g. http://172.20.251.216:8080). Skips WSL IP discovery.

.PARAMETER Adb
  adb executable or SDK platform-tools directory override. Otherwise ADB env,
  PATH, then %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe.

.PARAMETER Emulator
  emulator executable override. Otherwise ANDROID_EMULATOR env, PATH, then
  %LOCALAPPDATA%\Android\Sdk\emulator\emulator.exe.

.PARAMETER UseAdbReverse
  Run `adb -s <serial> reverse tcp:<ApiPort> tcp:<ApiPort>` and set
  EXPO_PUBLIC_API_BASE_URL to http://127.0.0.1:<ApiPort> instead of the WSL IP.

.PARAMETER LaunchMode
  expo (default): `npx expo run:android` in apps/rider with ANDROID_SERIAL set.
  installed: launch com.ridehailing.poc.rider already installed on the emulator.

.PARAMETER NoEmulator
  Do not start the emulator; require the target serial to already be attached.

.PARAMETER NoWait
  Skip waiting for sys.boot_completed=1.

.PARAMETER BootTimeoutSec
  Boot wait timeout in seconds (default 180).

.PARAMETER DryRun
  Print planned actions without starting processes or changing env.

.EXAMPLE
  pwsh -File scripts/android-rider-wsl.ps1

.EXAMPLE
  pwsh -File scripts/android-rider-wsl.ps1 -ApiPort 8099 -UseAdbReverse

.EXAMPLE
  pwsh -File scripts/android-rider-wsl.ps1 -Avd Pixel_6_API_33 -LaunchMode installed
#>
#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$Avd = 'Pixel_6_API_33',
    [int]$EmulatorPort = 5554,
    [int]$ApiPort = 8080,
    [string]$ApiBase = '',
    [string]$Adb = '',
    [string]$Emulator = '',
    [switch]$UseAdbReverse,
    [ValidateSet('expo', 'installed')]
    [string]$LaunchMode = 'expo',
    [switch]$NoEmulator,
    [switch]$NoWait,
    [int]$BootTimeoutSec = 180,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$riderPackage = 'com.ridehailing.poc.rider'
$serial = "emulator-$EmulatorPort"

function Resolve-Executable {
    param(
        [string]$Explicit,
        [string]$DirectoryName,
        [string]$ExecutableName,
        [string]$SdkSubdir,
        [string]$EnvVar
    )
    $candidates = @()
    if ($Explicit) {
        if (Test-Path -LiteralPath $Explicit -PathType Container) {
            $candidates += (Join-Path $Explicit $ExecutableName)
        } else {
            $candidates += $Explicit
        }
    }
    if ($EnvVar) {
        $envValue = [Environment]::GetEnvironmentVariable($EnvVar)
        if ($envValue) {
            if (Test-Path -LiteralPath $envValue -PathType Container) {
                $candidates += (Join-Path $envValue $ExecutableName)
            } else {
                $candidates += $envValue
            }
        }
    }
    $onPath = Get-Command $ExecutableName -ErrorAction SilentlyContinue
    if ($onPath) { $candidates += $onPath.Source }
    if ($env:ANDROID_HOME) {
        $candidates += (Join-Path $env:ANDROID_HOME (Join-Path $SdkSubdir $ExecutableName))
    }
    if ($env:ANDROID_SDK_ROOT) {
        $candidates += (Join-Path $env:ANDROID_SDK_ROOT (Join-Path $SdkSubdir $ExecutableName))
    }
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA "Android\Sdk\$SdkSubdir\$ExecutableName")
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    throw "Could not find $ExecutableName. Pass -$($DirectoryName) or install the Android SDK command-line tools."
}

function Resolve-WslApiBase {
    if ($ApiBase) {
        return $ApiBase.TrimEnd('/')
    }
    try {
        $raw = (& wsl.exe hostname -I 2>$null) -join ' '
        if ($LASTEXITCODE -ne 0) {
            throw 'wsl.exe hostname -I failed. Is WSL running?'
        }
    } catch {
        throw "Could not query WSL for its IP addresses: $($_.Exception.Message). Pass -ApiBase explicitly."
    }
    $addresses = $raw -split '\s+' | Where-Object { $_ -match '^\d{1,3}(\.\d{1,3}){3}$' }
    foreach ($address in $addresses) {
        try {
            $health = Invoke-RestMethod -Uri "http://${address}:${ApiPort}/health/ready" -TimeoutSec 2
            if ($health.status -eq 'ok') {
                return "http://${address}:${ApiPort}"
            }
        } catch {
            # Try the next WSL adapter address.
        }
    }
    if ($DryRun) {
        Write-Host "[DryRun] no ready WSL API found in dry-run; would fail without a running API on port $ApiPort"
        return "http://<wsl-ip>:$ApiPort"
    }
    throw "No ready API found on WSL addresses [$($addresses -join ', ')] port $ApiPort. Start the API in WSL (`make run`) and retry, or pass -ApiBase."
}

function Test-EmulatorReady {
    param([string]$AdbPath, [string]$Serial)
    $devices = & $AdbPath devices 2>$null
    foreach ($line in $devices) {
        if ($line -match "^$([regex]::Escape($Serial))\s+device\s*$") {
            return $true
        }
    }
    return $false
}

$adbPath = Resolve-Executable -Explicit $Adb -DirectoryName 'Adb' -ExecutableName 'adb.exe' -SdkSubdir 'platform-tools' -EnvVar 'ADB'
$emulatorPath = Resolve-Executable -Explicit $Emulator -DirectoryName 'Emulator' -ExecutableName 'emulator.exe' -SdkSubdir 'emulator' -EnvVar 'ANDROID_EMULATOR'

$wslApiBase = Resolve-WslApiBase
if ($UseAdbReverse) {
    $apiBase = "http://127.0.0.1:$ApiPort"
} else {
    $apiBase = $wslApiBase
}

Write-Host "Repo:      $repoRoot"
Write-Host "Android:   $serial (AVD: $Avd, port $EmulatorPort)"
Write-Host "API:       $apiBase (WSL: $wslApiBase)"
Write-Host "Launch:    $LaunchMode (EXPO_PUBLIC_API_BASE_URL=$apiBase)"

$emulatorRunning = Test-EmulatorReady -AdbPath $adbPath -Serial $serial
if (-not $emulatorRunning) {
    if ($NoEmulator) {
        throw "Emulator $serial is not attached and -NoEmulator was set."
    }
    $emulatorArgs = @('-avd', $Avd, '-port', "$EmulatorPort")
    if ($DryRun) {
        Write-Host "[DryRun] $emulatorPath $($emulatorArgs -join ' ')"
    } elseif ($PSCmdlet.ShouldProcess($Avd, "Start Android emulator on $serial")) {
        Write-Host "Starting emulator $Avd on port $EmulatorPort..."
        Start-Process -FilePath $emulatorPath -ArgumentList $emulatorArgs -WorkingDirectory $repoRoot | Out-Null
    }
} else {
    Write-Host "Using existing emulator $serial."
}

if (-not $DryRun) {
    Write-Host "Waiting for $serial to be attached..."
    & $adbPath -s $serial wait-for-device | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "adb could not attach to $serial."
    }
    if (-not $NoWait) {
        $deadline = (Get-Date).AddSeconds($BootTimeoutSec)
        $booted = $false
        while ((Get-Date) -lt $deadline) {
            $completed = (& $adbPath -s $serial shell getprop sys.boot_completed 2>$null) -join ''
            if ($completed.Trim() -eq '1') {
                $booted = $true
                break
            }
            Start-Sleep -Seconds 2
        }
        if (-not $booted) {
            throw "Emulator $serial did not finish booting within $BootTimeoutSec seconds."
        }
    }
    if ($UseAdbReverse) {
        Write-Host "Configuring adb reverse tcp:$ApiPort tcp:$ApiPort..."
        & $adbPath -s $serial reverse "tcp:$ApiPort" "tcp:$ApiPort" | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "adb reverse failed for port $ApiPort."
        }
    }
} else {
    if ($UseAdbReverse) {
        Write-Host "[DryRun] $adbPath -s $serial reverse tcp:$ApiPort tcp:$ApiPort"
    }
}

if ($LaunchMode -eq 'installed') {
    $forceStop = @('-s', $serial, 'shell', 'am', 'force-stop', $riderPackage)
    $launch = @('-s', $serial, 'shell', 'monkey', '-p', $riderPackage, '-c', 'android.intent.category.LAUNCHER', '1')
    if ($DryRun) {
        Write-Host "[DryRun] $adbPath $($forceStop -join ' ')"
        Write-Host "[DryRun] $adbPath $($launch -join ' ')"
    } else {
        & $adbPath @forceStop | Out-Null
        & $adbPath @launch | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Could not launch installed package $riderPackage."
        }
        Write-Host "Launched installed Rider app ($riderPackage) against $apiBase."
    }
    return
}

$riderDir = Join-Path $repoRoot 'apps\rider'
if ($DryRun) {
    Write-Host "[DryRun] cd `"$riderDir`"; `$env:EXPO_PUBLIC_API_BASE_URL='$apiBase'; `$env:ANDROID_SERIAL='$serial'; `$env:EXPO_NO_DEPENDENCY_VALIDATION='1'; npx.cmd expo run:android"
    return
}

Push-Location $riderDir
try {
    $env:EXPO_PUBLIC_API_BASE_URL = $apiBase
    $env:ANDROID_SERIAL = $serial
    # Avoid Expo CLI's remote dependency-validation fetch, which can fail on
    # Node 26 with "Body has already been read" before Metro starts.
    $env:EXPO_NO_DEPENDENCY_VALIDATION = '1'
    if ($PSCmdlet.ShouldProcess('Rider app', "expo run:android against $apiBase")) {
        $expo = Get-Command 'npx.cmd' -ErrorAction SilentlyContinue
        if (-not $expo) { $expo = Get-Command 'npx' -ErrorAction Stop }
        & $expo.Source 'expo' 'run:android'
        if ($LASTEXITCODE -ne 0) {
            throw "expo run:android exited with code $LASTEXITCODE."
        }
    }
} finally {
    Pop-Location
}
