namespace VolturaAir.Host;

public sealed record TextDeliveryResult(bool Succeeded, string Kind, string? Code, string Message);
public sealed record TextDestinationMetadata(string Mode, string DisplayName, bool Available);
public sealed record TextDestinationProfile(
    string DisplayName,
    string[] ExecutableNames,
    string StartArguments,
    string NewItemKey,
    IReadOnlyList<string> NewItemModifiers,
    bool CreateNewItemAfterStart = false,
    int StartupNewItemDelayMilliseconds = 0,
    string? StartupNewItemKey = null,
    bool SupportsStartedCompose = true)
{
    public static TextDestinationProfile For(TextDestinationPreset preset) => preset switch
    {
        TextDestinationPreset.Notepad => new("Windows Notepad", ["notepad.exe"], "", "N", ["Control"]),
        TextDestinationPreset.NotepadPlusPlus => new("Notepad++", ["notepad++.exe"], "-nosession", "N", ["Control"]),
        TextDestinationPreset.Word => new("Microsoft Word", ["winword.exe"], "", "N", ["Control"], SupportsStartedCompose: false),
        TextDestinationPreset.VisualStudioCode => new("Visual Studio Code", ["code.exe"], "--new-window", "N", ["Control"], CreateNewItemAfterStart: true, StartupNewItemDelayMilliseconds: 2000),
        TextDestinationPreset.Excel => new("Microsoft Excel", ["excel.exe"], "", "N", ["Control"], SupportsStartedCompose: false),
        TextDestinationPreset.DefaultTextFile => new("Default text-file app", [], "", "", []),
        TextDestinationPreset.DefaultMail => new("Default email client", [], "", "", []),
        TextDestinationPreset.Outlook => new("Outlook compose", ["outlook.exe"], "/c ipm.note", "M", ["Control", "Shift"]),
        TextDestinationPreset.Custom => new("Custom executable", [], "", "N", ["Control"], CreateNewItemAfterStart: true, StartupNewItemDelayMilliseconds: 1000),
        _ => throw new ArgumentOutOfRangeException(nameof(preset))
    };
}

public interface ITextDestinationService
{
    TextDestinationMetadata GetMetadata();
    Task<TextDeliveryResult> DeliverAsync(
        string text,
        bool sendEnter,
        bool allowHostApplicationControl,
        CancellationToken cancellationToken);
}

internal sealed class FocusedTextDestinationService(InputDispatcher inputDispatcher) : ITextDestinationService
{
    public TextDestinationMetadata GetMetadata() => new("focused", "Currently focused application", true);
    public Task<TextDeliveryResult> DeliverAsync(
        string text,
        bool sendEnter,
        bool allowHostApplicationControl,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var outcome = inputDispatcher.TransferText(text, sendEnter, allowHostApplicationControl);
        return Task.FromResult(outcome == InputDispatchOutcome.Blocked
            ? new TextDeliveryResult(false, "typed", "VAIR-TEXT-HOST-FOCUSED", "Text was not sent because the Voltura Air host window has focus. Select the destination application and try again.")
            : new TextDeliveryResult(true, "typed", null, "Text sent successfully."));
    }
}

public sealed class TextDestinationService(InputDispatcher inputDispatcher, ITextDestinationPlatform? platform = null, Func<TextDestinationSettings>? loadSettings = null) : ITextDestinationService
{
    private static readonly TimeSpan ActivationTimeout = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan StartupTimeout = TimeSpan.FromSeconds(8);
    private readonly InputDispatcher _inputDispatcher = inputDispatcher;
    private readonly ITextDestinationPlatform _platform = platform ?? new WindowsTextDestinationPlatform();
    private readonly Func<TextDestinationSettings> _loadSettings = loadSettings ?? AppTextDestinationSettings.Load;
    private int _clipboardDeliveryInProgress;

    public TextDestinationMetadata GetMetadata()
    {
        var settings = _loadSettings();
        return settings.Mode switch
        {
            TextDestinationMode.Clipboard => new("clipboard", "Windows clipboard", true),
            TextDestinationMode.Managed when settings.Preset == TextDestinationPreset.DefaultTextFile => new("configured", "Default text-file app", true),
            TextDestinationMode.Managed when settings.Preset == TextDestinationPreset.DefaultMail => new("configured", "Default email client", true),
            TextDestinationMode.Managed => new("configured", TextDestinationProfile.For(settings.Preset).DisplayName, _platform.ResolveExecutable(TextDestinationProfile.For(settings.Preset), AppTextDestinationSettings.GetExecutableOverride(settings, settings.Preset)) is not null),
            _ => new("focused", "Currently focused application", true)
        };
    }

