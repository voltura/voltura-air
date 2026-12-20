#requires -Version 7.6 -PSEdition Core

param(
    [string]$SourceArchive,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$version = '1.6.1'
$archiveHash = '6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
$visualStudio = & $vswhere -latest -products * -version '[18.9,19.0)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$visualStudio) { throw 'Visual Studio 2026 with x64 C++ tools is required.' }
$cmake = Join-Path $visualStudio 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
if (!(Test-Path -LiteralPath $cmake -PathType Leaf)) { throw 'Visual Studio CMake is required.' }

# Keep source and build output together for ABI review. Never replace the shipped binary here.
if (!$OutputDirectory) {
    $OutputDirectory = 'artifacts\native\libopus-' + [guid]::NewGuid().ToString('N')
}
$root = [IO.Path]::GetFullPath($OutputDirectory, $repoRoot)
New-Item -ItemType Directory -Path $root | Out-Null
$archive = Join-Path $root "opus-$version.tar.gz"
if ($SourceArchive) {
    Copy-Item -LiteralPath $SourceArchive -Destination $archive
} else {
    Invoke-WebRequest "https://downloads.xiph.org/releases/opus/opus-$version.tar.gz" -OutFile $archive -OperationTimeoutSeconds 180
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveHash) {
    throw 'Unexpected libopus source archive. Aborting before extraction.'
}
& tar.exe -xzf $archive -C $root
if ($LASTEXITCODE) { throw 'libopus extraction failed.' }

$source = Join-Path $root "opus-$version"
$build = Join-Path $root 'build'
# Hardening checks embed __FILE__. Keep the file names without the builder's profile path.
$compile = '/O1 /Ob1 /DNDEBUG /experimental:deterministic "/pathmap:{0}=opus-{1}"' -f $source, $version
& $cmake -S $source -B $build -G 'Visual Studio 18 2026' -A x64 `
    "-DCMAKE_C_FLAGS_MINSIZEREL=$compile" `
    -DOPUS_BUILD_SHARED_LIBRARY=ON -DOPUS_STATIC_RUNTIME=ON -DOPUS_HARDENING=ON `
    -DOPUS_BUILD_TESTING=OFF -DOPUS_BUILD_PROGRAMS=OFF -DOPUS_FIXED_POINT=ON `
    -DOPUS_DRED=OFF -DOPUS_OSCE=OFF '-DCMAKE_SHARED_LINKER_FLAGS_MINSIZEREL=/INCREMENTAL:NO /Brepro /OPT:REF /OPT:ICF'
if ($LASTEXITCODE) { throw 'libopus configuration failed.' }
& $cmake --build $build --config MinSizeRel --target opus --parallel 4
if ($LASTEXITCODE) { throw 'libopus build failed.' }

$dll = Join-Path $root 'opus.dll'
Copy-Item -LiteralPath (Join-Path $build 'MinSizeRel\opus.dll') -Destination $dll
Copy-Item -LiteralPath (Join-Path $source 'COPYING') -Destination (Join-Path $root 'libopus-LICENSE.txt')
Get-FileHash -LiteralPath $dll -Algorithm SHA256
