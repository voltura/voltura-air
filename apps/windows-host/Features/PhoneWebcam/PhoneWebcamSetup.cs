using System.Diagnostics;
using System.Text.Json;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal sealed class PhoneWebcamSetup : IPhoneWebcamSetup
{
    private static readonly TimeSpan HelperTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan HelperTerminationTimeout = TimeSpan.FromSeconds(2);
    private const int MaximumHelperOutputChars = 4096;
    private const string ProtectedDirectoryName = "Voltura Air Webcam";
    private const string SetupFileName = "VolturaAir.WebcamSetup.exe";
    private readonly string _setupPath;
    private readonly string _packagedSetupPath;
    private readonly bool _validateProtectedPath;
    private readonly Func<string, string, CancellationToken, Task<ProcessResult>> _runHelper;

    internal PhoneWebcamSetup(
        string? setupPath = null,
        Func<string, string, CancellationToken, Task<ProcessResult>>? runHelper = null)
    {
        _validateProtectedPath = setupPath is null;
        _setupPath = setupPath ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            ProtectedDirectoryName,
            SetupFileName);
        _packagedSetupPath = Path.Combine(AppContext.BaseDirectory, "PhoneWebcam", SetupFileName);
        _runHelper = runHelper ?? RunAsync;
    }

    public async Task<PhoneWebcamFeatureStatus> GetStatusAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        FileAttributes setupAttributes;
        try
        {
            setupAttributes = File.GetAttributes(_setupPath);
        }
        catch (Exception exception) when (exception is FileNotFoundException or DirectoryNotFoundException)
        {
            return new PhoneWebcamFeatureStatus(
                PhoneWebcamFeatureState.NotInstalled,
                "Phone Webcam is not installed. Run Voltura Air installer maintenance to add it.");
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return UnverifiedInstallation();
        }
        if ((setupAttributes & FileAttributes.Directory) != 0 ||
            (_validateProtectedPath && !IsProtectedHelperPath()))
        {
            return UnverifiedInstallation();
        }

        ProcessResult result = await _runHelper(_setupPath, "status", cancellationToken).ConfigureAwait(false);
        if (!TryReadStatus(
                result.Output,
                out bool installed,
                out bool cleanupRequired,
                out bool updateRequired,
                out string? installedRevision) ||
            result.ExitCode != (installed ? 0 : 1))
        {
            return Failed("Voltura Air could not read the Phone webcam installation state.", result);
        }

        if (!installed)
        {
            return cleanupRequired
                ? new PhoneWebcamFeatureStatus(
                    PhoneWebcamFeatureState.NeedsCleanup,
                    "An incomplete Voltura Air Webcam installation needs to be removed before enabling it again.",
                    HasError: true)
                : new PhoneWebcamFeatureStatus(
                    PhoneWebcamFeatureState.NotInstalled,
                    "Voltura Air Webcam is not installed.");
        }

        if (!updateRequired)
        {
            ProcessResult packagedRevisionResult = await _runHelper(
                _packagedSetupPath,
                "revision",
                cancellationToken).ConfigureAwait(false);
            if (packagedRevisionResult.ExitCode != 0 ||
                !TryReadRevision(packagedRevisionResult.Output, out string packagedRevision))
            {
                return new PhoneWebcamFeatureStatus(
                    PhoneWebcamFeatureState.Unavailable,
                    "Voltura Air could not verify its packaged Phone Webcam component. Reinstall Voltura Air.");
            }
            updateRequired = !IsCurrentRevision(installedRevision, packagedRevision);
        }

        return updateRequired
            ? new PhoneWebcamFeatureStatus(
                PhoneWebcamFeatureState.UpdateRequired,
                "Voltura Air Webcam needs an update. Run Voltura Air installer maintenance with Phone Webcam selected.")
            : new PhoneWebcamFeatureStatus(
                PhoneWebcamFeatureState.Installed,
                "Voltura Air Webcam is installed and ready.");
    }

    private static PhoneWebcamFeatureStatus UnverifiedInstallation() => new(
        PhoneWebcamFeatureState.Unavailable,
        "Voltura Air could not verify the Phone Webcam installation. Run installer maintenance to repair it.");

    private bool IsProtectedHelperPath()
    {
        try
        {
            string programFiles = Path.GetFullPath(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
            string expectedDirectory = Path.Combine(programFiles, ProtectedDirectoryName);
            if (!string.Equals(Path.GetFullPath(_setupPath), Path.Combine(expectedDirectory, SetupFileName), StringComparison.OrdinalIgnoreCase))
                return false;
            return !IsReparsePoint(programFiles) && !IsReparsePoint(expectedDirectory) && !IsReparsePoint(_setupPath);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return false;
        }
    }

    private static bool IsReparsePoint(string path) =>
        (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;

    public Task<PhoneWebcamFeatureStatus> InstallAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return Task.FromResult(new PhoneWebcamFeatureStatus(
            PhoneWebcamFeatureState.Unavailable,
            "Run Voltura Air installer maintenance and select Phone Webcam."));
    }

    public Task<PhoneWebcamFeatureStatus> RemoveAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return Task.FromResult(new PhoneWebcamFeatureStatus(
            PhoneWebcamFeatureState.Unavailable,
            "Run Voltura Air installer maintenance to remove Phone Webcam."));
    }

    private static async Task<ProcessResult> RunAsync(
        string filePath,
        string argument,
        CancellationToken cancellationToken)
    {
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            using var process = new Process
            {
                StartInfo = new ProcessStartInfo
                {
                    FileName = filePath,
                    Arguments = argument,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                }
            };
            if (!process.Start())
            {
                return new ProcessResult(-1, string.Empty);
            }

            using StreamReader stdout = process.StandardOutput;
            using StreamReader stderr = process.StandardError;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(HelperTimeout);
            Task<string> output = ReadHelperOutputAsync(stdout, timeout.Token);
            Task completion = Task.WhenAll(
                output,
                stderr.BaseStream.CopyToAsync(Stream.Null, timeout.Token),
                process.WaitForExitAsync(timeout.Token));
            try
            {
                string contents = await output.WaitAsync(timeout.Token).ConfigureAwait(false);
                await completion.WaitAsync(timeout.Token).ConfigureAwait(false);
                return new ProcessResult(process.ExitCode, contents);
            }
            catch (Exception exception) when (exception is not OutOfMemoryException)
            {
                _ = completion.ContinueWith(static task => _ = task.Exception,
                    CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
                    TaskScheduler.Default);
                await TryTerminateHelperAsync(process).ConfigureAwait(false);
                cancellationToken.ThrowIfCancellationRequested();
                return new ProcessResult(-1, string.Empty);
            }
        }
        catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException))
        {
            cancellationToken.ThrowIfCancellationRequested();
            return new ProcessResult(-1, string.Empty);
        }
    }

    private static async Task TryTerminateHelperAsync(Process process)
    {
        try
        {
            if (process.HasExited) return;
            process.Kill(entireProcessTree: true);
            using var timeout = new CancellationTokenSource(HelperTerminationTimeout);
            await process.WaitForExitAsync(timeout.Token).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception or
            AggregateException or OperationCanceledException)
        {
            await Console.Error.WriteLineAsync(
                $"Voltura Air Phone webcam setup helper termination failed ({exception.GetType().Name}).")
                .ConfigureAwait(false);
        }
    }

    internal static async Task<string> ReadHelperOutputAsync(TextReader reader, CancellationToken cancellationToken)
    {
        char[] buffer = new char[MaximumHelperOutputChars + 1];
        int count = await reader.ReadBlockAsync(buffer.AsMemory(), cancellationToken).ConfigureAwait(false);
        if (count > MaximumHelperOutputChars)
        {
            throw new InvalidDataException("The Phone webcam setup helper returned too much output.");
        }
        return new string(buffer, 0, count);
    }

    internal static bool TryReadStatus(
        string output,
        out bool installed,
        out bool cleanupRequired,
        out bool updateRequired,
        out string? revision)
    {
        installed = false;
        cleanupRequired = false;
        updateRequired = false;
        revision = null;
        try
        {
            using JsonDocument document = JsonDocument.Parse(
                output, new JsonDocumentOptions { AllowDuplicateProperties = false });
            if (document.RootElement.ValueKind != JsonValueKind.Object ||
                !TryReadBoolean(document.RootElement, "installed", out installed) ||
                !TryReadBoolean(document.RootElement, "cleanupRequired", out cleanupRequired) ||
                !TryReadBoolean(document.RootElement, "updateRequired", out updateRequired))
            {
                return false;
            }

            if (document.RootElement.TryGetProperty("revision", out JsonElement revisionElement))
            {
                if (revisionElement.ValueKind == JsonValueKind.String)
                {
                    string? value = revisionElement.GetString();
                    if (value is null || !TryReadRevision(value, out revision)) return false;
                }
                else if (revisionElement.ValueKind != JsonValueKind.Null)
                {
                    return false;
                }
            }

            return (!installed || cleanupRequired) && (installed || !updateRequired) &&
                (!installed || !string.IsNullOrEmpty(revision) || updateRequired);
        }
        catch (Exception exception) when (exception is JsonException or InvalidOperationException)
        {
            return false;
        }
    }

    internal static bool TryReadRevision(string output, out string revision)
    {
        revision = output.Trim();
        return revision.Length == 64 && revision.All(character =>
            character is >= '0' and <= '9' or >= 'a' and <= 'f');
    }

    internal static bool IsCurrentRevision(string? installedRevision, string packagedRevision) =>
        !string.IsNullOrEmpty(installedRevision) &&
        string.Equals(installedRevision, packagedRevision, StringComparison.Ordinal);

    private static bool TryReadBoolean(JsonElement root, string name, out bool value)
    {
        value = false;
        if (!root.TryGetProperty(name, out JsonElement element) ||
            element.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
        {
            return false;
        }

        value = element.GetBoolean();
        return true;
    }

    private static PhoneWebcamFeatureStatus Failed(string prefix, ProcessResult result) =>
        new(PhoneWebcamFeatureState.Failed, FailedMessage(prefix, result));

    private static string FailedMessage(string prefix, ProcessResult result)
    {
        return $"{prefix} The setup helper returned exit code {result.ExitCode}.";
    }

    internal sealed record ProcessResult(int ExitCode, string Output);
}
