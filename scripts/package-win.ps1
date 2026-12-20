#requires -Version 7.6 -PSEdition Core

param(
    [string]$Version,
    [string]$OutputDirectory,
    [string]$Runtime = "win-x64",
    [switch]$SkipBuild,
    [switch]$FrameworkDependentOnly,
    [switch]$NoInstallerCompression,
    [string]$SigningConfig = $env:VOLTURA_AIR_INSTALLER_SIGNING_CONFIG
)

$ErrorActionPreference = "Stop"

if ($Runtime -cne "win-x64") {
    throw "Runtime '$Runtime' is not supported. Use win-x64."
}

if ($SigningConfig) {
    & (Join-Path $PSScriptRoot 'sign-installer.ps1') -SigningConfig $SigningConfig -Path 'preflight.exe' -ValidateOnly
}

. (Join-Path $PSScriptRoot 'package-workers.ps1')

function Assert-ScreenWebRtcPayload {
    param(
        [Parameter(Mandatory = $true)]
        [string]$PublishDirectory,
        [switch]$RequireDotNetRuntimeNotices
    )

    $requiredRelativePaths = @(
        "datachannel.dll",
        "opus.dll",
        "WebView2Loader.dll",
        "ThirdPartyNotices\libopus\libopus-LICENSE.txt",
        "ThirdPartyNotices\README.txt",
        "ThirdPartyNotices\managed\Microsoft.Web.WebView2-LICENSE.txt",
        "ThirdPartyNotices\managed\Microsoft.Web.WebView2-NOTICE.txt",
        "ThirdPartyNotices\managed\Markdig-LICENSE.txt",
        "ThirdPartyNotices\managed\QRCoder-LICENSE.txt",
        "ThirdPartyNotices\managed\Vortice-SharpGen-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\libdatachannel-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\libjuice-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\libsrtp-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\nlohmann-json-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\openssl-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\plog-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\usrsctp-LICENSE.txt",
        "ThirdPartyNotices\libdatachannel\SOURCE.txt",
        "ThirdPartyNotices\libdatachannel\configuration.cpp.txt",
        "PhoneWebcam\VolturaAir.WebcamSetup.exe",
        "PhoneWebcam\MICROSOFT-WINDOWS-CAMERA-LICENSE.txt",
        "wwwroot\third-party-notices.txt"
    )
    if ($RequireDotNetRuntimeNotices) {
        $requiredRelativePaths += @(
            "wpfgfx_cor3.dll",
            "PresentationNative_cor3.dll",
            "ThirdPartyNotices\dotnet-LICENSE.txt",
            "ThirdPartyNotices\dotnet-ThirdPartyNotices.txt"
        )
    }
    foreach ($relativePath in $requiredRelativePaths) {
        $requiredPath = Join-Path $PublishDirectory $relativePath
        if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
            throw "Expected Screen WebRTC release file was not found: $requiredPath"
        }
    }
}

