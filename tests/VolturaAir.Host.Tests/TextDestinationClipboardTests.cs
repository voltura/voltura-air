namespace VolturaAir.Host.Tests;

public sealed class TextDestinationClipboardTests
{
    [Fact]
    public async Task StagesClipboardAfterCreatingTheNewItemAndDoesNotPasteWhenFocusChanges()
    {
        using var injector = new FakeInputInjector();
        var approvedExecutable = @"C:\Tools\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            RunningWindow = (nint)1,
            BeforeClipboardWrite = () => Assert.Equal(["SpecialKey:N:Control"], injector.Events)
        };
        platform.CheckForeground = () => platform.ClipboardWrites.Count == 0;
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Clipboard fallback", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

        Assert.True(result.Succeeded);
        Assert.Equal("clipboard", result.Kind);
        Assert.Equal(["Clipboard fallback"], platform.ClipboardWrites);
        Assert.Equal(["SpecialKey:N:Control"], injector.Events);
    }

    [Fact]
    public async Task DoesNotSendEnterToTheWrongWindowIfPasteChangesFocus()
    {
        using var injector = new FakeInputInjector();
        var approvedExecutable = @"C:\Tools\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            RunningWindow = (nint)1,
            CheckForeground = () => !injector.Events.Contains("SpecialKey:V:Control")
        };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Send to writer", sendEnter: true, allowHostApplicationControl: true, CancellationToken.None);

        Assert.False(result.Succeeded);
        Assert.Equal("VAIR-TEXT-DELIVERY-FAILED", result.Code);
        Assert.Equal(["SpecialKey:N:Control", "SpecialKey:V:Control"], injector.Events);
    }

    [Fact]
    public async Task ExplicitDestinationRejectsAForegroundWindowFromAnotherInstallationWithTheSameName()
    {
        using var injector = new FakeInputInjector();
        const string approvedExecutable = @"C:\Approved\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            WindowExecutable = @"C:\Other\Writer.exe",
            IsForegroundResult = false
        };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Approved destination only", sendEnter: true, allowHostApplicationControl: true, CancellationToken.None);

        Assert.Equal([(approvedExecutable, "")], platform.Starts);
        Assert.Equal(0, platform.ActivateCalls);
        Assert.True(result.Succeeded);
        Assert.Equal("clipboard", result.Kind);
        Assert.Empty(injector.Events);
    }

    [Fact]
    public async Task RecycledWindowHandleFromTheSameExecutableCannotReceivePaste()
    {
        using var injector = new FakeInputInjector();
        const string approvedExecutable = @"C:\Approved\Writer.exe";
        var identity = new TextDestinationWindowIdentity(1, 2, 3);
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            RunningWindow = (nint)1,
            ReadIdentity = () => identity,
            BeforeClipboardWrite = () => identity = identity with { ProcessStartTicks = 4 }
        };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Original window only", sendEnter: true, allowHostApplicationControl: true, CancellationToken.None);

        Assert.True(result.Succeeded);
        Assert.Equal("clipboard", result.Kind);
        Assert.Equal(["Original window only"], platform.ClipboardWrites);
        Assert.Equal(["SpecialKey:N:Control"], injector.Events);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CancellationAfterClipboardStagingOrPasteSuppressesTheNextShortcut(bool afterPaste)
    {
        using var injector = new FakeInputInjector();
        using var cancellation = new CancellationTokenSource();
        const string approvedExecutable = @"C:\Approved\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            RunningWindow = (nint)1,
            BeforeClipboardWrite = afterPaste ? null : cancellation.Cancel,
            ReadIdentity = () =>
            {
                if (afterPaste && injector.Events.Contains("SpecialKey:V:Control")) cancellation.Cancel();
                return new TextDestinationWindowIdentity(1, 2, 3);
            }
        };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Delivery canceled", sendEnter: true, allowHostApplicationControl: true, cancellation.Token);

        Assert.Equal(!afterPaste, result.Succeeded);
        Assert.Equal(afterPaste ? "pasted" : "clipboard", result.Kind);
        Assert.Equal(afterPaste ? "VAIR-TEXT-DELIVERY-FAILED" : null, result.Code);
        Assert.Equal(["Delivery canceled"], platform.ClipboardWrites);
        Assert.Equal(afterPaste ? ["SpecialKey:N:Control", "SpecialKey:V:Control"] : new[] { "SpecialKey:N:Control" }, injector.Events);
    }

    [Fact]
    public async Task PrecancelledClipboardDeliveryLeavesTheClipboardAlone()
    {
        using var injector = new FakeInputInjector();
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        var platform = new FakeTextDestinationPlatform(@"C:\Tools\Writer.exe");
        var settings = new TextDestinationSettings(TextDestinationMode.Clipboard, TextDestinationPreset.Custom, null);
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.DeliverAsync("Do not copy", sendEnter: false, allowHostApplicationControl: true, cancellation.Token));

        Assert.Empty(platform.ClipboardWrites);
    }

    [Fact]
    public async Task CancellationDuringResolutionSkipsClipboardFallback()
    {
        using var injector = new FakeInputInjector();
        using var cancellation = new CancellationTokenSource();
        const string approvedExecutable = @"C:\Approved\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            ResolveExecutableResult = () =>
            {
                cancellation.Cancel();
                return null;
            }
        };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.DeliverAsync("Do not copy", sendEnter: false, allowHostApplicationControl: true, cancellation.Token));

        Assert.Empty(platform.ClipboardWrites);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ManagedDeliveryProtectsTheClipboardUntilItCompletesOrCancels(bool cancelFirst)
    {
        using var injector = new FakeInputInjector();
        using var cancellation = new CancellationTokenSource();
        var pendingWindow = new TaskCompletionSource<nint?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var approvedExecutable = @"C:\Tools\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable) { RunningWindow = (nint)1, PendingWindow = pendingWindow.Task };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var first = service.DeliverAsync("First request", sendEnter: false, allowHostApplicationControl: true, cancellation.Token);
        Assert.False(first.IsCompleted);
        var overlappingManaged = await service.DeliverAsync("Second managed request", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None)
            .WaitAsync(TimeSpan.FromSeconds(5));
        settings = settings with { Mode = TextDestinationMode.Clipboard };
        var overlappingClipboard = await service.DeliverAsync("Clipboard request", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

        Assert.Equal("VAIR-TEXT-DELIVERY-FAILED", overlappingManaged.Code);
        Assert.Equal("VAIR-TEXT-DELIVERY-FAILED", overlappingClipboard.Code);
        Assert.Empty(platform.ClipboardWrites);

        settings = settings with { Mode = TextDestinationMode.Focused };
        Assert.True((await service.DeliverAsync("Focused request", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None)).Succeeded);
        if (cancelFirst)
        {
            await cancellation.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);
        }
        else
        {
            pendingWindow.SetResult((nint)1);
            Assert.True((await first).Succeeded);
        }

        settings = settings with { Mode = TextDestinationMode.Clipboard };
        var retried = await service.DeliverAsync("Clipboard retry", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

        Assert.True(retried.Succeeded);
        Assert.Equal(cancelFirst ? ["Clipboard retry"] : new[] { "First request", "Clipboard retry" }, platform.ClipboardWrites);
    }
}
