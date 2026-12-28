<#
.SYNOPSIS
  Provision and run the ride-hailing API on native Windows — no Docker.

.DESCRIPTION
  Uses the PostgreSQL already installed under C:\Program Files\PostgreSQL\<ver>,
  adds the one extension the app cannot boot without (PostGIS), creates the
  role/database the config defaults to, applies the embedded migrations by
  booting the server once, seeds the region fare card, and prints how to run.

  Redis is NOT touched: the Go API has no Redis dependency at all (no client,
  no import, no connection), so `docker compose up -d` is not a prerequisite
  and the orphaned `redis` service in docker-compose.yml can be ignored.

  pgRouting is NOT required either: the shipped default routing engine is the
  in-process Go engine, and pgRouting is gated per region by the default-off
  `FEATURE_PGROUTING_ENABLED`/`region_features` flag. The migrations and the
  default boot path never create or drop the pgRouting extension; it is only
  needed when you explicitly opt a region into pgRouting.

  Road-network data is NOT imported here — `scripts/import-road-network.sh`
  needs `osm2pgrouting`, which has no Windows build. With no vertices the route
  endpoint answers HTTP 200 + is_estimate (a straight-line polyline) instead of
  failing; everything else (auth, places, fares, dispatch, websockets) works.

.PARAMETER PostGISZip
  Path to an already-downloaded OSGeo Windows PostGIS bundle ZIP
  (e.g. postgis-bundle-pg16-3.5.2x64.zip). When PostGIS is missing and this is
  supplied, it is extracted into the PostgreSQL install directory. Needs admin.

.PARAMETER DbPort
  PostgreSQL port. Default 0 = auto-detect from the instance's own
  data\postgresql.conf (a foreign install may not be on 5432). Override with
  -DbPort <n> if the detection is wrong.

.PARAMETER StartService
  If the expected Windows service (postgresql-x64-<major>, or -PgService) exists
  but is stopped, start it. Requires an elevated shell.

.PARAMETER Check
  Preflight only: report whether psql, the server, and PostGIS are ready, then
  exit. Makes no changes.

.PARAMETER KeepRunning
  Leave the API running in the background when the script finishes. Default is
  to stop it after setup and print the command to start it yourself.

.EXAMPLE
  pwsh -File scripts/setup-windows.ps1 -Check
  pwsh -File scripts/setup-windows.ps1 -StartService -SeedTestData
  pwsh -File scripts/setup-windows.ps1 -DbPort 5433 -SeedTestData -KeepRunning
  pwsh -File scripts/setup-windows.ps1 -PostGISZip C:\Users\me\Downloads\postgis-bundle-pg16-3.5.2x64.zip
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$PgBin = "C:\Program Files\PostgreSQL\16\bin",
    [string]$PostgresUser = "postgres",
    [string]$DbHost = "localhost",
    # 0 = auto-detect from the instance's own data\postgresql.conf. A foreign
    # install often lands on a non-default port (e.g. 5433) when 5432 is taken.
    [int]$DbPort = 0,
    [string]$DbName = "ridehailing",
    [string]$DbUser = "ridehail",
    [string]$DbPassword = "ridehail_pass",
    [int]$ServerPort = 8080,
    [string]$Region = "cr-sj",
    [string]$Timezone = "America/Costa_Rica",
    [string]$Currency = "USD",
    [string]$PostGISZip = "",
    # Windows service name; "" derives it from the PgBin version (postgresql-x64-<major>).
    [string]$PgService = "",
    [int]$ReadyTimeoutSec = 300,
    [switch]$SeedTestData,
    [switch]$Check,
    [switch]$StartService,
    [switch]$KeepRunning
)

$ErrorActionPreference = "Stop"

function Info($m) { Write-Host "[setup] $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "[ ok  ] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "[warn ] $m" -ForegroundColor Yellow }
function Fail($m) { Write-Host "[fail ] $m" -ForegroundColor Red; exit 1 }

$repoRoot = Split-Path -Parent $PSScriptRoot
$psql = Join-Path $PgBin "psql.exe"
$pgIsReady = Join-Path $PgBin "pg_isready.exe"
$pgRoot = Split-Path -Parent $PgBin
$postgisControl = Join-Path $pgRoot "share\extension\postgis.control"
$confFile = Join-Path $pgRoot "data\postgresql.conf"

