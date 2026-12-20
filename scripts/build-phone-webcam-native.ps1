#requires -Version 7.6 -PSEdition Core

[CmdletBinding()]
param(
    [string]$OutputDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Open-NativeBuildLock {
    param([Parameter(Mandatory)][string]$Path)

    $deadline = [System.Diagnostics.Stopwatch]::StartNew()
    do {
        try {
            return [System.IO.File]::Open(
                $Path, [System.IO.FileMode]::OpenOrCreate,
                [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        }
        catch [System.IO.IOException] {
            $errorCode = $_.Exception.GetBaseException().HResult -band 0xffff
            if ($errorCode -notin 32, 33) { throw }
            if ($deadline.Elapsed -ge [TimeSpan]::FromMinutes(2)) {
                throw "Another Phone webcam build is still using the native intermediates."
            }
            Start-Sleep -Milliseconds 200
        }
    } while ($true)
}

function Invoke-WindowlessSetupHelper {
    param(
        [Parameter(Mandatory)]
        [string]$FilePath,
        [string[]]$Arguments = @()
    )

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $process.StartInfo.FileName = $FilePath
    foreach ($argument in $Arguments) { $process.StartInfo.ArgumentList.Add($argument) }
    $process.StartInfo.UseShellExecute = $false
    $process.StartInfo.CreateNoWindow = $true
    $process.StartInfo.RedirectStandardOutput = $true
    $process.StartInfo.RedirectStandardError = $true
    try {
        if (-not $process.Start()) {
            throw "The windowless Phone webcam setup helper could not be started for verification."
        }
        $output = $process.StandardOutput.ReadToEndAsync()
        $errorOutput = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(30000)) {
            try {
                $process.Kill()
            }
            catch [System.InvalidOperationException] {
                if (-not $process.HasExited) { throw }
            }
            if (-not $process.WaitForExit(5000)) {
                throw "The timed-out Phone webcam setup helper did not exit after termination."
            }
            throw "The windowless Phone webcam setup helper timed out during verification."
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            Output = $output.GetAwaiter().GetResult()
            ErrorOutput = $errorOutput.GetAwaiter().GetResult()
        }
    }
    finally {
        $process.Dispose()
    }
}

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$nativeRoot = Join-Path $repoRoot "apps\windows-host\Features\PhoneWebcam\Native"
$mediaSourceProject = Join-Path $nativeRoot "VirtualCameraMediaSource\VirtualCameraMediaSource.vcxproj"
$setupProject = Join-Path $nativeRoot "SetupHelper\SetupHelper.vcxproj"
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path $repoRoot "artifacts\native\PhoneWebcam"
}
$OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)
$intermediateRoot = Join-Path $repoRoot "artifacts\obj\PhoneWebcam"
$mediaSourceOutput = Join-Path $intermediateRoot "MediaSourceOutput"
$setupOutput = Join-Path $intermediateRoot "SetupOutput"