    public async Task<TextDeliveryResult> DeliverAsync(
        string text,
        bool sendEnter,
        bool allowHostApplicationControl,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var settings = _loadSettings();
        if (settings.Mode == TextDestinationMode.Focused)
        {
            var outcome = _inputDispatcher.TransferText(text, sendEnter, allowHostApplicationControl);
            return outcome == InputDispatchOutcome.Blocked
                ? new(false, "typed", "VAIR-TEXT-HOST-FOCUSED", "Text was not sent because the Voltura Air host window has focus. Select the destination application and try again.")
                : new(true, "typed", null, "Text sent successfully.");
        }

        if (settings.Mode == TextDestinationMode.Clipboard)
            return CopyToClipboard(text, "Text copied to the Windows clipboard.", cancellationToken);

        if (settings.Preset == TextDestinationPreset.DefaultTextFile)
        {
            try
            {
                var path = PlainTextDraft.Create(text, sendEnter);
                return PlainTextDraft.TryOpen(path)
                    ? new(true, "pasted", null, "Text was added to a new text file.")
                    : CopyToClipboard(text, "Windows could not open the new text file. Text was copied to the Windows clipboard.", cancellationToken);
            }
            catch (IOException)
            {
                return CopyToClipboard(text, "Windows could not prepare a new text file. Text was copied to the Windows clipboard.", cancellationToken);
            }
        }

        if (settings.Preset == TextDestinationPreset.DefaultMail)
        {
            return DefaultMailCompose.TryCreate(text, sendEnter)
                ? new(true, "pasted", null, "Text was added to a new message in the default email client.")
                : CopyToClipboard(text, "The default email client could not create a message body. Text was copied to the Windows clipboard.", cancellationToken);
        }

        if (settings.Preset == TextDestinationPreset.Outlook)
        {
            return OutlookCompose.TryCreate(text, sendEnter)
                ? new(true, "pasted", null, "Text was added to a new Outlook message body.")
                : CopyToClipboard(text, "Outlook could not create a message body. Text was copied to the Windows clipboard.", cancellationToken);
        }

        if (!TryBeginClipboardDelivery())
            return ClipboardDeliveryBusy();

        try
        {
            return await DeliverManagedAsync(settings, text, sendEnter, allowHostApplicationControl, cancellationToken);
        }
        finally
        {
            Volatile.Write(ref _clipboardDeliveryInProgress, 0);
        }
    }

