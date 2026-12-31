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
$env:CLUSTER_INSTALLER_CI_INSTALL_ONLY = '1'
$env:CLUSTER_NONINTERACTIVE = '1'
$base = Join-Path $env:SystemDrive 'cluster-boot'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$root = Join-Path $base 'Cluster\Server'
$seed = Join-Path $PSScriptRoot 'server-update-seed.sql'

function Install([string]$tag, [string]$installer) {
  Copy-Item $installer (Join-Path $base 'Cluster-Installer.exe') -Force
  & (Join-Path $base 'Cluster-Installer.exe') | Out-Host
  if ($LASTEXITCODE) { throw "Installing $tag failed: $LASTEXITCODE" }
}
function Start-Cluster([string]$tag, [scriptblock]$whileRunning) {
  $out = Join-Path $env:RUNNER_TEMP "$tag.out.log"; $err = Join-Path $env:RUNNER_TEMP "$tag.err.log"
  $started = Get-Date
  $process = Start-Process (Join-Path $root 'bin\ClusterServer.exe') -ArgumentList @('--root', "`"$root`"", '--command-line') -WorkingDirectory $root -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $ready = $false
  while (((Get-Date) - $started).TotalMinutes -lt 12 -and -not $process.HasExited) {
    try { if ((Invoke-WebRequest 'http://127.0.0.1:3000/health/ready' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { $ready = $true; break } } catch { }
    Start-Sleep 2
  }
  Write-Host "::group::$tag output"; Get-Content $out, $err -Tail 150 | Out-Host; Write-Host '::endgroup::'
  if (-not $ready) {
    Write-Host '::group::Server logs'
    Get-ChildItem (Join-Path $root 'data\system\logs') -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "--- $($_.FullName)"; Get-Content $_.FullName -Tail 120 | Out-Host }
    Write-Host '::endgroup::'
    throw "$tag did not start (exited: $($process.HasExited))"
  }
  Write-Host "$tag is up after $([int]((Get-Date) - $started).TotalSeconds) s"
  if ($whileRunning) { & $whileRunning }
  taskkill /PID $process.Id /T /F | Out-Null
  Start-Sleep 5
}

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
Start-Cluster $From {
  $line = Get-Content (Join-Path $root 'apps\server\.env') | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
  $url = ($line -replace '^DATABASE_URL=', '').Trim('"') -replace '\?.*$', ''
  & (Join-Path $root 'runtime\postgresql\bin\psql.exe') $url -v ON_ERROR_STOP=1 -q -f $seed
  if ($LASTEXITCODE) { throw 'The example data did not go in.' }
}
Install 'candidate' (Resolve-Path -LiteralPath $Candidate).Path
Start-Cluster 'candidate'
