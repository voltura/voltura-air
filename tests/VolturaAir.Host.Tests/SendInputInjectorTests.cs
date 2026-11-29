using VolturaAir.Host;
using System.Globalization;

namespace VolturaAir.Host.Tests;

public sealed class SendInputInjectorTests
{
    [Fact]
    public void InputFailureDiagnosticsRetainCountsWithoutDetailsFromTheCommand()
    {
        const string detail = "private command data";
        var nativeFailure = new InputDispatchException(detail, "keyboard.special", 4, 2, 5);
        string nativeLog = InputDispatchDiagnostics.Format("keyboard.special", nativeFailure);
        string unexpectedLog = InputDispatchDiagnostics.Format("keyboard.text", new ArgumentException(detail));

        Assert.Contains("requested=4, accepted=2, win32=5", nativeLog, StringComparison.Ordinal);
        Assert.DoesNotContain(detail, nativeLog, StringComparison.Ordinal);
        Assert.Contains("exception=ArgumentException", unexpectedLog, StringComparison.Ordinal);
        Assert.DoesNotContain(detail, unexpectedLog, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("screen.pointer.move", false)]
    [InlineData("screen.pointer.wheel", false)]
    [InlineData("screen.pointer.button", true)]
    [InlineData("screen.view.ice.candidate", false)]
    [InlineData("apps.preview.ice", false)]
    public void CommandLoggingSkipsControlTrafficThatDoesNotRepresentAUserAction(string messageType, bool expected)
    {
        Assert.Equal(expected, HostCommandLog.ShouldRecord(messageType));
    }

    [Fact]
    public void SpecialKeySendsAltTabChordAsOneAtomicBatch()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.SpecialKey("Tab", new[] { "Alt" });

        var batch = Assert.Single(native.Batches);
        Assert.Equal(
            new[] { "12:down", "09:down", "09:up", "12:up" },
            batch.Select(DescribeKeyboardInput));
    }

    [Fact]
    public void SpecialKeyMapsInsertToTheWindowsVirtualKey()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.SpecialKey("Insert", []);

