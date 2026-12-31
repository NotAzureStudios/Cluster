# What the Windows tests of an installed Server share. For a CI machine only.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'CI only.' }
$env:CLUSTER_INSTALLER_CI_INSTALL_ONLY = '1'
$env:CLUSTER_NONINTERACTIVE = '1'
$base = Join-Path $env:SystemDrive 'cluster-boot'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$root = Join-Path $base 'Cluster\Server'

function Install([string]$tag, [string]$installer) {
  Copy-Item $installer (Join-Path $base 'Cluster-Installer.exe') -Force
  & (Join-Path $base 'Cluster-Installer.exe') | Out-Host
  if ($LASTEXITCODE) { throw "Installing $tag failed: $LASTEXITCODE" }
}
function Test-Ready { try { return (Invoke-WebRequest 'http://127.0.0.1:3000/health/ready' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { return $false } }
function Invoke-Sql([string[]]$arguments) {
  $line = Get-Content (Join-Path $root 'apps\server\.env') | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
  $url = ($line -replace '^DATABASE_URL=', '').Trim('"') -replace '\?.*$', ''
  & (Join-Path $root 'runtime\postgresql\bin\psql.exe') $url -v ON_ERROR_STOP=1 -qAt @arguments
  if ($LASTEXITCODE) { throw 'The database refused a query.' }
}
$serviceLog = Join-Path $root 'data\system\logs\windows-service.log'
function Start-Cluster([string]$tag) {
  if (Test-Ready) { throw "Another Cluster is still running before $tag" }
  $started = Get-Date
  try { Start-Service ClusterStudioServer } catch { Write-Host "Start-Service: $($_.Exception.Message)" }
  while (-not (Test-Ready)) {
    if (((Get-Date) - $started).TotalMinutes -gt 12 -or (Get-Service ClusterStudioServer).Status -eq 'Stopped') {
      Get-ChildItem (Join-Path $root 'data\system\logs') -Recurse -File | ForEach-Object { Write-Host "--- $($_.FullName)"; Get-Content $_.FullName -Tail 120 | Out-Host }
      throw "$tag did not start"
    }
    Start-Sleep 1
  }
  Write-Host "$tag is up after $([int]((Get-Date) - $started).TotalSeconds) s"
}
function Stop-Cluster([string]$tag) {
  $started = Get-Date
  Stop-Service ClusterStudioServer
  Write-Host "$tag stopped after $([int]((Get-Date) - $started).TotalSeconds) s"
}
function Get-Kept {
  Invoke-Sql @('-c', "SELECT (SELECT count(*) FROM \`"PortalRequest\`" WHERE id LIKE 'bt_%') || ' tickets, ' || (SELECT count(*) FROM \`"User\`" WHERE id LIKE 'bt_%') || ' people, ' || (SELECT count(*) FROM \`"PacketDefinition\`" WHERE id LIKE 'bt_%') || ' packets'")
}
function Assert-Kept { $kept = Get-Kept; if ($kept -ne '60 tickets, 4 people, 4 packets') { throw "Data went missing: $kept" }; Write-Host "Still there: $kept" }
function Invoke-Cluster([string]$method, [string]$path, $body, [int]$port = 3000) {
  $headers = @{ Origin = 'http://localhost:3000' }
  if ($script:csrf) { $headers['X-Cluster-CSRF'] = $script:csrf }
  $request = @{ Uri = "http://localhost:$port$path"; Method = $method; Headers = $headers; UseBasicParsing = $true; TimeoutSec = 600; WebSession = $script:web }
  if ($method -ne 'GET') { $request.ContentType = 'application/json'; $request.Body = ConvertTo-Json -Compress $(if ($body) { $body } else { @{} }) }
  try { return (Invoke-WebRequest @request).Content | ConvertFrom-Json }
  catch {
    Get-Content $serviceLog -Tail 60 | Where-Object { $_ -notmatch '"level":30' } | Out-Host
    throw "$method $path failed: $($_.Exception.Message) $($_.ErrorDetails.Message)"
  }
}

$pin = '4821'
$password = "Boot-test-$env:GITHUB_RUN_ID-owner"
$script:web = New-Object Microsoft.PowerShell.Commands.WebRequestSession
function Connect-Cluster {
  $script:web = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $script:csrf = $null
  Invoke-Cluster POST '/api/auth/login' @{ username = 'bootowner'; password = $password } | Out-Null
  $script:csrf = (Invoke-Cluster GET '/api/auth/csrf').token
}
