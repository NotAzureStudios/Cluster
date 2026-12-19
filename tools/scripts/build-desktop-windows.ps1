# Builds Cluster Desktop for Windows: the app, its Git engine, update helper, Unreal plugin
# and private Git, into <Out>/Cluster. With -Packages it also makes the installer, the
# portable ZIP and a receipt of their SHA-256 hashes.
param(
  [Parameter(Mandatory = $true)] [string] $Out,
  [string] $Version = '',
  [string] $Packages = ''
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
if (-not $Version) { $Version = (Get-Content -Raw (Join-Path $root 'config/release-candidate.json') | ConvertFrom-Json).release }
if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw "Version must be major.minor.patch, not '$Version'" }
$app = Join-Path $Out 'Cluster'
if (Test-Path $app) { Remove-Item -Recurse -Force $app }
New-Item -ItemType Directory -Force -Path $app | Out-Null

dotnet publish "$root/apps/desktop/Cluster.Desktop.csproj" -c Release -f net10.0-windows10.0.19041.0 -r win-x64 --self-contained `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true "-p:Version=$Version" -o $app
if ($LASTEXITCODE) { throw 'dotnet publish failed' }

foreach ($tool in @(@{ Folder = 'workstation-go'; Exe = 'cluster-workstation-service.exe' }, @{ Folder = 'update-helper-go'; Exe = 'cluster-update-helper.exe' })) {
  Push-Location (Join-Path $root "apps/$($tool.Folder)")
  try {
    go build -trimpath -ldflags '-H=windowsgui' -o (Join-Path $app $tool.Exe) .
    if ($LASTEXITCODE) { throw "Building $($tool.Exe) failed" }
  } finally { Pop-Location }
}

# The updater trusts only this publisher key (the same Ed25519 key that signs Server updates;
# every manifest names its product, so a Server manifest is never a Desktop update).
Copy-Item -LiteralPath (Join-Path $root 'apps/server-launcher-go/assets/server-update-public-key.pem') -Destination (Join-Path $app 'update-public-key.pem')

# The Unreal plugin ships next to the engine, which installs and updates it.
New-Item -ItemType Directory -Force -Path (Join-Path $app 'unreal') | Out-Null
Copy-Item -Recurse -LiteralPath (Join-Path $root 'integrations/unreal/ClusterSourceControl') -Destination (Join-Path $app 'unreal/ClusterSourceControl')

# Private Git and Git LFS: pinned, hash-checked builds.
$runtime = Join-Path $app 'runtime'
$downloads = Join-Path $Out 'downloads'
New-Item -ItemType Directory -Force -Path "$runtime/git", "$runtime/git-lfs", $downloads | Out-Null
$pinned = @(
  @{ Url = 'https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.4/MinGit-2.56.0.4-64-bit.zip'; File = 'mingit.zip'; Sha = 'e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877' },
  @{ Url = 'https://github.com/git-lfs/git-lfs/releases/download/v3.8.1/git-lfs-windows-amd64-v3.8.1.zip'; File = 'git-lfs.zip'; Sha = '5bb771c12b3dacc535e912d0270a010c209d4da2e63819c5918e3547c2defed9' }
)
foreach ($item in $pinned) {
  $path = Join-Path $downloads $item.File
  if (-not (Test-Path $path)) { Invoke-WebRequest -Uri $item.Url -OutFile $path }
  if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.Sha) { throw "$($item.File) hash mismatch" }
}
Expand-Archive -LiteralPath (Join-Path $downloads 'mingit.zip') -DestinationPath "$runtime/git"
$lfsUnpacked = Join-Path $downloads 'lfs-unpacked'
if (Test-Path $lfsUnpacked) { Remove-Item -Recurse -Force $lfsUnpacked }
Expand-Archive -LiteralPath (Join-Path $downloads 'git-lfs.zip') -DestinationPath $lfsUnpacked
$lfs = Get-ChildItem -LiteralPath $lfsUnpacked -Recurse -File -Filter git-lfs.exe | Select-Object -First 1
Copy-Item -LiteralPath $lfs.FullName -Destination "$runtime/git-lfs/git-lfs.exe"
& "$runtime/git/cmd/git.exe" --version
& "$runtime/git-lfs/git-lfs.exe" version

if (-not $Packages) { return }
New-Item -ItemType Directory -Force -Path $Packages | Out-Null
$installer = Join-Path $Packages "Cluster-Desktop-Installer-$Version-windows-x64.exe"
$zip = Join-Path $Packages "Cluster-Desktop-$Version-windows-x64.zip"
$makensis = Get-Command makensis -ErrorAction SilentlyContinue
if (-not $makensis) {
  $default = 'C:\Program Files (x86)\NSIS\makensis.exe'
  if (-not (Test-Path $default)) { choco install nsis --yes --no-progress; if ($LASTEXITCODE) { throw 'Installing NSIS failed' } }
  $makensis = Get-Command $default
}
& $makensis.Source /V2 "/DVERSION=$Version" "/DSOURCE=$app" "/DICON=$root\apps\desktop\Assets\cluster.ico" "/DOUTFILE=$installer" "$root\apps\desktop\installer\Cluster.nsi"
if ($LASTEXITCODE) { throw 'Building the installer failed' }
Compress-Archive -Path (Join-Path $app '*') -DestinationPath $zip -CompressionLevel Optimal

$files = foreach ($path in @($installer, $zip)) {
  [ordered]@{ name = (Split-Path $path -Leaf); sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant(); bytes = (Get-Item -LiteralPath $path).Length }
}
$receipt = [ordered]@{ schema = 1; product = 'cluster-desktop'; version = $Version; commit = (git -C $root rev-parse HEAD).Trim(); builtAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); files = @($files) }
[IO.File]::WriteAllText((Join-Path $Packages 'Cluster-desktop-build-receipt.json'), ($receipt | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
Write-Host "Built Cluster Desktop $($Version): $installer, $zip"
