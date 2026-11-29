using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed class WindowsWindowActivatorTests
{
    [Fact]
    public void ForegroundVerificationRequiresARealRequestedAndForegroundWindow()
    {
        Assert.False(WindowsWindowActivator.IsRequestedForegroundWindow(IntPtr.Zero, new(42)));
        Assert.False(WindowsWindowActivator.IsRequestedForegroundWindow(new(42), IntPtr.Zero));
        Assert.True(WindowsWindowActivator.IsRequestedForegroundWindow(new(42), new(42)));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FullscreenShortcutIsSkippedWhenTheBrowserCannotKeepFocus(bool focusSucceeded)
    {
        int sent = 0;
        nint target = new(42);

        await WindowsWindowActivator.EnsureBrowserFullscreenAsync(
            target,
            _ => false,
            window => window == target && focusSucceeded,
            _ => false,
            () => sent++,
            CancellationToken.None);

        Assert.Equal(0, sent);
    }

    [Fact]
    public async Task CancelledFullscreenRequestDoesNotChangeForegroundFocus()
    {
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        int focusCalls = 0;

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            WindowsWindowActivator.EnsureBrowserFullscreenAsync(
                new(42),
                _ => false,
                _ => ++focusCalls > 0,
                _ => true,
                () => throw new InvalidOperationException("Cancelled request sent a shortcut."),
                cancellation.Token));

        Assert.Equal(0, focusCalls);
    }
}
