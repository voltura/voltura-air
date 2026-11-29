namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class TextDestinationServiceTests
{
    [Fact]
    public async Task CustomDestinationFindsAndStartsTheApprovedExecutable()
    {
        using var injector = new FakeInputInjector();
        var approvedExecutable = @"C:\Tools\Writer.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable);
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Hello", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

        Assert.True(result.Succeeded);
        Assert.Equal([approvedExecutable], platform.FindRunningWindowExecutables);
        Assert.Equal([true], platform.FindRunningWindowExactPathRequests);
        Assert.Equal([(approvedExecutable, "")], platform.Starts);
        Assert.Contains("SpecialKey:N:", injector.Events);
        Assert.Contains("SpecialKey:V:Control", injector.Events);
    }

    [Fact]
    public async Task ManagedDestinationCannotInjectIntoTheHostApplicationWhenDeviceControlIsBlocked()
    {
        using var injector = new FakeInputInjector();
        var approvedExecutable = @"C:\Tools\VolturaAir.exe";
        var platform = new FakeTextDestinationPlatform(approvedExecutable)
        {
            HostApplicationWindow = true,
            IsForegroundResult = false,
            RunningWindow = (nint)1
        };
        var settings = new TextDestinationSettings(
            TextDestinationMode.Managed,
            TextDestinationPreset.Custom,
            new() { [TextDestinationPreset.Custom] = approvedExecutable });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync(
            "Do not inject",
            sendEnter: true,
            allowHostApplicationControl: false,
            CancellationToken.None);

        Assert.False(result.Succeeded);
        Assert.Equal("VAIR-TEXT-HOST-MANAGED", result.Code);
        Assert.Empty(injector.Events);
        Assert.Empty(platform.ClipboardWrites);
        Assert.Equal(0, platform.ActivateCalls);
    }

    [Fact]
    public async Task StartedWordDraftDoesNotRequireClipboardAccess()
    {
        using var injector = new FakeInputInjector();
        var platform = new FakeTextDestinationPlatform(@"C:\Office\WINWORD.EXE") { ClipboardAvailable = false };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Word, null);
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);
        string? draftPath = null;
        try
        {
            var result = await service.DeliverAsync("Important number", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

            Assert.True(result.Succeeded);
            Assert.Empty(platform.ClipboardWrites);
            draftPath = platform.Starts.Single().Arguments.Trim('"');
            Assert.True(File.Exists(draftPath));
        }
        finally
        {
            if (draftPath is not null) File.Delete(draftPath);
        }
    }

    [Fact]
    public async Task NotepadPlusPlusAlwaysOpensAGeneratedDraftInsteadOfSendingNewItemOrPasteShortcuts()
    {
        using var injector = new FakeInputInjector();
        var platform = new FakeTextDestinationPlatform(@"C:\Tools\notepad++.exe") { ClipboardAvailable = false, RunningWindow = (nint)42 };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.NotepadPlusPlus, null);
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);
        string? draftPath = null;
        try
        {
            var result = await service.DeliverAsync("Important number", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

            Assert.True(result.Succeeded);
            Assert.Equal("pasted", result.Kind);
            Assert.Empty(platform.ClipboardWrites);
            draftPath = platform.Starts.Single().Arguments.Trim('"');
            Assert.Contains("Important number", File.ReadAllText(draftPath));
            Assert.DoesNotContain(injector.Events, value => value.StartsWith("SpecialKey:N", StringComparison.Ordinal));
            Assert.DoesNotContain(injector.Events, value => value.StartsWith("SpecialKey:V", StringComparison.Ordinal));
        }
        finally
        {
            if (draftPath is not null) File.Delete(draftPath);
        }
    }

    [Fact]
    public async Task NotepadAlwaysOpensAGeneratedDraftInsteadOfChangingAnExistingTab()
    {
        using var injector = new FakeInputInjector();
        var platform = new FakeTextDestinationPlatform("notepad.exe") { ClipboardAvailable = false, RunningWindow = (nint)42 };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Notepad, null);
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);
        string? draftPath = null;
        try
        {
            var result = await service.DeliverAsync("Important number", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

            Assert.True(result.Succeeded);
            Assert.Equal("Text was added to a new Notepad document.", result.Message);
            Assert.Empty(platform.ClipboardWrites);
            draftPath = platform.Starts.Single().Arguments.Trim('"');
            Assert.Contains("Important number", File.ReadAllText(draftPath));
            Assert.DoesNotContain(injector.Events, value => value.StartsWith("SpecialKey:N", StringComparison.Ordinal));
            Assert.DoesNotContain(injector.Events, value => value.StartsWith("SpecialKey:V", StringComparison.Ordinal));
        }
        finally
        {
            if (draftPath is not null) File.Delete(draftPath);
        }
    }

    [Fact]
    public async Task ClipboardDestinationDoesNotStartOrTargetAnApplication()
    {
        using var injector = new FakeInputInjector();
        var platform = new FakeTextDestinationPlatform(@"C:\Tools\Writer.exe");
        var settings = new TextDestinationSettings(TextDestinationMode.Clipboard, TextDestinationPreset.Notepad, null);
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Clipboard only", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

        Assert.True(result.Succeeded);
        Assert.Equal("clipboard", result.Kind);
        Assert.Equal(["Clipboard only"], platform.ClipboardWrites);
        Assert.Empty(platform.Starts);
        Assert.Empty(injector.Events);
    }

    [Fact]
    public async Task UnconfirmedManagedWindowFallsBackToClipboardWithoutInjectingKeys()
    {
        using var injector = new FakeInputInjector();
        var platform = new FakeTextDestinationPlatform(@"C:\Tools\Writer.exe") { IsForegroundResult = false };
        var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = @"C:\Tools\Writer.exe" });
        var service = new TextDestinationService(new InputDispatcher(injector), platform, () => settings);

        var result = await service.DeliverAsync("Clipboard fallback", sendEnter: false, allowHostApplicationControl: true, CancellationToken.None);

        Assert.True(result.Succeeded);
        Assert.Equal("clipboard", result.Kind);
        Assert.Equal(["Clipboard fallback"], platform.ClipboardWrites);
        Assert.Empty(injector.Events);
    }

    [Fact]
    public void MissingExecutableDoesNotResetSavedManagedDestinationToFocusedDelivery()
    {
        using var scope = HostSettingsRegistry.BeginIsolatedScope();
        string missingExecutable = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.exe");
        using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(HostSettingsRegistry.SettingsKeyPath, writable: true)!)
        {
            var persisted = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.Custom, new() { [TextDestinationPreset.Custom] = missingExecutable });
            key.SetValue("TextDestination", System.Text.Json.JsonSerializer.Serialize(persisted));
        }

        var settings = AppTextDestinationSettings.Load();

        Assert.Equal(TextDestinationMode.Managed, settings.Mode);
        Assert.Equal(missingExecutable, AppTextDestinationSettings.GetExecutableOverride(settings, TextDestinationPreset.Custom));
        Assert.Null(new WindowsTextDestinationPlatform().ResolveExecutable(TextDestinationProfile.For(TextDestinationPreset.Custom), missingExecutable));
    }

    [Fact]
    public void RejectsExecutableOverridesForNonExecutableDestinations()
    {
        var executable = Path.GetTempFileName() + ".exe";
        File.Move(Path.ChangeExtension(executable, null), executable);
        try
        {
            var settings = new TextDestinationSettings(TextDestinationMode.Managed, TextDestinationPreset.DefaultMail, new() { [TextDestinationPreset.DefaultMail] = executable });

            Assert.False(AppTextDestinationSettings.TryValidate(settings, out var error));
            Assert.Equal("Each executable override must be an existing absolute .exe file.", error);
        }
        finally
        {
            File.Delete(executable);
        }
    }

    [Theory]
    [InlineData("WRITER", @"C:\Tools\writer.exe")]
    [InlineData("notepad", "notepad.exe")]
    public void MatchesExecutableNameUsesTheResolvedExecutable(string processName, string executable)
    {
        Assert.True(WindowsTextDestinationPlatform.MatchesExecutableName(processName, executable));
    }

    [Theory]
    [InlineData(@"C:\Approved\WRITER.EXE", true)]
    [InlineData(@"c:\Approved\tools\..\Writer.exe", true)]
    [InlineData(@"C:\Other\Writer.exe", false)]
    [InlineData("Writer.exe", false)]
    [InlineData(null, false)]
    public void ExactExecutableMatchUsesTheFullNormalizedWindowsPath(string? runningPath, bool expected)
    {
        Assert.Equal(expected, WindowsTextDestinationPlatform.MatchesExecutablePath(runningPath, @"C:\Approved\Writer.exe"));
    }

}
