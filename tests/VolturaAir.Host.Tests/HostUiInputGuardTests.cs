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
    [InlineData("""{ "key": "ArrowDown", "modifiers": ["Win"] }""", true)]
    [InlineData("""{ "key": "arrowdown", "modifiers": ["win"] }""", true)]
    [InlineData("""{ "key": "ArrowDown", "modifiers": ["Win", "Shift"] }""", false)]
    [InlineData("""{ "key": "ArrowDown", "modifiers": ["Control"] }""", false)]
    [InlineData("""{ "key": "D", "modifiers": ["Win"] }""", false)]
    public void MinimizeWindowShortcutRequiresOnlyWinArrowDown(string json, bool expected)
    {
        using var document = JsonDocument.Parse(json);

        Assert.Equal(expected, HostUiInputGuard.IsMinimizeWindowShortcut(document.RootElement));
    }

    [Theory]
    [InlineData("""{ "key": "D", "modifiers": ["Win"] }""", true)]
    [InlineData("""{ "key": "d", "modifiers": ["win"] }""", true)]
    [InlineData("""{ "key": "D", "modifiers": ["Win", "Shift"] }""", false)]
    [InlineData("""{ "key": "D", "modifiers": [] }""", false)]
    [InlineData("""{ "key": "ArrowDown", "modifiers": ["Win"] }""", false)]
    public void ShowDesktopShortcutRequiresOnlyWinD(string json, bool expected)
    {
        using var document = JsonDocument.Parse(json);

        Assert.Equal(expected, HostUiInputGuard.IsShowDesktopShortcut(document.RootElement));
    }

}
