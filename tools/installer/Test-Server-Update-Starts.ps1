# Installs a published Server release, starts it with some data, installs the
# candidate over it and starts that. For a CI machine only.
# -InstallPublished does the first half and leaves its Git, FFmpeg and other
# bundled programs in bin\runtime, so a branch can build a candidate with them.
[CmdletBinding()]
param(
  # The newest release known to start; raise it with each new line.
  [string]$From = 'v3.1.10',
  [string]$Candidate,
  [switch]$InstallPublished
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'CI only.' }
. (Join-Path $PSScriptRoot 'Windows-Server-Test.ps1')
$seed = Join-Path $PSScriptRoot 'server-update-seed.sql'

if (-not (Test-Path $root)) {
  New-Item -ItemType Directory -Path $base -Force | Out-Null
  $published = Join-Path $env:RUNNER_TEMP 'published'
  gh release download $From --repo $env:GITHUB_REPOSITORY --pattern 'Cluster-Installer.exe' --dir $published
  if ($LASTEXITCODE) { throw "No installer for $From" }
  Install $From (Join-Path $published 'Cluster-Installer.exe')
  if ($InstallPublished) {
    New-Item -ItemType Directory -Path (Join-Path $repo 'bin') -Force | Out-Null
    Copy-Item (Join-Path $root 'bin\runtime') (Join-Path $repo 'bin') -Recurse -Force
    return
  }
}
# The first start, in a window, fetches PostgreSQL. After that it's a Windows
# service, like on a real server.
$first = Start-Process (Join-Path $root 'bin\ClusterServer.exe') -ArgumentList @('--root', "`"$root`"", '--command-line') -WorkingDirectory $root -PassThru -WindowStyle Hidden
for ($i = 0; -not (Test-Ready); $i++) { if ($i -gt 300 -or $first.HasExited) { throw "$From did not start in a window" }; Start-Sleep 1 }
taskkill /PID $first.Id /T /F | Out-Null
Start-Sleep 5
& (Join-Path $root 'bin\ClusterServer.exe') --root $root --service-install | Out-Host
if (-not (Get-Service ClusterStudioServer -ErrorAction SilentlyContinue)) { throw 'The Windows service was not installed.' }

Start-Cluster $From
$setup = Invoke-Cluster POST '/api/setup/complete' @{ serverDisplayName = 'Boot test'; ownerUsername = 'bootowner'; ownerPassword = $password; ownerPin = $pin; mode = 'quick' } 4000
if (-not $setup.ok) { throw 'Setup did not finish.' }
Invoke-Sql @('-f', $seed)
Stop-Cluster $From

Install 'candidate' (Resolve-Path -LiteralPath $Candidate).Path
Start-Cluster 'The updated server'
$latest = (Get-ChildItem (Join-Path $repo 'apps\server\prisma\migrations') -Directory | Sort-Object Name | Select-Object -Last 1).Name
$applied = Invoke-Sql @('-c', 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1')
if ($applied -ne $latest) { throw "The database is at $applied, not $latest" }
Assert-Kept

# A backup, then losing the tickets, then getting them back.
Connect-Cluster
$backup = Invoke-Cluster POST '/api/admin/backups/now'
if (-not $backup.ok) { throw "The backup failed: $($backup | ConvertTo-Json -Compress -Depth 6)" }
$file = (Get-ChildItem (Join-Path $root 'data\Backups') -Filter 'cluster-backup-*.json' | Where-Object Name -notlike '*.config.json' | Sort-Object LastWriteTime | Select-Object -Last 1).Name
Write-Host "Backed up as $file"
Invoke-Sql @('-c', "DELETE FROM \`"PortalRequest\`" WHERE id LIKE 'bt_%'")
Stop-Cluster 'The updated server'
$request = Join-Path $root "data\system\runtime\restore-request.json"
[IO.File]::WriteAllText($request, (ConvertTo-Json -Compress @{ backup = $file; requestedAt = [DateTime]::UtcNow.ToString('o') }))
Start-Cluster 'The restored server'
Assert-Kept

# An update places its hold first and stops Cluster second. With someone still
# connected, it has to close by itself.
$cookies = $script:web.Cookies.GetCookieHeader('http://localhost:3000/')
$person = Start-Process curl.exe -ArgumentList @('-sN', '-o', 'NUL', '-H', "`"Cookie: $cookies`"", 'http://localhost:3000/api/notifications/stream') -PassThru -WindowStyle Hidden
Start-Sleep 3
if ($person.HasExited) { throw 'Nobody could stay connected.' }
$hold = Join-Path $root 'data\system\runtime\cluster-update-hold.json'
[IO.File]::WriteAllText($hold, '{}')
Stop-Cluster 'The held server'
Remove-Item $hold
$ending = Get-Content $serviceLog -Tail 40
if (-not ($ending -match 'Cluster shutdown completed')) { $ending | Out-Host; throw 'Cluster was cut off instead of closing by itself.' }
Write-Host 'Closed by itself while an update held it'
