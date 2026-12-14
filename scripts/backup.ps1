# Backs up the Ginhawa database (stations, readings, alerts, settings) to backups\ginhawa-YYYYMMDD-HHMM.dump.
# Run it from the ginhawa folder while the app is running:
#   powershell -ExecutionPolicy Bypass -File scripts\backup.ps1
# The backups folder is never uploaded to GitHub (.gitignore): it holds the stations' locations and data.
# Keep a copy somewhere other than this computer (e.g. a USB drive) so a broken disk doesn't take both.

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
New-Item -ItemType Directory -Force -Path backups | Out-Null
$name = "ginhawa-$(Get-Date -Format yyyyMMdd-HHmm).dump"

docker compose exec -T db pg_dump -U ginhawa -d ginhawa -Fc -f /tmp/backup.dump
if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed. Is the app running? (docker compose ps)' }
docker compose cp db:/tmp/backup.dump "backups/$name"
if ($LASTEXITCODE -ne 0) { throw 'Copying the backup out of the database container failed.' }
docker compose exec -T db rm -f /tmp/backup.dump

$kb = [math]::Round((Get-Item "backups/$name").Length / 1KB)
Write-Host "Backup saved: backups\$name ($kb KB)"
