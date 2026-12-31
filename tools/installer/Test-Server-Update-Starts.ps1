# Installs one published Server release, starts it with some data, installs
# another over it and starts that. For a CI machine only.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$From, [Parameter(Mandatory=$true)][string]$To)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'CI only.' }
$env:CLUSTER_INSTALLER_CI_INSTALL_ONLY = '1'
$env:CLUSTER_NONINTERACTIVE = '1'
$base = Join-Path $env:SystemDrive ('cluster-boot-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $base | Out-Null
$root = Join-Path $base 'Cluster\Server'
$seed = Join-Path $PSScriptRoot 'server-update-seed.sql'

function Install([string]$tag) {
  $folder = Join-Path $env:RUNNER_TEMP $tag
  if (-not (Test-Path $folder)) { gh release download $tag --repo $env:GITHUB_REPOSITORY --pattern 'Cluster-Installer.exe' --dir $folder; if ($LASTEXITCODE) { throw "No installer for $tag" } }
  Copy-Item (Join-Path $folder 'Cluster-Installer.exe') (Join-Path $base 'Cluster-Installer.exe') -Force
  & (Join-Path $base 'Cluster-Installer.exe') | Out-Host
  if ($LASTEXITCODE) { throw "Installing $tag failed: $LASTEXITCODE" }
}
function Start-Cluster([string]$tag, [scriptblock]$whileRunning) {
  $out = Join-Path $env:RUNNER_TEMP "$tag.out.log"; $err = Join-Path $env:RUNNER_TEMP "$tag.err.log"
  $started = Get-Date
  $process = Start-Process (Join-Path $root 'bin\ClusterServer.exe') -ArgumentList @('--root', "`"$root`"", '--command-line') -WorkingDirectory $root -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $ready = $false
  while (((Get-Date) - $started).TotalMinutes -lt 12 -and -not $process.HasExited) {
    try { if ((Invoke-WebRequest 'http://127.0.0.1:3000/health' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { $ready = $true; break } } catch { }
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

Install $From
Start-Cluster $From {
  if (Test-Path $seed) {
    $line = Get-Content (Join-Path $root 'apps\server\.env') | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
    $url = ($line -replace '^DATABASE_URL=', '').Trim('"') -replace '\?.*$', ''
    & (Join-Path $root 'runtime\postgresql\bin\psql.exe') $url -v ON_ERROR_STOP=1 -q -f $seed
    if ($LASTEXITCODE) { throw 'The example data did not go in.' }
  }
}
Install $To
Start-Cluster $To
