# Builds the Basis Universal texture encoder (basisu, Apache-2.0, Binomial LLC)
# from a pinned upstream commit into bin/runtime/basisu, with its license files.
# The Server uses it to compress 3D model textures to KTX2. Built with OpenCL so
# a GPU driver can speed up ETC1S encoding; OpenCL.dll is delay-loaded and only
# touched when the Server passes -opencl, so it runs without one too.
param([string]$Destination = 'bin/runtime/basisu')
$ErrorActionPreference = 'Stop'
$commit = '9bebe16726b3a61c8c213eeee3b7cffb462ef34e' # tag v2_50
$work = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$source = Join-Path $work 'basis_universal'
$build = Join-Path $work 'basisu-build'
if (Test-Path -LiteralPath $source) { Remove-Item -LiteralPath $source -Recurse -Force }
git init -q $source
git -C $source fetch -q --depth 1 https://github.com/BinomialLLC/basis_universal.git $commit
if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the pinned Basis Universal source' }
git -C $source -c advice.detachedHead=false checkout -q FETCH_HEAD
if ((git -C $source rev-parse HEAD).Trim() -ne $commit) { throw 'Basis Universal source commit mismatch' }
if ($IsWindows -or $env:OS -eq 'Windows_NT') {
  cmake -S $source -B $build -A x64 -DBASISU_OPENCL=ON -DBASISU_EXAMPLES=OFF -DBASISU_BUILD_PYTHON=OFF `
    -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded `
    '-DCMAKE_EXE_LINKER_FLAGS=/DELAYLOAD:OpenCL.dll delayimp.lib'
  $file = 'basisu.exe'
} else {
  # CI test build only; the installer ships the Windows build above.
  cmake -S $source -B $build -DCMAKE_BUILD_TYPE=Release -DBASISU_EXAMPLES=OFF -DBASISU_BUILD_PYTHON=OFF
  $file = 'basisu'
}
if ($LASTEXITCODE -ne 0) { throw 'Basis Universal configure failed' }
cmake --build $build --config Release --target basisu --parallel
if ($LASTEXITCODE -ne 0) { throw 'Basis Universal build failed' }
$exe = Get-ChildItem -LiteralPath (Join-Path $source 'bin') -Recurse -File -Filter $file | Select-Object -First 1
if ($null -eq $exe) { throw "$file was not produced" }
New-Item -ItemType Directory -Force -Path (Join-Path $Destination 'LICENSES') | Out-Null
Copy-Item -LiteralPath $exe.FullName -Destination (Join-Path $Destination $file)
Copy-Item -LiteralPath (Join-Path $source 'LICENSE') -Destination (Join-Path $Destination 'LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $source 'NOTICE') -Destination (Join-Path $Destination 'NOTICE.txt')
Copy-Item -Path (Join-Path $source 'LICENSES/*') -Destination (Join-Path $Destination 'LICENSES')
Copy-Item -LiteralPath (Join-Path $source 'OpenCL/license.txt') -Destination (Join-Path $Destination 'LICENSES/OpenCL-headers.txt')
Set-Content -LiteralPath (Join-Path $Destination 'SOURCE.txt') -Value "Basis Universal v2.50 (Apache-2.0), unmodified, built from https://github.com/BinomialLLC/basis_universal/tree/$commit"
# The encoder must start and compress on this machine, which may have no GPU
# or OpenCL driver.
$tool = Join-Path $Destination $file
$version = (& $tool -version) -join "`n"
if ($LASTEXITCODE -ne 0 -or $version -notmatch 'Basis Universal' -or $version -notmatch 'OpenCL') { throw "basisu.exe did not start: $version" }
$probe = Join-Path $work 'basisu-probe.ktx2'
& $tool -ktx2 -etc1s -srgb -mipmap -output_file $probe -file (Join-Path $source 'test_files/kodim01.png') | Out-Null
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $probe) -or (Get-Item -LiteralPath $probe).Length -lt 1024) { throw 'basisu.exe could not compress a test texture' }
Write-Host $version