function Copy-PhoneWebcamPayload {
    param(
        [Parameter(Mandatory = $true)]
        [string]$NativeOutputDirectory,
        [Parameter(Mandatory = $true)]
        [string]$PublishDirectory
    )

    $destination = Join-Path $PublishDirectory "PhoneWebcam"
    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    Copy-Item -LiteralPath (Join-Path $NativeOutputDirectory "VolturaAir.WebcamSetup.exe") -Destination $destination -Force
    Copy-Item `
        -LiteralPath (Join-Path $repoRoot "apps\windows-host\Features\PhoneWebcam\Native\MICROSOFT-WINDOWS-CAMERA-LICENSE.txt") `
        -Destination $destination `
        -Force
}

function Copy-DotNetRuntimeNotices {
    param(
        [Parameter(Mandatory = $true)]
        [string]$PublishDirectory
    )

    $dotnetCommand = Get-Command dotnet -ErrorAction Stop
    $dotnetRoot = Split-Path -Parent $dotnetCommand.Source
    $licensePath = Join-Path $dotnetRoot "LICENSE.txt"
    $noticesPath = Join-Path $dotnetRoot "ThirdPartyNotices.txt"
    foreach ($requiredPath in @($licensePath, $noticesPath)) {
        if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
            throw "Expected .NET redistribution notice was not found: $requiredPath"
        }
    }

    $noticeDirectory = Join-Path $PublishDirectory "ThirdPartyNotices"
    New-Item -ItemType Directory -Force -Path $noticeDirectory | Out-Null
    Copy-Item -LiteralPath $licensePath -Destination (Join-Path $noticeDirectory "dotnet-LICENSE.txt") -Force
    Copy-Item -LiteralPath $noticesPath -Destination (Join-Path $noticeDirectory "dotnet-ThirdPartyNotices.txt") -Force
}

function Write-InstallerPayloadManifest {
    param([Parameter(Mandatory = $true)][string]$PublishDirectory)
    $manifestPath = Join-Path $PublishDirectory 'installer-payload.sha256'
    $lines = Get-ChildItem -LiteralPath $PublishDirectory -File -Recurse |
        Where-Object { $_.FullName -ne $manifestPath } |
        Sort-Object FullName |
        ForEach-Object {
            $relative = [IO.Path]::GetRelativePath($PublishDirectory, $_.FullName).Replace('\', '/')
            $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            "$hash *$relative"
        }
    [IO.File]::WriteAllLines($manifestPath, $lines, [Text.UTF8Encoding]::new($false))
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$packageJsonPath = Join-Path $repoRoot "package.json"
$publishRoot = Join-Path $repoRoot "artifacts\publish"
if ($OutputDirectory) {
    $candidate = [IO.Path]::GetFullPath($OutputDirectory, $repoRoot.Path)
    $allowed = [IO.Path]::GetFullPath((Join-Path $repoRoot 'artifacts')) + [IO.Path]::DirectorySeparatorChar
    if (-not $candidate.StartsWith($allowed, [StringComparison]::OrdinalIgnoreCase)) { throw 'Custom package output must be a subdirectory of this repository artifacts directory.' }
    if ($NoInstallerCompression) { throw 'Custom output is for compressed package verification only.' }
    Import-Module (Join-Path $PSScriptRoot 'setup/Setup.Storage.psm1') -Force
    Assert-SetupPlainDirectory $candidate
    $publishRoot = $candidate
}
if ([string]::IsNullOrWhiteSpace($Version)) {
    $Version = (Get-Content $packageJsonPath -Raw | ConvertFrom-Json).version
}

$publishDir = Join-Path $publishRoot "VolturaAir-$Runtime"
$frameworkDependentPublishDir = Join-Path $publishRoot "VolturaAir-$Runtime-framework-dependent"
$zipPath = Join-Path $publishRoot "VolturaAir-$Version-$Runtime.zip"
$installerPath = Join-Path $publishRoot "VolturaAir-Setup-$Version-$Runtime-full.exe"
$frameworkDependentInstallerPath = Join-Path $publishRoot "VolturaAir-Setup-$Version-$Runtime.exe"
$phoneWebcamNativeOutput = Join-Path $repoRoot "artifacts\native\PhoneWebcam"
$nsisScript = Join-Path $repoRoot "installer\VolturaAir.nsi"
$nsisCompressionArguments = @()
if ($NoInstallerCompression) {
    $nsisCompressionArguments = @("/DTEST_NO_INSTALLER_COMPRESSION")
    $testOutputRoot = Join-Path $repoRoot "artifacts\test"
    $installerPath = Join-Path $testOutputRoot "VolturaAir-Setup-$Version-$Runtime-full-test-uncompressed.exe"
    $frameworkDependentInstallerPath = Join-Path $testOutputRoot "VolturaAir-Setup-$Version-$Runtime-test-uncompressed.exe"
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    throw "Version was not provided and could not be read from package.json."
}

$semVerPattern = '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'
if ($Version -notmatch $semVerPattern) {
    throw "Version '$Version' is not a supported semantic version. Use a value such as 0.3.0 or 0.3.0-beta.1."
}

$versionCore = ($Version -split "[+-]", 2)[0]
$versionSegments = @($versionCore -split "\.")
foreach ($segment in $versionSegments) {
    if ([int64]$segment -gt 65535) {
        throw "Version '$Version' cannot be used for Windows version resources. Each numeric part must be between 0 and 65535."
    }
}
$appVersionQuad = "$versionCore.0"

$makensis = Get-Command makensis -ErrorAction SilentlyContinue
$makensisPath = $null
if ($null -ne $makensis) {
    $makensisPath = $makensis.Source
}
if ([string]::IsNullOrWhiteSpace($makensisPath)) {
    $makensisCandidates = @(
        "${env:ProgramFiles(x86)}\NSIS\makensis.exe",
        "$env:ProgramFiles\NSIS\makensis.exe"
    )
    $makensisPath = $makensisCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

if ([string]::IsNullOrWhiteSpace($makensisPath)) {
    throw "makensis was not found. Install NSIS 3.13 or later, then run this command again."
}

New-Item -ItemType Directory -Force -Path $publishRoot | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path $installerPath -Parent) | Out-Null

if (-not $SkipBuild) {
    if ($OutputDirectory) {
        Assert-SetupPlainDirectory $publishDir
        Assert-SetupPlainDirectory $frameworkDependentPublishDir
    }
    if (-not $FrameworkDependentOnly -and (Test-Path $publishDir)) {
        Remove-Item -LiteralPath $publishDir -Recurse -Force
    }
    if (Test-Path $frameworkDependentPublishDir) {
        Remove-Item -LiteralPath $frameworkDependentPublishDir -Recurse -Force
    }

    Push-Location $repoRoot
    try {
        $inputs = @{ Root = $repoRoot.Path; Native = $phoneWebcamNativeOutput; Runtime = $Runtime
                     Full = $publishDir; Small = $frameworkDependentPublishDir }
        Invoke-PackageGroup -Inputs $inputs -Tasks @{
            mobile = {
                param($paths)
                Set-Location $paths.Root
                npm run build --workspace apps/mobile-web
                Assert-LastExitCode "Mobile web build"
            }
            native = {
                param($paths)
                $repoRoot = $paths.Root
                $phoneWebcamNativeOutput = $paths.Native
                & (Join-Path $repoRoot "scripts\build-phone-webcam-native.ps1") -OutputDirectory $phoneWebcamNativeOutput
                Assert-LastExitCode "Phone webcam native build"
            }
        }

        # Separate NuGet assets, WPF intermediates and assembly outputs for each RID publish.
        $publishes = @{
            framework = {
                param($paths)
                Set-Location $paths.Root
                $Runtime = $paths.Runtime
                $frameworkDependentPublishDir = $paths.Small
                dotnet publish apps/windows-host/VolturaAir.Host.csproj `
                    -c Release `
                    -p:BaseIntermediateOutputPath=obj/pkg-framework/ `
                    -p:OutputPath=bin/pkg-framework/ `
                    -r $Runtime `
                    -p:RestoreLockedMode=true `
                    -p:NuGetLockFilePath=packages.framework-dependent.lock.json `
                    --self-contained false `
                    -p:PublishSingleFile=false `
                    -p:WebView2NeverCopyLoaderDllToOutputDirectory=true `
                    -o $frameworkDependentPublishDir
                Assert-LastExitCode "Framework-dependent host publish"
            }
        }
        if (-not $FrameworkDependentOnly) {
            $publishes.full = {
                param($paths)
                Set-Location $paths.Root
                $Runtime = $paths.Runtime
                $publishDir = $paths.Full
                dotnet publish apps/windows-host/VolturaAir.Host.csproj `
                    -c Release `
                    -r $Runtime `
                    -p:RestoreLockedMode=true `
                    -p:NuGetLockFilePath=packages.self-contained.lock.json `
                    --self-contained true `
                    -p:PublishSingleFile=true `
                    -p:IncludeNativeLibrariesForSelfExtract=false `
                    -p:WebView2NeverCopyLoaderDllToOutputDirectory=true `
                    -o $publishDir
                Assert-LastExitCode "Self-contained host publish"
            }
        }
        Invoke-PackageGroup -Inputs $inputs -Tasks $publishes
        if (-not $FrameworkDependentOnly) {
            & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File scripts/build-cursor-watchdog.ps1 `
                -OutputPath (Join-Path $publishDir "VolturaAir.CursorWatchdog.exe")
            if ($LASTEXITCODE -ne 0) { throw "Self-contained cursor watchdog build failed with exit code $LASTEXITCODE." }
            Copy-DotNetRuntimeNotices -PublishDirectory $publishDir
        }

        $frameworkDependentWatchdogPath = Join-Path $frameworkDependentPublishDir "VolturaAir.CursorWatchdog.exe"
        if ($FrameworkDependentOnly) {
            & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File scripts/build-cursor-watchdog.ps1 `
                -OutputPath $frameworkDependentWatchdogPath
            if ($LASTEXITCODE -ne 0) { throw "Framework-dependent cursor watchdog build failed with exit code $LASTEXITCODE." }
        }
        else {
            Copy-Item `
                -Path (Join-Path $publishDir "VolturaAir.CursorWatchdog.exe") `
                -Destination $frameworkDependentWatchdogPath `
                -Force
        }

        Copy-PhoneWebcamPayload `
            -NativeOutputDirectory $phoneWebcamNativeOutput `
            -PublishDirectory $frameworkDependentPublishDir
        if (-not $FrameworkDependentOnly) {
            Copy-PhoneWebcamPayload `
                -NativeOutputDirectory $phoneWebcamNativeOutput `
                -PublishDirectory $publishDir
        }
    }
    finally {
        Pop-Location
    }
}

if (-not $FrameworkDependentOnly) {
    $publishedExe = Join-Path $publishDir "VolturaAir.Host.exe"
    if (-not (Test-Path $publishedExe)) {
        throw "Expected published executable was not found: $publishedExe"
    }

    $publishedWatchdogExe = Join-Path $publishDir "VolturaAir.CursorWatchdog.exe"
    if (-not (Test-Path $publishedWatchdogExe)) {
        throw "Expected published cursor watchdog executable was not found: $publishedWatchdogExe"
    }
    Assert-ScreenWebRtcPayload -PublishDirectory $publishDir -RequireDotNetRuntimeNotices
}

$frameworkDependentHostExe = Join-Path $frameworkDependentPublishDir "VolturaAir.Host.exe"
if (-not (Test-Path $frameworkDependentHostExe)) {
    throw "Expected framework-dependent host executable was not found: $frameworkDependentHostExe"
}

$frameworkDependentWatchdogExe = Join-Path $frameworkDependentPublishDir "VolturaAir.CursorWatchdog.exe"
if (-not (Test-Path $frameworkDependentWatchdogExe)) {
    throw "Expected framework-dependent cursor watchdog executable was not found: $frameworkDependentWatchdogExe"
}
Assert-ScreenWebRtcPayload -PublishDirectory $frameworkDependentPublishDir
Write-InstallerPayloadManifest -PublishDirectory $frameworkDependentPublishDir
if (-not $FrameworkDependentOnly) {
    Write-InstallerPayloadManifest -PublishDirectory $publishDir
}

$frameworkDependentInstalledSizeBytes = (Get-ChildItem $frameworkDependentPublishDir -Recurse -File | Measure-Object Length -Sum).Sum
$frameworkDependentInstalledSizeKb = [int][math]::Ceiling($frameworkDependentInstalledSizeBytes / 1KB)

if (-not $FrameworkDependentOnly) {
    $installedSizeBytes = (Get-ChildItem $publishDir -Recurse -File | Measure-Object Length -Sum).Sum
    $installedSizeKb = [int][math]::Ceiling($installedSizeBytes / 1KB)

    if (-not $NoInstallerCompression -and (Test-Path $zipPath)) {
        Remove-Item $zipPath -Force
    }
    if (Test-Path $installerPath) {
        Remove-Item $installerPath -Force
    }
}
if (Test-Path $frameworkDependentInstallerPath) {
    Remove-Item $frameworkDependentInstallerPath -Force
}

$compressionInputs = @{
    Compiler = $makensisPath; Version = $Version; Quad = $appVersionQuad; Runtime = $Runtime
    Script = $nsisScript; Options = $nsisCompressionArguments; Full = $publishDir; Zip = $zipPath
    Small = $frameworkDependentPublishDir; SmallSize = $frameworkDependentInstalledSizeKb
    SmallInstaller = $frameworkDependentInstallerPath; FullInstaller = $installerPath
}
$compression = @{}
if (-not $FrameworkDependentOnly) {
    $compressionInputs.FullSize = $installedSizeKb
    if (-not $NoInstallerCompression) {
        $compression.zip = {
            param($paths)
            Compress-Archive -Path (Join-Path $paths.Full "*") -DestinationPath $paths.Zip -Force
        }
    }
    $compression.fullInstaller = {
        param($paths)
        $makensisPath = $paths.Compiler
        $nsisCompressionArguments = $paths.Options
        & $makensisPath `
            "/WX" `
            "/DAPP_VERSION=$($paths.Version)" `
            "/DAPP_VERSION_QUAD=$($paths.Quad)" `
            "/DAPP_ESTIMATED_SIZE_KB=$($paths.FullSize)" `
            "/DRUNTIME=$($paths.Runtime)" `
            "/DPUBLISH_DIR=$($paths.Full)" `
            "/DOUTPUT_FILE=$($paths.FullInstaller)" `
            @nsisCompressionArguments `
            $paths.Script

        if ($LASTEXITCODE -ne 0) {
            throw "makensis failed with exit code $LASTEXITCODE."
        }

        if (-not (Test-Path $paths.FullInstaller)) {
            throw "Expected installer was not created: $paths.FullInstaller"
        }
    }
}
$compression.smallInstaller = {
    param($paths)
    $makensisPath = $paths.Compiler
    $nsisCompressionArguments = $paths.Options
    & $makensisPath `
        "/WX" `
        "/DAPP_VERSION=$($paths.Version)" `
        "/DAPP_VERSION_QUAD=$($paths.Quad)" `
        "/DAPP_ESTIMATED_SIZE_KB=$($paths.SmallSize)" `
        "/DRUNTIME=$($paths.Runtime)" `
        "/DPUBLISH_DIR=$($paths.Small)" `
        "/DOUTPUT_FILE=$($paths.SmallInstaller)" `
        "/DFRAMEWORK_DEPENDENT" `
        @nsisCompressionArguments `
        $paths.Script

    if ($LASTEXITCODE -ne 0) {
        throw "Framework-dependent installer compilation failed with exit code $LASTEXITCODE."
    }

    if (-not (Test-Path $paths.SmallInstaller)) {
        throw "Expected framework-dependent installer was not created: $paths.SmallInstaller"
    }
}
Invoke-PackageGroup -Inputs $compressionInputs -Tasks $compression

