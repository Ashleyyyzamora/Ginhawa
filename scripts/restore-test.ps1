# Checks that a backup can really be restored: loads it into a separate test database
# (ginhawa_restore_test), compares the number of stations, readings and alerts with the live database,
# then deletes the test database. The live data is not touched.
#   powershell -ExecutionPolicy Bypass -File scripts\restore-test.ps1                    (newest backup)
#   powershell -ExecutionPolicy Bypass -File scripts\restore-test.ps1 -File backups\ginhawa-20261214-2000.dump

param([string]$File)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

if (-not $File) {
  $newest = Get-ChildItem -Path backups -Filter *.dump -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
  if (-not $newest) { throw 'No backup found in the backups folder. Run scripts\backup.ps1 first.' }
  $File = $newest.FullName
}
if (-not (Test-Path $File)) { throw "Backup not found: $File" }
$relative = Resolve-Path -Relative $File   # a relative path, so "C:" isn't read as a container name
Write-Host "Restoring $relative into the test database ginhawa_restore_test ..."

docker compose cp $relative db:/tmp/restore.dump
if ($LASTEXITCODE -ne 0) { throw 'Copying the backup into the database container failed.' }
docker compose exec -T db dropdb -U ginhawa --if-exists ginhawa_restore_test
docker compose exec -T db createdb -U ginhawa ginhawa_restore_test
docker compose exec -T db pg_restore -U ginhawa -d ginhawa_restore_test --no-owner /tmp/restore.dump
if ($LASTEXITCODE -ne 0) { throw 'pg_restore reported errors: the backup could not be fully restored.' }

$sql = "SELECT 'stations', count(*) FROM devices UNION ALL SELECT 'readings', count(*) FROM readings UNION ALL SELECT 'alerts', count(*) FROM alerts"
Write-Host ''
Write-Host 'Restored from the backup:'
docker compose exec -T db psql -U ginhawa -d ginhawa_restore_test -A -t -F ': ' -c $sql
Write-Host ''
Write-Host 'Live database now (it keeps receiving readings, so it can be a little higher):'
docker compose exec -T db psql -U ginhawa -d ginhawa -A -t -F ': ' -c $sql

docker compose exec -T db dropdb -U ginhawa ginhawa_restore_test
docker compose exec -T db rm -f /tmp/restore.dump
Write-Host ''
Write-Host 'Restore test finished. The test database was deleted; the live data was not changed.'