# The Windows service is named after the install's version directory, e.g.
# postgresql-x64-16 for C:\Program Files\PostgreSQL\16.
if (-not $PgService) {
    $major = Split-Path -Leaf $pgRoot
    if ($major -match '^\d+$') { $PgService = "postgresql-x64-$major" }
}

# Read the port the instance is actually configured for instead of assuming
# 5432: a foreign/server install auto-picks another port when 5432 is taken (on
# this machine a stale WSL `netsh portproxy` owned 5432, so PG16 moved to 5433).
if ($DbPort -le 0) {
    $DbPort = 5432
    if (Test-Path $confFile) {
        $m = Select-String -Path $confFile -Pattern '^\s*port\s*=\s*(\d+)' -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($m) { $DbPort = [int]$m.Matches[0].Groups[1].Value }
        Info "port $DbPort (detected from $confFile)"
    }
}

# ---------------------------------------------------------------------------
# Preflight
# ---------------------------------------------------------------------------
if (-not (Test-Path $psql)) {
    Fail "psql not found at $psql — pass -PgBin <path to PostgreSQL 16 bin>."
}
Ok "psql: $psql"

$havePostGIS = Test-Path $postgisControl
if (-not $havePostGIS -and $PostGISZip -ne "") {
    if (-not (Test-Path $PostGISZip)) { Fail "PostGIS bundle ZIP not found: $PostGISZip" }
    Info "Extracting $PostGISZip into $pgRoot ..."
    # The OSGeo bundle may or may not wrap its payload in a top-level folder, so
    # unpack to a temp dir, locate share\extension, and copy its parent tree in.
    $tmp = Join-Path $env:TEMP ("pgbundle-" + [guid]::NewGuid().ToString("N"))
    try {
        New-Item -ItemType Directory -Path $tmp | Out-Null
        Expand-Archive -Path $PostGISZip -DestinationPath $tmp -Force
        $found = Get-ChildItem -Path $tmp -Recurse -Filter "postgis.control" | Select-Object -First 1
        if (-not $found) { Fail "No share\extension\postgis.control inside $PostGISZip — wrong bundle?" }
        $shareDir = Split-Path -Parent (Split-Path -Parent $found.FullName)  # <root>\share\extension\x.control
        $srcRoot = Split-Path -Parent $shareDir
        Copy-Item -Path (Join-Path $srcRoot "*") -Destination $pgRoot -Recurse -Force
    } catch {
        Fail "Install failed ($_). Run this script as Administrator, or use StackBuilder."
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    $havePostGIS = Test-Path $postgisControl
}

if (-not $havePostGIS) {
    Write-Host ""
    Warn "PostGIS is not installed for this PostgreSQL server."
    Write-Host "  The API cannot boot without it (migration 006 runs CREATE EXTENSION postgis)."
    Write-Host "  Install it ONE of these two ways, then re-run this script:"
    Write-Host ""
    Write-Host "  (a) GUI - StackBuilder:"
    Write-Host "        & '$PgBin\stackbuilder.exe'"
    Write-Host "        -> PostgreSQL 16 on port $DbPort -> Spatial Extensions"
    Write-Host "        -> 'PostGIS 3.5 Bundle for PostgreSQL 16' -> install into $pgRoot"
    Write-Host ""
    Write-Host "  (b) Scripted - download the bundle and pass it back in:"
    Write-Host "        https://download.osgeo.org/postgis/windows/pg16/  (postgis-bundle-pg16-3.5.*x64.zip)"
    Write-Host "        pwsh -File scripts/setup-windows.ps1 -PostGISZip <path to that zip>"
    Write-Host ""
    exit 1
}
Ok "PostGIS extension files present"

if (-not (Test-Path $pgIsReady)) { Fail "pg_isready not found at $pgIsReady" }

function Test-ServerUp {
    & $pgIsReady -h $DbHost -p $DbPort -q | Out-Null
    return ($LASTEXITCODE -eq 0)
}

if (-not (Test-ServerUp)) {
    # A stopped service is the common case; offer to start it when asked.
    $svc = $null
    if ($PgService) { $svc = Get-Service -Name $PgService -ErrorAction SilentlyContinue }
    if ($svc -and $svc.Status -ne "Running") {
        if ($StartService) {
            Info "Starting service '$PgService' (requires an elevated shell) ..."
            try {
                Start-Service -Name $PgService -ErrorAction Stop
            } catch {
                Fail "Could not start '$PgService' ($_). Re-run this script from an elevated PowerShell, or start it manually: Start-Service $PgService"
            }
            $deadline = (Get-Date).AddSeconds(30)
            while (-not (Test-ServerUp) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 1 }
        } else {
            Warn "service '$PgService' is $($svc.Status); pass -StartService (elevated) to start it automatically."
        }
    }

    if (-not (Test-ServerUp)) {
        $svcHint = if ($PgService) { "Start-Service $PgService   # elevated PowerShell" } else { "check services.msc" }
        Fail @"
No PostgreSQL server answering on ${DbHost}:${DbPort}.
  - Service running?      $svcHint
  - Right port?           this install's conf says port=$DbPort ($confFile)
                          re-run with -DbPort <n> if that is wrong
  - Port already taken?   netstat -ano | findstr :$DbPort
                          a stale 'netsh interface portproxy' entry is a common
                          Windows culprit (it holds the port but forwards to a
                          dead address, so connections hang instead of refusing)
"@
    }
}
Ok "PostgreSQL server reachable on ${DbHost}:${DbPort}"

if ($Check) {
    Ok "Preflight passed. Re-run without -Check to provision."
    exit 0
}

# ---------------------------------------------------------------------------
# Superuser credentials (needed only to CREATE EXTENSION postgis + role/db)
# ---------------------------------------------------------------------------
$superPassword = $env:PGPASSWORD
if (-not $superPassword) {
    $secure = Read-Host -Prompt "Password for PostgreSQL superuser '$PostgresUser'" -AsSecureString
    $superPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}

# Runs psql as the superuser, failing the script on any SQL error.
function Invoke-Super {
    param([string]$Database, [string]$Sql)
    $env:PGPASSWORD = $superPassword
    $out = & $psql -h $DbHost -p $DbPort -U $PostgresUser -d $Database -v ON_ERROR_STOP=1 -q -A -t -c $Sql 2>&1
    if ($LASTEXITCODE -ne 0) { Fail "psql failed: $out" }
    return $out
}

# ---------------------------------------------------------------------------
# Role + database (idempotent)
# ---------------------------------------------------------------------------
Info "Ensuring role '$DbUser' ..."
# $do$ as the dollar-quote tag keeps PowerShell from touching the SQL; a
# placeholder swap (instead of an interpolated string) keeps quotes/`$$` safe.
#
# SUPERUSER is deliberate and matches docker-compose.yml, which sets
# POSTGRES_USER=ridehail so the Postgres image creates that role as a superuser.
# The shipped default routing engine is the in-process native A* engine, so the
# migrations and default boot path never create or drop the pgRouting extension
# (and do not require a superuser for that reason). We still grant superuser on
# this local-dev convenience path to match docker-compose and to keep the
# optional per-region pgRouting path (which needs the extension installed by
# a privileged role) working without a separate setup step.
$roleSql = @'
DO $do$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'RIDEHAIL_USER') THEN
    CREATE ROLE RIDEHAIL_USER LOGIN SUPERUSER PASSWORD 'RIDEHAIL_PASS';
  ELSE
    ALTER ROLE RIDEHAIL_USER WITH LOGIN SUPERUSER PASSWORD 'RIDEHAIL_PASS';
  END IF;
