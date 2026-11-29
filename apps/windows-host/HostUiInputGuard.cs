using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Windows.Threading;

namespace VolturaAir.Host;

internal static partial class HostUiInputGuard
{
    private static readonly TimeSpan RecentClientInputWindow = TimeSpan.FromSeconds(2);
    private const uint GetAncestorRoot = 2;
    private const int WmNcHitTest = 0x0084;
    private const int WmSysCommand = 0x0112;
    private const int HtMinButton = 8;
    private const int HtMaxButton = 9;
    private const int HtClose = 20;
    private const int ScClose = 0xF060;
    private const int ScMinimize = 0xF020;
    private const int ScMaximize = 0xF030;
    private const int ScRestore = 0xF120;
    private const int ShowWindowMinimize = 6;
    private static long _lastClientPointerInputTimestamp;
    private static int _windowChromeCommandQueued;
    private static int _showDesktopInProgress;

    public static bool ShouldBlockClientInput(string? messageType, JsonElement message)
    {
        return ShouldBlockClientInput(messageType, message, out _);
    }

    public static bool ShouldBlockTextTransfer()
    {
        return ShouldBlockTextTransfer(AppClientControlSettings.IsEnabled());
    }

    internal static bool ShouldBlockTextTransfer(bool allowHostApplicationControl) =>
        !allowHostApplicationControl && IsForegroundVolturaHostWindow();

    public static bool ShouldBlockClientInput(string? messageType, JsonElement message, out bool protectedCommandExecuted)
    {
        if (messageType is null || !ClientMessageValidator.TryDecodeInputMessage(message, messageType, out var command))
        {
            protectedCommandExecuted = false;
            return false;
        }

        return ShouldBlockClientInput(command, out protectedCommandExecuted);
    }

    internal static bool ShouldBlockClientInput(ValidatedInputCommand command, out bool protectedCommandExecuted)
    {
        return ShouldBlockClientInput(
            command,
            AppClientControlSettings.IsEnabled(),
            out protectedCommandExecuted);
    }

    internal static bool ShouldBlockClientInput(
        ValidatedInputCommand command,
        bool allowHostApplicationControl,
        out bool protectedCommandExecuted)
    {
        protectedCommandExecuted = false;
        if (allowHostApplicationControl)
        {
            return false;
        }

        return command.Kind switch
        {
            InputCommandKind.KeyboardText => IsForegroundVolturaHostWindow(),
            InputCommandKind.KeyboardSpecial => ShouldBlockSpecialKey(out protectedCommandExecuted),
            InputCommandKind.PointerButton => ShouldBlockPointerButton(command),
            InputCommandKind.PointerWheel or InputCommandKind.PointerZoom => ShouldBlockPointerWheelOrZoom(),
            _ => false
        };
    }

    internal static bool ShouldBlockAbsolutePointer(
        ValidatedInputCommand command,
        int desktopX,
        int desktopY,
        bool allowHostApplicationControl)
    {
        if (allowHostApplicationControl || command.Kind == InputCommandKind.ScreenPointerMove)
        {
            return false;
        }

        MarkClientPointerInput();
        if (command.Kind == InputCommandKind.ScreenPointerButton &&
            string.Equals(command.Action, "up", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var point = new Point { X = desktopX, Y = desktopY };
        var windowHandle = GetRootWindow(WindowFromPoint(point));
        if (!IsVolturaHostWindow(windowHandle))
        {
            return false;
        }

        if (command.Kind == InputCommandKind.ScreenPointerButton && IsLeftButton(command))
        {
            QueueWindowChromeCommand(windowHandle, point);
        }

        return true;
    }

    private static bool ShouldBlockSpecialKey(out bool protectedCommandExecuted)
    {
        protectedCommandExecuted = false;
        var foregroundWindow = GetForegroundWindow();
        if (!IsVolturaHostWindow(foregroundWindow))
        {
            return false;
        }

        return true;
    }

    internal static bool TryMinimizeForegroundWindow()
    {
        var foregroundWindow = GetRootWindow(GetForegroundWindow());
        if (foregroundWindow == nint.Zero)
        {
            return false;
        }

        _ = ShowWindow(foregroundWindow, ShowWindowMinimize);
        return IsIconic(foregroundWindow);
    }

    internal static bool TryShowDesktop() => TryShowDesktopAsync().GetAwaiter().GetResult();

    internal static async Task<bool> TryShowDesktopAsync(CancellationToken cancellationToken = default)
    {
        // Reject overlapping requests rather than letting two toggles restore the windows.
        if (Interlocked.CompareExchange(ref _showDesktopInProgress, 1, 0) != 0)
        {
            return false;
        }
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!IsDesktopForeground() && !TryToggleDesktop()) return false;

            var elapsed = Stopwatch.StartNew();
            var desktopSamples = 0;
            while (elapsed.Elapsed < TimeSpan.FromSeconds(2))
            {
                await Task.Delay(100, cancellationToken).ConfigureAwait(false);
                desktopSamples = IsDesktopForeground() ? desktopSamples + 1 : 0;
                if (desktopSamples == 3) return true;
            }
            return false;
        }
        finally
        {
            Volatile.Write(ref _showDesktopInProgress, 0);
        }
    }