    private async Task<TextDeliveryResult> DeliverManagedAsync(
        TextDestinationSettings settings,
        string text,
        bool sendEnter,
        bool allowHostApplicationControl,
        CancellationToken cancellationToken)
    {
        var profile = TextDestinationProfile.For(settings.Preset);
        var executableOverride = AppTextDestinationSettings.GetExecutableOverride(settings, settings.Preset);
        var executable = _platform.ResolveExecutable(profile, executableOverride);
        if (executable is null)
            return ClipboardFallback(text, $"{profile.DisplayName} is not available. Text was copied to the Windows clipboard.", cancellationToken);

        var requireExactPath = executableOverride is not null;
        var window = _platform.FindRunningWindow(executable, requireExactPath);
        if (!allowHostApplicationControl && window is { } runningWindow && _platform.IsHostApplicationWindow(runningWindow))
            return ManagedHostApplicationBlocked();

        var useNewItemShortcut = window is not null;
        var timeout = window is null ? StartupTimeout : ActivationTimeout;
        var startedWithPreparedDraft = false;
        var prepareDraft = settings.Preset is TextDestinationPreset.Notepad or TextDestinationPreset.NotepadPlusPlus ||
            (window is null && settings.Preset is TextDestinationPreset.Excel or TextDestinationPreset.Word);
        if (window is null || prepareDraft)
        {
            var startArguments = profile.StartArguments;
            if (prepareDraft)
            {
                try
                {
                    startArguments = QuoteArgument(settings.Preset switch
                    {
                        TextDestinationPreset.Excel => ExcelDraftWorkbook.Create(text, sendEnter),
                        TextDestinationPreset.Word => WordDraftDocument.Create(text, sendEnter),
                        TextDestinationPreset.Notepad => PlainTextDraft.Create(text, sendEnter),
                        TextDestinationPreset.NotepadPlusPlus => PlainTextDraft.Create(text, sendEnter),
                        _ => throw new InvalidOperationException("Unsupported text destination preset.")
                    });
                    startedWithPreparedDraft = true;
                }
                catch (IOException)
                {
                    return ClipboardFallback(text, $"{profile.DisplayName} could not prepare a new document. Text was copied to the Windows clipboard.", cancellationToken);
                }
            }

            cancellationToken.ThrowIfCancellationRequested();
            if (!_platform.Start(executable, startArguments))
                return ClipboardFallback(text, $"{profile.DisplayName} could not be started. Text was copied to the Windows clipboard.", cancellationToken);
        }

        window = await _platform.WaitForWindowAsync(executable, requireExactPath, timeout, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        var manualPasteMessage = $"Text was copied to the Windows clipboard. Paste it into {profile.DisplayName} manually.";
        if (window is not { } targetWindow)
            return ClipboardFallback(text, manualPasteMessage, cancellationToken);
        if (!allowHostApplicationControl && _platform.IsHostApplicationWindow(targetWindow))
            return ManagedHostApplicationBlocked();

        if (_platform.ReadWindowIdentity(targetWindow, executable, requireExactPath) is not { } targetIdentity ||
            _platform.IsElevatedAboveHost(targetWindow) ||
            (!_platform.IsForeground(targetWindow) && !_platform.TryActivate(targetWindow)) ||
            !CanInjectIntoTarget(targetWindow, targetIdentity, executable, requireExactPath))
            return ClipboardFallback(text, manualPasteMessage, cancellationToken);

        if (!useNewItemShortcut && !startedWithPreparedDraft && !profile.SupportsStartedCompose)
            return ClipboardFallback(text, $"{profile.DisplayName} was started. Text was copied to the Windows clipboard; create a new document, then paste manually.", cancellationToken);

        if (startedWithPreparedDraft)
            return new(true, "pasted", null, settings.Preset switch
            {
                TextDestinationPreset.Excel => "Text was added to cell A1 in a new Excel workbook.",
                TextDestinationPreset.Word => "Text was added to a new Word document.",
                TextDestinationPreset.Notepad => "Text was added to a new Notepad document.",
                TextDestinationPreset.NotepadPlusPlus => "Text was added to a new Notepad++ document.",
                _ => throw new InvalidOperationException("Unsupported text destination preset.")
            });

        await Task.Delay(150, cancellationToken);
        var needsNewItemShortcut = useNewItemShortcut || profile.CreateNewItemAfterStart;
        if (needsNewItemShortcut)
        {
            if (!useNewItemShortcut && profile.StartupNewItemDelayMilliseconds > 0)
            {
                await Task.Delay(profile.StartupNewItemDelayMilliseconds, cancellationToken);
            }
            if (!CanInjectIntoTarget(targetWindow, targetIdentity, executable, requireExactPath))
                return ClipboardFallback(text, manualPasteMessage, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (_inputDispatcher.DispatchShortcut(
                    useNewItemShortcut ? profile.NewItemKey : profile.StartupNewItemKey ?? profile.NewItemKey,
                    useNewItemShortcut ? profile.NewItemModifiers : [],
                    allowHostApplicationControl) == InputDispatchOutcome.Blocked)
                return ManagedHostApplicationBlocked();
            await Task.Delay(100, cancellationToken);
        }
        if (!CanInjectIntoTarget(targetWindow, targetIdentity, executable, requireExactPath))
            return ClipboardFallback(text, manualPasteMessage, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (!_platform.TrySetClipboardText(text))
            return ClipboardFailure();
        if (!CanInjectIntoTarget(targetWindow, targetIdentity, executable, requireExactPath) || cancellationToken.IsCancellationRequested)
            return new(true, "clipboard", null, manualPasteMessage);
        if (_inputDispatcher.DispatchShortcut("V", ["Control"], allowHostApplicationControl) == InputDispatchOutcome.Blocked)
            return ManagedHostApplicationBlocked();
        if (sendEnter &&
            (!CanInjectIntoTarget(targetWindow, targetIdentity, executable, requireExactPath) || cancellationToken.IsCancellationRequested ||
             _inputDispatcher.DispatchShortcut("Enter", [], allowHostApplicationControl) == InputDispatchOutcome.Blocked))
        {
            return new(false, "pasted", "VAIR-TEXT-DELIVERY-FAILED", "The paste shortcut was sent. Select the destination and press Enter manually.");
        }
        return new(true, "pasted", null, $"Text pasted into {profile.DisplayName}.");
    }

    private bool CanInjectIntoTarget(nint window, TextDestinationWindowIdentity identity, string executable, bool requireExactPath) =>
        _platform.ReadWindowIdentity(window, executable, requireExactPath) == identity &&
        !_platform.IsElevatedAboveHost(window) && _platform.IsForeground(window);

    private bool TryBeginClipboardDelivery() => Interlocked.CompareExchange(ref _clipboardDeliveryInProgress, 1, 0) == 0;

    private TextDeliveryResult CopyToClipboard(string text, string message, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!TryBeginClipboardDelivery())
            return ClipboardDeliveryBusy();

        try
        {
            return ClipboardFallback(text, message, cancellationToken);
        }
        finally
        {
            Volatile.Write(ref _clipboardDeliveryInProgress, 0);
        }
    }

    private TextDeliveryResult ClipboardFallback(string text, string message, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return _platform.TrySetClipboardText(text)
            ? new(true, "clipboard", null, message)
            : ClipboardFailure();
    }

    private static TextDeliveryResult ClipboardDeliveryBusy() => new(false, "clipboard", "VAIR-TEXT-DELIVERY-FAILED", "Another text delivery is still in progress. Try again.");

    private static TextDeliveryResult ClipboardFailure() => new(false, "clipboard", "VAIR-TEXT-CLIPBOARD-FAILED", "Windows could not copy the text to the clipboard. Try again.");

    private static TextDeliveryResult ManagedHostApplicationBlocked() => new(
        false,
        "pasted",
        "VAIR-TEXT-HOST-MANAGED",
        "Text was not sent because the configured destination is Voltura Air. Choose another destination and try again.");

    private static string QuoteArgument(string value) => $"\"{value.Replace("\"", string.Empty, StringComparison.Ordinal)}\"";
}
