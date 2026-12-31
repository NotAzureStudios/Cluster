# Updates a Server the way its Update button does: signed feed, download, the
# updater's service, stop, back up, install, start. First to a version that
# can't start, which has to undo itself, then to one that can.
# Runs after Test-Server-Update-Starts.ps1, on the Server and data it leaves.
param([Parameter(Mandatory=$true)][string]$Updates, [Parameter(Mandatory=$true)][string]$Feed)
. (Join-Path $PSScriptRoot 'Windows-Server-Test.ps1')
$status = Join-Path $root 'data\system\runtime\cluster-web-update-stage.json'

function Get-Version { (Invoke-Cluster GET '/health').version }
function Update-Cluster([string]$name) {
  Copy-Item (Join-Path $Updates "$name\manifest.json") (Join-Path $Updates 'cluster-server-main.json') -Force
  $release = (Get-Content (Join-Path $Updates 'cluster-server-main.json') -Raw | ConvertFrom-Json).release
  Connect-Cluster
  Invoke-Cluster POST '/api/admin/server-updates/stage' @{ securityPin = $pin; confirmation = 'DOWNLOAD SIGNED SERVER UPDATE' } | Out-Null
  for ($i = 0; ; $i++) {
    $now = Invoke-Cluster GET '/api/admin/server-updates/status'
    if ($now.release -eq $release -and $now.installSupported) { break }
    if ($i -gt 100 -or ($now.state -eq 'failed' -and $now.release -ne $release -and $i -gt 5)) { throw "$name was not ready to install: $($now | ConvertTo-Json -Compress)" }
    Start-Sleep 3
  }
  $script:logBefore = (Get-Item $serviceLog).Length
  $started = Get-Date
  Invoke-Cluster POST '/api/admin/server-updates/install' @{ securityPin = $pin; confirmation = 'INSTALL SIGNED SERVER UPDATE' } | Out-Null
  while (((Get-Date) - $started).TotalMinutes -lt 20) {
    Start-Sleep 3
    try { $now = Get-Content $status -Raw | ConvertFrom-Json } catch { continue }
    if ($now.state -in @('installed', 'recovered', 'blocked', 'failed')) {
      Write-Host "$name after $([int]((Get-Date) - $started).TotalSeconds) s: $($now.state). $($now.message)"
      return $now
    }
  }
  throw "$name never finished: $($now | ConvertTo-Json -Compress)"
}
function Assert-Closed {
  $stream = [IO.File]::Open($serviceLog, 'Open', 'Read', 'ReadWrite')
  try { [void]$stream.Seek($script:logBefore, 'Begin'); $text = (New-Object IO.StreamReader($stream)).ReadToEnd() } finally { $stream.Dispose() }
  if ($text -notmatch 'Cluster shutdown completed') { throw 'The updater cut Cluster off instead of closing it.' }
}

Install 'first' (Join-Path $Updates 'first\Cluster-Installer.exe')
& (Join-Path $root 'bin\ClusterServer.exe') --root $root --update-broker-install | Out-Host
if ((Get-Service ClusterStudioUpdateBroker).Status -ne 'Running') { throw 'The updater is not running.' }
# Only where to look is ours; what's found there still has to be signed.
New-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\ClusterStudioServer' -Name Environment -PropertyType MultiString -Value @("CLUSTER_SERVER_MAIN_MANIFEST_URL=$Feed/cluster-server-main.json") -Force | Out-Null
Start-Cluster 'The first version'
$first = Get-Version

$result = Update-Cluster 'broken'
if ($result.state -ne 'recovered') { throw 'A version that cannot start was not undone.' }
if ($result.message -notmatch 'broken_on_purpose') { throw 'The failed update does not say why it failed.' }
if (-not (Test-Ready)) { throw 'The previous version is not running.' }
if ((Get-Version) -ne $first) { throw "Running $(Get-Version) instead of $first" }
if ((Invoke-Sql @('-c', "SELECT to_regclass('\`"BrokenOnPurpose\`"') IS NULL")) -ne 't') { throw 'The database kept part of the failed update.' }
Assert-Kept
Assert-Closed

$result = Update-Cluster 'good'
if ($result.state -ne 'installed') { throw 'The good update was not installed.' }
if ((Get-Version) -ne $result.release) { throw "Running $(Get-Version) instead of $($result.release)" }
Assert-Kept
Assert-Closed

# The updater replaces itself afterwards and has to be there for the next one.
$want = (Get-FileHash (Join-Path $root 'bin\ClusterServer.exe')).Hash
for ($i = 0; ; $i++) {
  $have = (Get-FileHash (Join-Path $base 'Cluster\UpdateBroker\ClusterUpdateBroker.exe') -ErrorAction SilentlyContinue).Hash
  if ($have -eq $want -and (Get-Service ClusterStudioUpdateBroker).Status -eq 'Running') { break }
  if ($i -gt 60) { throw "The updater did not come back: $((Get-Service ClusterStudioUpdateBroker).Status), updated: $($have -eq $want)" }
  Start-Sleep 2
}
Write-Host 'The updater is running its new version'
Stop-Cluster 'The updated server'