    internal static bool IsMinimizeWindowShortcut(JsonElement message)
    {
        if (!message.TryGetProperty("key", out var keyProperty) ||
            !string.Equals(keyProperty.GetString(), "ArrowDown", StringComparison.OrdinalIgnoreCase) ||
            !message.TryGetProperty("modifiers", out var modifiers) ||
            modifiers.ValueKind != JsonValueKind.Array)
        {
            return false;
        }

        return HasOnlyWinModifier(modifiers);
    }

    internal static bool IsMinimizeWindowShortcut(ValidatedInputCommand command)
    {
        return command.Kind == InputCommandKind.KeyboardSpecial &&
            string.Equals(command.Key, "ArrowDown", StringComparison.OrdinalIgnoreCase) &&
            HasOnlyWinModifier(command.Modifiers);
    }

    internal static bool IsShowDesktopShortcut(JsonElement message)
    {
        if (!message.TryGetProperty("key", out var keyProperty) ||
            !string.Equals(keyProperty.GetString(), "D", StringComparison.OrdinalIgnoreCase) ||
            !message.TryGetProperty("modifiers", out var modifiers) ||
            modifiers.ValueKind != JsonValueKind.Array)
        {
            return false;
        }

        return HasOnlyWinModifier(modifiers);
    }

    internal static bool IsShowDesktopShortcut(ValidatedInputCommand command)
    {
        return command.Kind == InputCommandKind.KeyboardSpecial &&
            string.Equals(command.Key, "D", StringComparison.OrdinalIgnoreCase) &&
            HasOnlyWinModifier(command.Modifiers);
    }

    private static bool TryToggleDesktop()
    {
        try
        {
            var start = new ProcessStartInfo
            {
                FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
                UseShellExecute = true
            };
            // Windows' registered Show Desktop action. Never request elevation.
            start.ArgumentList.Add("shell:::{3080F90D-D7AD-11D9-BD98-0000947B0257}");
            if (IsDesktopForeground()) return true;
            using var request = Process.Start(start);
            return true;
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException)
        {
            return false;
        }
    }

    private static unsafe bool IsDesktopForeground()
    {
        var foreground = GetForegroundWindow();
        var shell = GetShellWindow();
        if (foreground == 0 || shell == 0 || !IsWindowVisible(foreground) || IsIconic(foreground)) return false;
        _ = GetWindowThreadProcessId(foreground, out var foregroundProcess);
        _ = GetWindowThreadProcessId(shell, out var shellProcess);
        if (foregroundProcess != shellProcess) return false;
        if (foreground == shell) return true;
        const int capacity = 128;
        var name = stackalloc char[capacity];
        var length = GetClassName(foreground, name, capacity);
        return new ReadOnlySpan<char>(name, Math.Max(0, length)).SequenceEqual("WorkerW".AsSpan()) &&
            FindWindowEx(foreground, 0, "SHELLDLL_DefView", null) != 0;
    }

