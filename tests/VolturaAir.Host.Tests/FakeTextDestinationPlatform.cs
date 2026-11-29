namespace VolturaAir.Host.Tests;

internal sealed class FakeTextDestinationPlatform(string executable) : ITextDestinationPlatform
{
    public bool ClipboardAvailable { get; init; } = true;
    public bool IsForegroundResult { get; init; } = true;
    public bool HostApplicationWindow { get; init; }
    public nint? RunningWindow { get; init; }
    public Task<nint?>? PendingWindow { get; init; }
    public string? WindowExecutable { get; init; }
    public Func<string?>? ResolveExecutableResult { get; init; }
    public Func<TextDestinationWindowIdentity>? ReadIdentity { get; init; }
    public Func<bool>? CheckForeground { get; set; }
    public Action? BeforeClipboardWrite { get; init; }
    public int ActivateCalls { get; private set; }
    public List<string> ClipboardWrites { get; } = [];
    public List<string> FindRunningWindowExecutables { get; } = [];
    public List<bool> FindRunningWindowExactPathRequests { get; } = [];
    public List<(string Executable, string Arguments)> Starts { get; } = [];

    public string? ResolveExecutable(TextDestinationProfile profile, string? executableOverride) =>
        ResolveExecutableResult is null ? executable : ResolveExecutableResult();
    public nint? FindRunningWindow(string executable, bool requireExactPath)
    {
        FindRunningWindowExecutables.Add(executable);
        FindRunningWindowExactPathRequests.Add(requireExactPath);
        return ReadWindowIdentity(RunningWindow ?? nint.Zero, executable, requireExactPath) is not null ? RunningWindow : null;
    }
    public bool Start(string executable, string arguments) { Starts.Add((executable, arguments)); return true; }
    public Task<nint?> WaitForWindowAsync(string executable, bool requireExactPath, TimeSpan timeout, CancellationToken cancellationToken) =>
        PendingWindow?.WaitAsync(cancellationToken) ?? Task.FromResult<nint?>((nint)1);
    public TextDestinationWindowIdentity? ReadWindowIdentity(nint window, string executable, bool requireExactPath) =>
        window != nint.Zero && (!requireExactPath || WindowsTextDestinationPlatform.MatchesExecutablePath(WindowExecutable ?? executable, executable))
            ? ReadIdentity?.Invoke() ?? new TextDestinationWindowIdentity(1, 2, 3)
            : null;
    public bool TryActivate(nint window)
    {
        ActivateCalls++;
        return true;
    }
    public bool IsForeground(nint window) => CheckForeground?.Invoke() ?? IsForegroundResult;
    public bool IsHostApplicationWindow(nint window) => HostApplicationWindow;
    public bool IsElevatedAboveHost(nint window) => false;
    public bool TrySetClipboardText(string text)
    {
        BeforeClipboardWrite?.Invoke();
        ClipboardWrites.Add(text);
        return ClipboardAvailable;
    }
}
