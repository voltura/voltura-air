#requires -Version 7.6 -PSEdition Core

# Workers own disjoint outputs. Join all siblings, including on failure, before
# consuming payloads, signing, or returning control to the release orchestrator.
function Invoke-PackageGroup {
    param([hashtable]$Tasks, [hashtable]$Inputs)
    $jobs = @()
    try {
        foreach ($name in $Tasks.Keys) {
            $jobs += Start-ThreadJob -Name $name -ArgumentList $Inputs -InitializationScript {
                $ErrorActionPreference = 'Stop'
                function Assert-LastExitCode {
                    param(
                        [Parameter(Mandatory = $true)]
                        [string]$Description
                    )

                    if ($LASTEXITCODE -ne 0) {
                        throw "$Description failed with exit code $LASTEXITCODE."
                    }
                }
            } -ScriptBlock $Tasks[$name]
        }
    }
    finally {
        if ($jobs.Count) {
            $jobs | Wait-Job | Out-Null
            try {
                foreach ($job in $jobs) {
                    $ms = [math]::Round(($job.PSEndTime - $job.PSBeginTime).TotalMilliseconds)
                    Write-Host "Package $($job.Name) completed in ${ms}ms ($($job.State))"
                    if ($env:VOLTURA_AIR_TIMING_DIR) {
                        $record = @{ step = $job.Name; ms = $ms; ok = $job.State -eq 'Completed' }
                        try { $record | ConvertTo-Json | Set-Content (Join-Path $env:VOLTURA_AIR_TIMING_DIR "$($job.Name).json") }
                        catch { Write-Warning "Package timing unavailable: $_" }
                    }
                }
                $jobs | Receive-Job -ErrorAction Continue
                if ($jobs.State -ne 'Completed') { throw 'A packaging worker did not complete.' }
            }
            finally { $jobs | Remove-Job }
        }
    }
}