    private static bool HasOnlyWinModifier(JsonElement modifiers)
    {
        using var enumerator = modifiers.EnumerateArray();
        return enumerator.MoveNext() &&
            string.Equals(enumerator.Current.GetString(), "Win", StringComparison.OrdinalIgnoreCase) &&
            !enumerator.MoveNext();
    }

    private static bool HasOnlyWinModifier(IReadOnlyList<string> modifiers)
    {
        return modifiers.Count == 1 && string.Equals(modifiers[0], "Win", StringComparison.OrdinalIgnoreCase);
    }

    public static bool IsRecentProtectedClientInput()
    {
        var timestamp = Interlocked.Read(ref _lastClientPointerInputTimestamp);
        return timestamp != 0 && Stopwatch.GetElapsedTime(timestamp) <= RecentClientInputWindow;
    }

    private static bool ShouldBlockPointerButton(ValidatedInputCommand command)
    {
        MarkClientPointerInput();

        var action = command.Action;

        // Always allow button-up events so a remote mouse button cannot get stuck down.
        if (string.Equals(action, "up", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        if (!GetCursorPos(out var point))
        {
            return false;
        }

        var windowHandle = GetRootWindow(WindowFromPoint(point));
        if (!IsVolturaHostWindow(windowHandle))
        {
            return false;
        }

        if (IsLeftButton(command))
        {
            QueueWindowChromeCommand(windowHandle, point);
        }

        return true;
    }

    private static bool ShouldBlockPointerWheelOrZoom()
    {
        MarkClientPointerInput();
        return IsPointerOverVolturaHostWindow();
    }

    private static void MarkClientPointerInput()
    {
        Interlocked.Exchange(ref _lastClientPointerInputTimestamp, Stopwatch.GetTimestamp());
    }

    private static bool IsForegroundVolturaHostWindow()
    {
        return IsVolturaHostWindow(GetForegroundWindow());
    }

    private static bool IsPointerOverVolturaHostWindow()
    {
        if (!GetCursorPos(out var point))
        {
            return false;
        }

        return IsVolturaHostWindow(WindowFromPoint(point));
    }

    private static void QueueWindowChromeCommand(nint windowHandle, Point point)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher is null || dispatcher.HasShutdownStarted ||
            point.X is < short.MinValue or > short.MaxValue ||
            point.Y is < short.MinValue or > short.MaxValue ||
            !WindowChromePlacement.TryRead(windowHandle, out var placement) ||
            Interlocked.CompareExchange(ref _windowChromeCommandQueued, 1, 0) != 0)
        {
            return;
        }

        _ = DispatchWindowChromeCommandAsync(dispatcher, windowHandle, point, placement);
    }

    private static async Task DispatchWindowChromeCommandAsync(
        Dispatcher dispatcher, nint windowHandle, Point point, WindowChromePlacement queuedPlacement)
    {
        try
        {
            await dispatcher.InvokeAsync(() =>
            {
                var dispatcherThreadId = WindowNativeMethods.GetCurrentThreadId();
                if (GetRootWindow(WindowFromPoint(point)) != windowHandle ||
                    !WindowChromePlacement.TryRead(windowHandle, out var actualPlacement) ||
                    !queuedPlacement.Matches(actualPlacement, dispatcherThreadId))
                {
                    return;
                }

                var hitTest = unchecked((int)SendMessage(windowHandle, WmNcHitTest, nint.Zero, MakeLParam(point.X, point.Y)));
                if (IsWindowCommandHitTest(hitTest) &&
                    GetRootWindow(WindowFromPoint(point)) == windowHandle &&
                    WindowChromePlacement.TryRead(windowHandle, out actualPlacement) &&
                    queuedPlacement.Matches(actualPlacement, dispatcherThreadId))
                {
                    PostWindowChromeCommand(windowHandle, hitTest, actualPlacement.Maximized);
                }
            }, DispatcherPriority.Input).Task.ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // The dispatcher may retire a pending chrome action during shutdown.
        }
        finally
        {
            Volatile.Write(ref _windowChromeCommandQueued, 0);
        }
    }

