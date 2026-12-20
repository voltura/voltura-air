using VolturaAir.Host;
using System.Text.Json;

namespace VolturaAir.Host.Tests;

public sealed class HostUiInputGuardTests
{
    [Fact]
    public void WindowChromeMessageImportsBindWithoutSendingToARealWindow()
    {
        nint invalidWindow = new(-42);
        Assert.Equal(nint.Zero, HostUiInputGuard.SendMessage(invalidWindow, 0, nint.Zero, nint.Zero));
        Assert.False(HostUiInputGuard.PostMessage(invalidWindow, 0, nint.Zero, nint.Zero));
        Assert.False(WindowNativeMethods.SendNotifyMessage(invalidWindow, 0, nint.Zero, nint.Zero));
    }

    [Theory]
    [InlineData(1, false)]
    [InlineData(2, false)]
    [InlineData(8, true)]
    [InlineData(9, true)]
    [InlineData(20, true)]
    public void WindowCommandHitTestAllowsCaptionButtonsOnly(int hitTest, bool expected)
    {
        Assert.Equal(expected, HostUiInputGuard.IsWindowCommandHitTest(hitTest));
    }

    [Fact]
    public void QueuedChromeCommandRequiresTheOriginalWindowPlacementAndDispatcherThread()
    {
        var queued = new WindowChromePlacement(2, 0, 0, 800, 600, false);
        Assert.True(queued.Matches(queued, 2));
        Assert.False(queued.Matches(queued with { Left = 20 }, 2));
        Assert.False(queued.Matches(queued with { Bottom = 800 }, 2));
        Assert.False(queued.Matches(queued with { Maximized = true }, 2));
        Assert.False(queued.Matches(queued with { ThreadId = 3 }, 2));
        Assert.False(queued.Matches(queued, 3));
    }

    [Theory]
    [InlineData("""{ "type": "keyboard.special", "key": "ArrowDown", "modifiers": ["Win"] }""", true)]
    [InlineData("""{ "type": "keyboard.special", "key": "arrowdown", "modifiers": ["win"] }""", true)]
    [InlineData("""{ "type": "keyboard.special", "key": "ArrowDown", "modifiers": ["Win", "Shift"] }""", false)]
    [InlineData("""{ "type": "keyboard.special", "key": "ArrowDown", "modifiers": ["Control"] }""", false)]
    [InlineData("""{ "type": "keyboard.special", "key": "D", "modifiers": ["Win"] }""", false)]
    public void MinimizeWindowShortcutRequiresOnlyWinArrowDown(string json, bool expected)
    {
        using var document = JsonDocument.Parse(json);

        Assert.True(ClientMessageValidator.TryDecodeInputMessage(document.RootElement, "keyboard.special", out var command));
        Assert.Equal(expected, HostUiInputGuard.IsMinimizeWindowShortcut(command));
    }

    [Theory]
    [InlineData("""{ "type": "keyboard.special", "key": "D", "modifiers": ["Win"] }""", true)]
    [InlineData("""{ "type": "keyboard.special", "key": "d", "modifiers": ["win"] }""", true)]
    [InlineData("""{ "type": "keyboard.special", "key": "D", "modifiers": ["Win", "Shift"] }""", false)]
    [InlineData("""{ "type": "keyboard.special", "key": "D" }""", false)]
    [InlineData("""{ "type": "keyboard.special", "key": "ArrowDown", "modifiers": ["Win"] }""", false)]
    public void ShowDesktopShortcutRequiresOnlyWinD(string json, bool expected)
    {
        using var document = JsonDocument.Parse(json);

        Assert.True(ClientMessageValidator.TryDecodeInputMessage(document.RootElement, "keyboard.special", out var command));
        Assert.Equal(expected, HostUiInputGuard.IsShowDesktopShortcut(command));
    }

    [Fact]
    public void ShortcutDetectionRejectsUnrelatedCommandsEvenWithMatchingKeyData()
    {
        var command = new ValidatedInputCommand(InputCommandKind.KeyboardText, null, Key: "D", ModifierValues: ["Win"]);
        Assert.False(HostUiInputGuard.IsShowDesktopShortcut(command));
        Assert.False(HostUiInputGuard.IsMinimizeWindowShortcut(command with { Key = "ArrowDown" }));
    }
}