END $do$;
'@
$roleSql = $roleSql.Replace('RIDEHAIL_USER', $DbUser).Replace('RIDEHAIL_PASS', $DbPassword)
Invoke-Super -Database "postgres" -Sql $roleSql | Out-Null
Ok "role '$DbUser' ready"

Info "Ensuring database '$DbName' ..."
$exists = Invoke-Super -Database "postgres" -Sql "SELECT 1 FROM pg_database WHERE datname = '$DbName'"
if ($exists -ne "1") {
    Invoke-Super -Database "postgres" -Sql "CREATE DATABASE $DbName OWNER $DbUser" | Out-Null
    Ok "database '$DbName' created"
} else {
    Ok "database '$DbName' already exists"
}

# postgis is NOT a trusted extension, so it must be created by a superuser;
# doing it here keeps the app role a plain owner. The other three extensions the
# migrations need (uuid-ossp, pgcrypto, pg_trgm) are trusted and are left to
# migration 001/010 running as '$DbUser'.
Info "Ensuring extension postgis on '$DbName' ..."
Invoke-Super -Database $DbName -Sql "CREATE EXTENSION IF NOT EXISTS postgis" | Out-Null
$extVer = Invoke-Super -Database $DbName -Sql "SELECT extversion FROM pg_extension WHERE extname = 'postgis'"
Ok "postgis $extVer installed on '$DbName'"