    internal static bool IsWindowCommandHitTest(int hitTest)
    {
        return hitTest is HtMinButton or HtMaxButton or HtClose;
    }

    internal static unsafe bool IsPointerOverTaskbar()
    {
        if (!GetCursorPos(out var point))
        {
            return false;
        }

        var taskbarWindow = GetRootWindow(WindowFromPoint(point));
        if (taskbarWindow == nint.Zero)
        {
            return false;
        }

        const int classNameCapacity = 32;
        var className = stackalloc char[classNameCapacity];
        var length = GetClassName(taskbarWindow, className, classNameCapacity);
        var classNameSpan = new ReadOnlySpan<char>(className, Math.Max(0, length));
        return classNameSpan.SequenceEqual("Shell_TrayWnd".AsSpan()) ||
            classNameSpan.SequenceEqual("Shell_SecondaryTrayWnd".AsSpan());
    }

    private static void PostWindowChromeCommand(nint windowHandle, int hitTest, bool maximized)
    {
        nint? command = hitTest switch
        {
            HtMinButton => ScMinimize,
            HtMaxButton => maximized ? ScRestore : ScMaximize,
            HtClose => ScClose,
            _ => null
        };
        if (command is { } systemCommand) _ = PostMessage(windowHandle, WmSysCommand, systemCommand, nint.Zero);
    }

    private static bool IsLeftButton(ValidatedInputCommand command)
    {
        return string.IsNullOrWhiteSpace(command.Button) || string.Equals(command.Button, "left", StringComparison.OrdinalIgnoreCase);
    }

    internal static bool IsVolturaHostWindow(nint windowHandle)
    {
        var rootWindow = GetRootWindow(windowHandle);
        if (rootWindow == nint.Zero)
        {
            return false;
        }

        _ = GetWindowThreadProcessId(rootWindow, out var processId);
        return processId == Environment.ProcessId;
    }

    private static nint GetRootWindow(nint windowHandle)
    {
        if (windowHandle == nint.Zero)
        {
            return nint.Zero;
        }

        var rootWindow = GetAncestor(windowHandle, GetAncestorRoot);
        return rootWindow == nint.Zero ? windowHandle : rootWindow;
    }

    private static nint MakeLParam(int x, int y)
    {
        return unchecked((nint)(((y & 0xFFFF) << 16) | (x & 0xFFFF)));
    }

    [LibraryImport("user32.dll")]
    private static partial nint GetForegroundWindow();

    [LibraryImport("user32.dll")]
    private static partial nint GetShellWindow();

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool IsWindowVisible(nint windowHandle);

    [LibraryImport("user32.dll", EntryPoint = "FindWindowExW", StringMarshalling = StringMarshalling.Utf16)]
    private static partial nint FindWindowEx(nint parent, nint after, string className, string? title);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetCursorPos(out Point point);

    [LibraryImport("user32.dll")]
    private static partial nint WindowFromPoint(Point point);

    [LibraryImport("user32.dll")]
    private static partial nint GetAncestor(nint windowHandle, uint flags);

    [LibraryImport("user32.dll", EntryPoint = "GetClassNameW")]
    private static unsafe partial int GetClassName(nint windowHandle, char* className, int maxCount);

    [LibraryImport("user32.dll")]
    private static partial uint GetWindowThreadProcessId(nint windowHandle, out int processId);

    [LibraryImport("user32.dll", EntryPoint = "SendMessageW")]
    internal static partial nint SendMessage(nint windowHandle, int message, nint wParam, nint lParam);

    [LibraryImport("user32.dll", EntryPoint = "PostMessageW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool PostMessage(nint windowHandle, int message, nint wParam, nint lParam);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool ShowWindow(nint windowHandle, int command);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool IsIconic(nint windowHandle);

    [StructLayout(LayoutKind.Sequential)]
    private struct Point
    {
        public int X;
        public int Y;
    }
}
