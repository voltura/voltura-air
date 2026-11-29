[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$NativeRoot,
    [Parameter(Mandatory)]
    [string]$BuildScriptPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$NativeRoot = [System.IO.Path]::GetFullPath($NativeRoot)
$BuildScriptPath = [System.IO.Path]::GetFullPath($BuildScriptPath)
$revisionScriptPath = [System.IO.Path]::GetFullPath($PSCommandPath)

$inputs = @(
    Get-ChildItem -LiteralPath $NativeRoot -Recurse -File |
        ForEach-Object {
            $relativePath = [System.IO.Path]::GetRelativePath($NativeRoot, $_.FullName).Replace("\", "/")
            if ($relativePath -notmatch '(^|/)(bin|obj|packages|x64|obj-package-reference-stale)/' -and
                $relativePath -notmatch '^(SetupHelper/SetupHelper|VirtualCameraMediaSource/VirtualC\.[^/]+)/') {
                [pscustomobject]@{
                    LogicalPath = "native/" + $relativePath
                    FullPath = $_.FullName
                }
            }
        }
)
$inputs += [pscustomobject]@{
    LogicalPath = "scripts/build-phone-webcam-native.ps1"
    FullPath = $BuildScriptPath
}
$inputs += [pscustomobject]@{
    LogicalPath = "scripts/get-phone-webcam-component-revision.ps1"
    FullPath = $revisionScriptPath
}
$inputsByPath = [System.Collections.Generic.SortedDictionary[string, string]]::new([StringComparer]::Ordinal)
foreach ($input in $inputs) {
    $inputsByPath.Add($input.LogicalPath, $input.FullPath)
}

$revisionHash = [System.Security.Cryptography.IncrementalHash]::CreateHash(
    [System.Security.Cryptography.HashAlgorithmName]::SHA256)
try {
    foreach ($input in $inputsByPath.GetEnumerator()) {
        $pathBytes = [System.Text.Encoding]::UTF8.GetBytes($input.Key)
        $revisionHash.AppendData($pathBytes)
        $revisionHash.AppendData([byte[]](0))
        $revisionHash.AppendData([System.IO.File]::ReadAllBytes($input.Value))
        $revisionHash.AppendData([byte[]](0))
    }
    [Convert]::ToHexString($revisionHash.GetHashAndReset()).ToLowerInvariant()
}
finally {
    $revisionHash.Dispose()
}