New-Item -ItemType Directory -Force -Path $intermediateRoot | Out-Null
$nativeBuildLock = Open-NativeBuildLock -Path (Join-Path $intermediateRoot "build.lock")
try {
    Import-Module (Join-Path $PSScriptRoot 'setup/Setup.Tools.psm1') -Force
    $toolchain = Get-Content (Join-Path $PSScriptRoot 'toolchain.json') -Raw | ConvertFrom-Json
    $visualStudio = Get-SetupVisualStudio $toolchain
    if (-not $visualStudio) { throw 'Run scripts/setup-windows.ps1 to install the supported C++ toolchain.' }
    $msbuildPath = Join-Path $visualStudio 'MSBuild/Current/Bin/MSBuild.exe'

    New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
    New-Item -ItemType Directory -Force -Path $mediaSourceOutput | Out-Null
    New-Item -ItemType Directory -Force -Path $setupOutput | Out-Null

    & $msbuildPath $mediaSourceProject /nologo /t:restore /p:RestorePackagesConfig=true
    if ($LASTEXITCODE -ne 0) { throw "Phone webcam native package restore failed with exit code $LASTEXITCODE." }

    $common = @(
        "/nologo",
        "/m",
        "/p:Configuration=Release",
        "/p:Platform=x64"
    )
    & $msbuildPath $mediaSourceProject @common "/p:OutDir=$mediaSourceOutput\" "/p:IntDir=$intermediateRoot\MediaSource\"
    if ($LASTEXITCODE -ne 0) { throw "Phone webcam media source build failed with exit code $LASTEXITCODE." }

    $mediaSourcePath = Join-Path $mediaSourceOutput "VirtualCameraMediaSource.dll"
    $setupIntermediate = Join-Path $intermediateRoot "SetupHelper"
    New-Item -ItemType Directory -Force -Path $setupIntermediate | Out-Null
    $componentRevision = & (Join-Path $PSScriptRoot "get-phone-webcam-component-revision.ps1") `
        -NativeRoot $nativeRoot `
        -BuildScriptPath $PSCommandPath
    if ($LASTEXITCODE -ne 0 -or $componentRevision -notmatch '^[0-9a-f]{64}$') {
        throw "The Phone webcam component revision could not be computed."
    }
    $revisionFile = Join-Path $setupIntermediate "ComponentRevision.generated.txt"
    # Keep MSBuild's resource and linker caches valid when native inputs are unchanged.
    if (-not [IO.File]::Exists($revisionFile) -or [IO.File]::ReadAllText($revisionFile) -cne $componentRevision) {
        [IO.File]::WriteAllText($revisionFile, $componentRevision, [Text.UTF8Encoding]::new($false))
    }
    $resourceFile = Join-Path $setupIntermediate "EmbeddedMediaSource.generated.rc"
    $resourceLiteral = $mediaSourcePath.Replace("\", "/")
    $revisionLiteral = $revisionFile.Replace("\", "/")
    $resourceText = "#define IDR_MEDIA_SOURCE 101`r`n#define IDR_COMPONENT_REVISION 102`r`nIDR_MEDIA_SOURCE RCDATA `"$resourceLiteral`"`r`nIDR_COMPONENT_REVISION RCDATA `"$revisionLiteral`"`r`n"
    if (-not [IO.File]::Exists($resourceFile) -or [IO.File]::ReadAllText($resourceFile) -cne $resourceText) {
        [IO.File]::WriteAllText($resourceFile, $resourceText, [Text.UTF8Encoding]::new($false))
    }
    & $msbuildPath $setupProject @common "/p:OutDir=$setupOutput\" "/p:IntDir=$setupIntermediate\" "/p:PhoneWebcamResourceFile=$resourceFile"
    if ($LASTEXITCODE -ne 0) { throw "Phone webcam setup helper build failed with exit code $LASTEXITCODE." }

    $builtSetupHelper = Join-Path $setupOutput "VolturaAir.WebcamSetup.exe"
    $required = @($mediaSourcePath, $builtSetupHelper)
    foreach ($path in $required) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
            throw "Expected Phone webcam native output was not found: $path"
        }
    }

    $setupHelper = Join-Path $OutputDirectory "VolturaAir.WebcamSetup.exe"
    # Keep verification inputs in one owned directory on the output volume. The build DLL and
    # the last verified setup helper remain available if any verification step fails.
    $verificationDirectory = Join-Path $OutputDirectory ".verify-$([Guid]::NewGuid().ToString('N'))"
    $stagedSetupHelper = Join-Path $verificationDirectory "VolturaAir.WebcamSetup.exe"
    $substituteDll = Join-Path $verificationDirectory "VirtualCameraMediaSource.dll"
    [void][System.IO.Directory]::CreateDirectory($verificationDirectory)
    try {
        [System.IO.File]::Copy($builtSetupHelper, $stagedSetupHelper)
        $setupBytes = [System.IO.File]::ReadAllBytes($stagedSetupHelper)
        $peOffset = [BitConverter]::ToInt32($setupBytes, 0x3c)
        $subsystem = [BitConverter]::ToUInt16($setupBytes, $peOffset + 24 + 68)
        if ($subsystem -ne 2) {
            throw "The Phone webcam setup helper must use the Windows GUI subsystem so setup and uninstall never open a terminal window."
        }
        $status = Invoke-WindowlessSetupHelper -FilePath $stagedSetupHelper -Arguments @("status")
        if ($status.ExitCode -notin 0, 1 -or $status.Output -notmatch '^\{"installed":') {
            throw "The windowless Phone webcam setup helper did not preserve its status output contract."
        }
        $revision = Invoke-WindowlessSetupHelper -FilePath $stagedSetupHelper -Arguments @("revision")
        if ($revision.ExitCode -ne 0 -or $revision.Output.Trim() -ne $componentRevision) {
            throw "The Phone webcam setup helper did not preserve its deterministic component revision."
        }
        [System.IO.File]::WriteAllBytes($substituteDll, [byte[]](0x4d, 0x5a, 0x00, 0x00))
        $verification = Invoke-WindowlessSetupHelper `
            -FilePath $stagedSetupHelper `
            -Arguments @("verify-packaged-source", $mediaSourcePath)
        if ($verification.ExitCode -ne 0) {
            throw "The embedded Phone webcam payload changed after the replaceable sibling DLL was substituted."
        }
        [System.IO.File]::Move($stagedSetupHelper, $setupHelper, $true)
    }
    finally {
        [System.IO.File]::Delete($substituteDll)
        [System.IO.File]::Delete($stagedSetupHelper)
        [System.IO.Directory]::Delete($verificationDirectory)
    }

    $legacyExternalPayload = Join-Path $OutputDirectory "VirtualCameraMediaSource.dll"
    if (Test-Path -LiteralPath $legacyExternalPayload -PathType Leaf) {
        [System.IO.File]::Delete($legacyExternalPayload)
    }

    Write-Host "Built Phone webcam native payload: $OutputDirectory"
}
finally {
    $nativeBuildLock.Dispose()
}