        var batch = Assert.Single(native.Batches);
        Assert.Equal(
            ["2D:down", "2D:up"],
            batch.Select(DescribeKeyboardInput));
    }

    [Fact]
    public void SpecialKeyMapsKodiContextMenuToTheWindowsVirtualKey()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.SpecialKey("ContextMenu", []);

        var batch = Assert.Single(native.Batches);
        Assert.Equal(
            ["5D:down", "5D:up"],
            batch.Select(DescribeKeyboardInput));
    }

    [Fact]
    public void ActivityPulseSendsOnlyF15KeyUp()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        var result = ((IActivityPulseSender)injector).TrySendActivityPulse();

        Assert.Equal(ActivityPulseDispatchResult.Sent, result);
        var input = Assert.Single(Assert.Single(native.Batches));
        Assert.Equal(1u, input.Type);
        Assert.Equal(0x7E, input.Data.Keyboard.VirtualKey);
        Assert.Equal(0, input.Data.Keyboard.ScanCode);
        Assert.Equal(0x0002u, input.Data.Keyboard.Flags);
    }

    [Fact]
    public void ActivityPulsePreservesNativeRejectionWithoutSendingCleanupInput()
    {
        var native = new RecordingSendInputNative { AcceptedCounts = new Queue<uint>([0u]) };
        using var injector = new SendInputInjector(native);

        var failure = Assert.Throws<InputDispatchException>(
            () => ((IActivityPulseSender)injector).TrySendActivityPulse());

        Assert.Equal("activity.simulation", failure.Operation);
        Assert.Equal(1, failure.RequestedCount);
        Assert.Equal(0, failure.AcceptedCount);
        Assert.False(failure.CleanupAttempted);
        _ = Assert.Single(native.Batches);
    }

    [Fact]
    public async Task ActivityPulseSkipsWithoutCallingNativeWhileRemoteInputOwnsGate()
    {
        var native = new BlockingRemoteSendInputNative();
        using var injector = new SendInputInjector(native);
        var remote = Task.Run(() => injector.MoveMouse(1, 2));
        Assert.True(native.RemoteEntered.Wait(TimeSpan.FromSeconds(2)));

        var result = ((IActivityPulseSender)injector).TrySendActivityPulse();

        Assert.Equal(ActivityPulseDispatchResult.Busy, result);
        Assert.Equal(1, native.CallCount);
        native.ReleaseRemote.Set();
        await remote.WaitAsync(TimeSpan.FromSeconds(2));
    }

    [Fact]
    public async Task BlockedActivityNativeCallDoesNotBlockRemoteInputGate()
    {
        var native = new BlockingActivitySendInputNative();
        using var injector = new SendInputInjector(native);
        var activity = Task.Run(() => ((IActivityPulseSender)injector).TrySendActivityPulse());
        Assert.True(native.ActivityEntered.Wait(TimeSpan.FromSeconds(2)));

        var remote = Task.Run(() => injector.MoveMouse(3, 4));

        await remote.WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal(1, native.RemoteCallCount);
        native.ReleaseActivity.Set();
        Assert.Equal(ActivityPulseDispatchResult.Sent, await activity.WaitAsync(TimeSpan.FromSeconds(2)));
    }

    [Theory]
    [InlineData(".", "BE")]
    [InlineData(",", "BC")]
    [InlineData(";", "BA")]
    public void SpecialKeyMapsCommonPunctuation(
        string key,
        string expectedVirtualKey)
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.SpecialKey(key, []);

        var batch = Assert.Single(native.Batches);
        Assert.Equal(
            [$"{expectedVirtualKey}:down", $"{expectedVirtualKey}:up"],
            batch.Select(DescribeKeyboardInput));
    }

    [Theory]
    [InlineData("Numpad0", "60")]
    [InlineData("Numpad1", "61")]
    [InlineData("Numpad2", "62")]
    [InlineData("Numpad3", "63")]
    [InlineData("Numpad4", "64")]
    [InlineData("Numpad5", "65")]
    [InlineData("Numpad6", "66")]
    [InlineData("Numpad7", "67")]
    [InlineData("Numpad8", "68")]
    [InlineData("Numpad9", "69")]
    [InlineData("NumpadMultiply", "6A")]
    [InlineData("NumpadAdd", "6B")]
    [InlineData("NumpadSubtract", "6D")]
    [InlineData("NumpadDecimal", "6E")]
    [InlineData("NumpadDivide", "6F")]
    public void SpecialKeyMapsNumpadKeys(string key, string expectedVirtualKey)
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.SpecialKey(key, []);

        var batch = Assert.Single(native.Batches);
        Assert.Equal(
            [$"{expectedVirtualKey}:down", $"{expectedVirtualKey}:up"],
            batch.Select(DescribeKeyboardInput));
    }

    [Theory]
    [InlineData("NotAKey")]
    [InlineData("?")]
    [InlineData("å")]
    public void SpecialKeyRejectsUnknownKeyInsteadOfReportingAFalseSuccess(string key)
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        _ = Assert.Throws<ArgumentException>(() => injector.SpecialKey(key, []));
        Assert.Empty(native.Batches);
    }

    [Theory]
    [InlineData(0u)]
    [InlineData(2u, "12:up", "10:up")]
    [InlineData(3u, "09:up", "12:up", "10:up")]
    [InlineData(4u, "12:up", "10:up")]
    [InlineData(5u, "10:up")]
    public void PartialSpecialKeySendReleasesOnlyKeysStillPressed(uint accepted, params string[] releases)
    {
        var native = new RecordingSendInputNative { AcceptedCounts = new Queue<uint>([accepted]) };
        using var injector = new SendInputInjector(native);

        var failure = Assert.Throws<InputDispatchException>(() => injector.SpecialKey("Tab", new[] { "Shift", "Alt" }));

        Assert.Equal("keyboard.special", failure.Operation);
        Assert.Equal(6, failure.RequestedCount);
        Assert.Equal((int)accepted, failure.AcceptedCount);
        Assert.Equal(accepted > 0, failure.CleanupAttempted);
        Assert.Equal(accepted > 0, failure.CleanupSucceeded);
        Assert.Equal(
            releases,
            native.Batches.Skip(1).SelectMany(batch => batch).Select(DescribeKeyboardInput));
    }

    [Theory]
    [InlineData("Win", "Windows", "5B:down", "5B:up")]
    [InlineData("A", "Ctrl", "11:down", "41:down", "41:up", "11:up")]
    public void ChordSendsEachKeyOnceEvenWhenModifierAliasesRepeat(string key, string alias, params string[] expected)
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.SpecialKey(key, [alias, key == "Win" ? "Meta" : "Control"]);

        Assert.Equal(expected, Assert.Single(native.Batches).Select(DescribeKeyboardInput));
    }

    [Fact]
    public void TextInjectionUsesBoundedNativeBatches()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.TypeText(new string('a', 65));

        Assert.Equal(2, native.Batches.Count);
        Assert.Equal(128, native.Batches[0].Length);
        Assert.Equal(2, native.Batches[1].Length);
        Assert.All(native.Batches.SelectMany(batch => batch), input => Assert.Equal('a', input.Data.Keyboard.ScanCode));
    }

    [Fact]
    public void PartialTextBatchReleasesUnmatchedUnicodeKeyAndPreservesFailure()
    {
        var native = new RecordingSendInputNative { AcceptedCounts = new Queue<uint>([3u, 1u]) };
        using var injector = new SendInputInjector(native);

        var failure = Assert.Throws<InputDispatchException>(() => injector.TypeText("ab"));

        Assert.Equal("keyboard.text", failure.Operation);
        Assert.Equal(4, failure.RequestedCount);
        Assert.Equal(3, failure.AcceptedCount);
        Assert.True(failure.CleanupAttempted);
        Assert.True(failure.CleanupSucceeded);
        Assert.Equal(2, native.Batches.Count);
        var cleanup = Assert.Single(native.Batches[1]);
        Assert.Equal('b', cleanup.Data.Keyboard.ScanCode);
        Assert.Equal(0x0006u, cleanup.Data.Keyboard.Flags);
    }

    [Fact]
    public void TextBatchBoundaryKeepsSurrogatePairsTogether()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);
        var text = new string('a', 63) + "😀b";

        injector.TypeText(text);

        Assert.Equal(2, native.Batches.Count);
        Assert.Equal(126, native.Batches[0].Length);
        Assert.Equal(6, native.Batches[1].Length);
        Assert.Equal(text[63], native.Batches[1][0].Data.Keyboard.ScanCode);
        Assert.Equal(text[64], native.Batches[1][2].Data.Keyboard.ScanCode);
    }

    [Fact]
    public void ReusesSingleInputBufferForPointerMovement()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.MoveMouse(1, 2);
        injector.MoveMouse(3, 4);

        Assert.Equal(2, native.ArrayReferences.Count);
        Assert.Same(native.ArrayReferences[0], native.ArrayReferences[1]);
        _ = Assert.Single(native.ArrayReferences[0]);
        Assert.Equal(3, native.Batches[1][0].Data.Mouse.Dx);
        Assert.Equal(4, native.Batches[1][0].Data.Mouse.Dy);
    }

    [Fact]
    public void DirectButtonCombinesVirtualDesktopPositionAndActionAtomically()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.MouseButtonAt(1234, 5678, "left", "down");

        var input = Assert.Single(Assert.Single(native.Batches));
        Assert.Equal(1234, input.Data.Mouse.Dx);
        Assert.Equal(5678, input.Data.Mouse.Dy);
        Assert.Equal(0xC003u, input.Data.Mouse.Flags);
    }

    [Fact]
    public void DirectWheelUsesOneLockedBatchAtTheRequestedPosition()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.ScrollAt(100, 200, 2, -3);

        var batch = Assert.Single(native.Batches);
        Assert.Equal(2, batch.Length);
        Assert.All(batch, input =>
        {
            Assert.Equal(100, input.Data.Mouse.Dx);
            Assert.Equal(200, input.Data.Mouse.Dy);
            Assert.Equal(0xC001u, input.Data.Mouse.Flags & 0xC001u);
        });
    }

    [Fact]
    public void WheelUsesReusableBuffersAndBatchesBothAxes()
    {
        var native = new RecordingSendInputNative();
        using var injector = new SendInputInjector(native);

        injector.Scroll(0, 0);
        injector.ScrollAt(100, 200, 0, -3);
        injector.Scroll(2, 0);
        injector.Scroll(2, -3);
        injector.ScrollAt(101, 201, 2, -3);

        Assert.Equal(4, native.Batches.Count);
        Assert.Same(native.ArrayReferences[0], native.ArrayReferences[1]);
        Assert.Same(native.ArrayReferences[2], native.ArrayReferences[3]);
        Assert.Equal([0x0800u, 0x1000u], native.Batches[2].Select(input => input.Data.Mouse.Flags));
        Assert.Equal([-27, 18], native.Batches[2].Select(input => input.Data.Mouse.MouseData));
    }

    [Theory]
    [InlineData("left", 0x0004u, true)]
    [InlineData("right", 0x0010u, false)]
    public void PartialMouseClickAttemptsToReleaseOnlyItsPressedButton(string button, uint releaseFlag, bool cleanupSucceeds)
    {
        var native = new RecordingSendInputNative { AcceptedCounts = new Queue<uint>([1u, cleanupSucceeds ? 1u : 0u]) };
        using var injector = new SendInputInjector(native);

        var failure = Assert.Throws<InputDispatchException>(() => injector.MouseButton(button, "click"));

        Assert.Equal("mouse.button", failure.Operation);
        Assert.Equal(1, failure.AcceptedCount);
        Assert.True(failure.CleanupAttempted);
        Assert.Equal(cleanupSucceeds, failure.CleanupSucceeded);
        Assert.Equal(releaseFlag, Assert.Single(native.Batches[1]).Data.Mouse.Flags);
    }

    [Theory]
    [InlineData(0u, false)]
    [InlineData(1u, true)]
    [InlineData(2u, false)]
    public void PartialZoomReleasesControlWhenItsDownWasAccepted(uint accepted, bool cleanupSucceeds)
    {
        var native = new RecordingSendInputNative { AcceptedCounts = new Queue<uint>([accepted, cleanupSucceeds ? 1u : 0u]) };
        using var injector = new SendInputInjector(native);

        var failure = Assert.Throws<InputDispatchException>(() => injector.Zoom("in"));

        Assert.Equal("pointer.zoom", failure.Operation);
        Assert.Equal((int)accepted, failure.AcceptedCount);
        Assert.Equal(accepted != 0, failure.CleanupAttempted);
        Assert.Equal(cleanupSucceeds, failure.CleanupSucceeded);
        Assert.Equal(accepted == 0 ? [] : new[] { "11:up" }, native.Batches.Skip(1).SelectMany(batch => batch).Select(DescribeKeyboardInput));
    }

    [Fact]
    public void PartialDirectButtonCleanupRetriesBothReleases()
    {
        var native = new RecordingSendInputNative { AcceptedCounts = new Queue<uint>([1u, 2u]) };
        using var injector = new SendInputInjector(native);

        InputDispatchException failure = Assert.Throws<InputDispatchException>(injector.ReleaseMouseButtons);

        Assert.True(failure.CleanupAttempted);
        Assert.True(failure.CleanupSucceeded);
        Assert.Equal(2, native.Batches.Count);
        Assert.Equal(new[] { 0x0004u, 0x0010u }, native.Batches[1].Select(input => input.Data.Mouse.Flags));
    }

    private static string DescribeKeyboardInput(SendInputInjector.Input input)
    {
        var key = input.Data.Keyboard.VirtualKey.ToString("X2", CultureInfo.InvariantCulture);
        var direction = (input.Data.Keyboard.Flags & 0x0002) == 0 ? "down" : "up";
        return $"{key}:{direction}";
    }

    private sealed class RecordingSendInputNative : ISendInputNative
    {
        public List<SendInputInjector.Input[]> Batches { get; } = new();

        public List<SendInputInjector.Input[]> ArrayReferences { get; } = new();

        public Queue<uint> AcceptedCounts { get; init; } = new();

        public uint Send(SendInputInjector.Input[] inputs, int size, out int win32Error)
        {
            ArrayReferences.Add(inputs);
            Batches.Add(inputs.ToArray());
            win32Error = 5;
            return AcceptedCounts.Count > 0 ? AcceptedCounts.Dequeue() : (uint)inputs.Length;
        }
    }

    private sealed class BlockingRemoteSendInputNative : ISendInputNative
    {
        private int _callCount;

        public ManualResetEventSlim RemoteEntered { get; } = new();

        public ManualResetEventSlim ReleaseRemote { get; } = new();

        public int CallCount => Volatile.Read(ref _callCount);

        public uint Send(SendInputInjector.Input[] inputs, int size, out int win32Error)
        {
            Interlocked.Increment(ref _callCount);
            RemoteEntered.Set();
            ReleaseRemote.Wait(TimeSpan.FromSeconds(5));
            win32Error = 0;
            return (uint)inputs.Length;
        }
    }

    private sealed class BlockingActivitySendInputNative : ISendInputNative
    {
        private int _remoteCallCount;

        public ManualResetEventSlim ActivityEntered { get; } = new();

        public ManualResetEventSlim ReleaseActivity { get; } = new();

        public int RemoteCallCount => Volatile.Read(ref _remoteCallCount);

        public uint Send(SendInputInjector.Input[] inputs, int size, out int win32Error)
        {
            if (inputs.Length == 1 && inputs[0].Type == 1 && inputs[0].Data.Keyboard.VirtualKey == 0x7E)
            {
                ActivityEntered.Set();
                ReleaseActivity.Wait(TimeSpan.FromSeconds(5));
            }
            else
            {
                Interlocked.Increment(ref _remoteCallCount);
            }

            win32Error = 0;
            return (uint)inputs.Length;
        }
    }
}