$verifyVersionScript = Join-Path $repoRoot "scripts\verify-windows-version.ps1"
if ($SigningConfig) {
    if (-not $FrameworkDependentOnly) {
        & (Join-Path $PSScriptRoot 'sign-installer.ps1') -SigningConfig $SigningConfig -Path $installerPath
    }
    & (Join-Path $PSScriptRoot 'sign-installer.ps1') -SigningConfig $SigningConfig -Path $frameworkDependentInstallerPath
}

if (-not $FrameworkDependentOnly) {
    $verifyVersionArguments = @{
        Version = $Version
        Runtime = $Runtime
        PublishDir = $publishDir
        InstallerPath = $installerPath
    }
    if (-not $SkipBuild) {
        $verifyVersionArguments.RequireHostDll = $true
    }

    & $verifyVersionScript @verifyVersionArguments
}

$frameworkDependentVerifyVersionArguments = @{
    Version = $Version
    Runtime = $Runtime
    PublishDir = $frameworkDependentPublishDir
    InstallerPath = $frameworkDependentInstallerPath
}
if (-not $SkipBuild) {
    $frameworkDependentVerifyVersionArguments.RequireHostDll = $true
}

& $verifyVersionScript @frameworkDependentVerifyVersionArguments

if (-not $FrameworkDependentOnly) {
    if (-not $NoInstallerCompression) {
        Write-Host "Created portable zip: $zipPath"
    }
    Write-Host "Created full installer: $installerPath"
}
Write-Host "Created framework-dependent installer: $frameworkDependentInstallerPath"
