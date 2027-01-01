[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [int[]]$ApiPorts = @(8080, 8099),
    [int]$RiderPort = 8092,
    [int]$DriverPort = 8091
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

try {
    $wslAddresses = (& wsl.exe hostname -I 2>$null) -join ' '
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not get the WSL IP addresses. Is WSL installed and running?'
    }
} catch {
    throw "Could not query WSL for its IP addresses: $($_.Exception.Message)"
}

$candidateAddresses = $wslAddresses -split '\s+' | Where-Object {
    $_ -match '^\d{1,3}(\.\d{1,3}){3}$'
}

$apiBaseUrl = $null
foreach ($address in $candidateAddresses) {
    foreach ($port in $ApiPorts) {
        try {
            $health = Invoke-RestMethod -Uri "http://${address}:${port}/health/ready" -TimeoutSec 2
            if ($health.status -eq 'ok') {
                $apiBaseUrl = "http://${address}:${port}"
                break
            }
        } catch {
            # Try the next WSL address/port; only a ready API is accepted.
        }
    }
    if ($apiBaseUrl) { break }
}

if (-not $apiBaseUrl) {
    throw "No ready API found on WSL addresses [$($candidateAddresses -join ', ')] and ports [$($ApiPorts -join ', ')]. Start the API in WSL and retry."
}

function Start-ExpoWindow([string]$Title, [string]$Workspace, [int]$Port) {
    # Skip Expo CLI remote dependency version validation: on Node 26 its cached
    # fetch reads the response body twice and aborts Metro startup.
    $command = "title $Title && cd /d `"$repoRoot`" && set `"EXPO_PUBLIC_API_BASE_URL=$apiBaseUrl`" && set `"EXPO_NO_DEPENDENCY_VALIDATION=1`" && npm run web --workspace $Workspace -- --port $Port"
    Start-Process -FilePath $env:ComSpec -ArgumentList @('/k', $command) -WorkingDirectory $repoRoot | Out-Null
}

Write-Host "Using WSL API: $apiBaseUrl"
Write-Host "Rider: http://localhost:$RiderPort"
Write-Host "Driver: http://localhost:$DriverPort"

if ($PSCmdlet.ShouldProcess("Rider on port $RiderPort", "Start Expo with API $apiBaseUrl")) {
    Start-ExpoWindow -Title 'Rider Expo' -Workspace '@poc/rider-app' -Port $RiderPort
}
if ($PSCmdlet.ShouldProcess("Driver on port $DriverPort", "Start Expo with API $apiBaseUrl")) {
    Start-ExpoWindow -Title 'Driver Expo' -Workspace '@poc/driver-app' -Port $DriverPort
}