# ---------------------------------------------------------------------------
# Apply migrations by booting the server once (there is no migrate CLI)
# ---------------------------------------------------------------------------
$env:DB_HOST = $DbHost
$env:DB_PORT = "$DbPort"
$env:DB_USER = $DbUser
$env:DB_PASSWORD = $DbPassword
$env:DB_NAME = $DbName
$env:SERVER_PORT = "$ServerPort"
$env:DEBUG_LOGGING = "true"

$outLog = Join-Path $env:TEMP "ride-hailing-api-setup.out.log"
$errLog = Join-Path $env:TEMP "ride-hailing-api-setup.err.log"
Remove-Item $outLog, $errLog -ErrorAction SilentlyContinue

Info "Booting the server to apply migrations (first run also seeds places; this can take a while) ..."
$proc = Start-Process -FilePath "go" -ArgumentList "run", "./cmd/server" `
    -WorkingDirectory $repoRoot -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog

$ready = $false
$deadline = (Get-Date).AddSeconds($ReadyTimeoutSec)
while ((Get-Date) -lt $deadline) {
    if ($proc.HasExited) { break }
    try {
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$ServerPort/health/ready"
        if ($r.StatusCode -eq 200) { $ready = $true; break }
    } catch { }
    Start-Sleep -Seconds 2
}

if (-not $ready) {
    Warn "Server did not become ready within $ReadyTimeoutSec s. Last log lines:"
    if (Test-Path $outLog) { Get-Content $outLog -Tail 30 }
    if (Test-Path $errLog) { Get-Content $errLog -Tail 30 }
    if (-not $proc.HasExited) { taskkill /PID $proc.Id /T /F | Out-Null }
    Fail "Setup incomplete — fix the error above and re-run."
}
Ok "migrations applied; /health/ready is up"

# ---------------------------------------------------------------------------
# Seed the region fare card (a region with no card fails closed with 5xx)
# ---------------------------------------------------------------------------
Info "Seeding the fare card for region '$Region' ..."
& go run ./cmd/faretool --region $Region --timezone $Timezone --currency $Currency
if ($LASTEXITCODE -ne 0) { Warn "faretool exited $LASTEXITCODE" } else { Ok "fare card for '$Region' ready" }

if ($SeedTestData) {
    Info "Seeding test data (scripts/seed.sql) ..."
    $env:PGPASSWORD = $DbPassword
    & $psql -h $DbHost -p $DbPort -U $DbUser -d $DbName -v ON_ERROR_STOP=1 -q -f (Join-Path $PSScriptRoot "seed.sql")
    if ($LASTEXITCODE -ne 0) { Warn "seed.sql failed (exit $LASTEXITCODE)" } else { Ok "test data seeded" }
}

# ---------------------------------------------------------------------------
# Done
# ---------------------------------------------------------------------------
if ($KeepRunning) {
    Ok "API left running in the background (PID $($proc.Id)) at http://localhost:$ServerPort"
} else {
    if (-not $proc.HasExited) { taskkill /PID $proc.Id /T /F | Out-Null }
    Ok "Setup complete; server stopped."
}

Write-Host ""
Write-Host "Start the API (these env vars are what the Go config reads; there is no .env loader):" -ForegroundColor Cyan
Write-Host "  `$env:DB_HOST='$DbHost'; `$env:DB_PORT='$DbPort'; `$env:DB_USER='$DbUser';"
Write-Host "  `$env:DB_PASSWORD='$DbPassword'; `$env:DB_NAME='$DbName'; `$env:DEBUG_LOGGING='true'"
Write-Host "  go run ./cmd/server"
Write-Host ""
Warn "DB_HOST must be a reachable host (localhost) — the config default '0.0.0.0' is a listen address, not a client target."
Warn "Routing answers straight-line is_estimate until a road network is imported (see README: 'Windows, no Docker')."
