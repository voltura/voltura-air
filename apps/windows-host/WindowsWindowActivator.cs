using System.Runtime.InteropServices;
using System.Diagnostics;

namespace VolturaAir.Host;

internal interface IWindowsWindowActivator
{
    bool TryActivateWindow(IntPtr windowHandle, bool maximize = false);

    bool TryActivatePowerPointSlideShow(string presentationName);

    bool TryBringPowerPointDocumentWindowForward(string windowCaption);

    bool TryBringWindowForwardPreservingState(IntPtr windowHandle);

    bool IsWindowHandleAvailable(IntPtr windowHandle);

    bool IsBrowserFullscreen(IntPtr windowHandle);

    Task EnsureBrowserFullscreenAsync(IntPtr windowHandle, CancellationToken cancellationToken);
}

internal sealed class WindowsWindowActivator : IWindowsWindowActivator
{
    private const int BrowserFocusSettleMilliseconds = 250;
    private const int BrowserFullscreenSettleMilliseconds = 850;
    private const int ShowWindowMaximize = 3;
    private const int ShowWindowRestore = 9;
    private const int SetWindowPosNoSize = 0x0001;
    private const int SetWindowPosNoMove = 0x0002;
    private const int GetWindowLongStyle = -16;
    private const long WindowStyleCaption = 0x00C00000L;
    private const long WindowStyleThickFrame = 0x00040000L;
    private const uint MonitorDefaultToNearest = 0x00000002;
    private const uint GetAncestorRoot = 2;
    private static readonly nint TopMostWindow = -1;
    private static readonly nint NoTopMostWindow = -2;

    public Task EnsureBrowserFullscreenAsync(IntPtr windowHandle, CancellationToken cancellationToken) =>
        EnsureBrowserFullscreenAsync(
            windowHandle,
            IsBrowserFullscreen,
            TryFocusWindowForKeyboardInput,
            static window => IsRequestedForegroundWindow(window, WindowNativeMethods.GetForegroundWindow()),
            SendBrowserFullscreenShortcut,
            cancellationToken);

    internal static async Task EnsureBrowserFullscreenAsync(
        nint windowHandle,
        Func<nint, bool> isFullscreen,
        Func<nint, bool> tryFocus,
        Func<nint, bool> isForeground,
        Action sendShortcut,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (windowHandle == nint.Zero || isFullscreen(windowHandle) || !tryFocus(windowHandle))
        {
            return;
        }

        await Task.Delay(BrowserFocusSettleMilliseconds, cancellationToken).ConfigureAwait(false);
        cancellationToken.ThrowIfCancellationRequested();
        if (isFullscreen(windowHandle) || !isForeground(windowHandle))
        {
            return;
        }

        sendShortcut();
        await Task.Delay(BrowserFullscreenSettleMilliseconds, cancellationToken).ConfigureAwait(false);
    }

    public bool IsBrowserFullscreen(IntPtr windowHandle)
    {
        if (windowHandle == IntPtr.Zero || WindowNativeMethods.IsIconic(windowHandle) || !IsWindowCoveringMonitor(windowHandle))
        {
            return false;
        }

        var style = WindowNativeMethods.GetWindowLongPtr(windowHandle, GetWindowLongStyle).ToInt64();
        if (style == 0)
        {
            return false;
        }

        var hasCaption = (style & WindowStyleCaption) == WindowStyleCaption;
        var hasThickFrame = (style & WindowStyleThickFrame) == WindowStyleThickFrame;
        return !hasCaption && !hasThickFrame;
    }

    public bool IsWindowHandleAvailable(IntPtr windowHandle) =>
        windowHandle != IntPtr.Zero && WindowNativeMethods.IsWindow(windowHandle);

    public bool TryActivateWindow(IntPtr windowHandle, bool maximize = false)
    {
        if (windowHandle == IntPtr.Zero)
        {
            return false;
        }

        var rootWindow = WindowNativeMethods.GetAncestor(windowHandle, GetAncestorRoot);
        if (rootWindow != IntPtr.Zero)
        {
            windowHandle = rootWindow;
        }

        if (maximize)
        {
            WindowNativeMethods.ShowWindow(windowHandle, ShowWindowMaximize);
        }
        else if (WindowNativeMethods.IsIconic(windowHandle))
        {
            WindowNativeMethods.ShowWindow(windowHandle, ShowWindowRestore);
        }

        return TryFocusWindowForKeyboardInput(windowHandle);
    }

    public bool TryActivatePowerPointSlideShow(string presentationName)
    {
        var candidates = new List<(IntPtr Handle, string Title)>();
        _ = WindowNativeMethods.EnumWindows((windowHandle, state) =>
        {
            if (!WindowNativeMethods.IsWindowVisible(windowHandle) ||
                !string.Equals(
                    ReadWindowClass(windowHandle),
                    "screenClass",
                    StringComparison.Ordinal))
            {
                return true;
            }

            _ = WindowNativeMethods.GetWindowThreadProcessId(windowHandle, out var processId);
            try
            {
                using var process = Process.GetProcessById(checked((int)processId));
                if (string.Equals(process.ProcessName, "POWERPNT", StringComparison.OrdinalIgnoreCase))
                {
                    candidates.Add((windowHandle, ReadWindowTitle(windowHandle)));
                }
            }
            catch (Exception exception) when (
                exception is ArgumentException or InvalidOperationException or
                    System.ComponentModel.Win32Exception or OverflowException)
            {
            }

            return true;
        }, IntPtr.Zero);

        var expectedTitlePart = $"[{presentationName}]";
        var matching = candidates
            .Where(candidate => candidate.Title.Contains(
                expectedTitlePart,
                StringComparison.OrdinalIgnoreCase))
            .ToArray();
        var selected = matching.Length == 1
            ? matching[0].Handle
            : candidates.Count == 1
                ? candidates[0].Handle
                : IntPtr.Zero;
        return selected != IntPtr.Zero && TryActivateWindow(selected);
    }

    public bool TryBringPowerPointDocumentWindowForward(string windowCaption)
    {
        var candidates = new List<(IntPtr Handle, string Title)>();
        _ = WindowNativeMethods.EnumWindows((windowHandle, state) =>
        {
            if (!WindowNativeMethods.IsWindowVisible(windowHandle) ||
                string.Equals(
                    ReadWindowClass(windowHandle),
                    "screenClass",
                    StringComparison.Ordinal))
            {
                return true;
            }

            _ = WindowNativeMethods.GetWindowThreadProcessId(windowHandle, out var processId);
            try
            {
                using var process = Process.GetProcessById(checked((int)processId));
                if (string.Equals(process.ProcessName, "POWERPNT", StringComparison.OrdinalIgnoreCase))
                {
                    candidates.Add((windowHandle, ReadWindowTitle(windowHandle)));
                }
            }
            catch (Exception exception) when (
                exception is ArgumentException or InvalidOperationException or
                    System.ComponentModel.Win32Exception or OverflowException)
            {
            }

            return true;
        }, IntPtr.Zero);

        var matching = candidates
            .Where(candidate =>
                string.Equals(
                    candidate.Title,
                    windowCaption,
                    StringComparison.OrdinalIgnoreCase) ||
                candidate.Title.StartsWith(
                    $"{windowCaption} - ",
                    StringComparison.OrdinalIgnoreCase))
            .ToArray();
        var selected = matching.Length == 1
            ? matching[0].Handle
            : IntPtr.Zero;
        return selected != IntPtr.Zero &&
            TryBringWindowForwardPreservingState(selected);
    }

    public bool TryBringWindowForwardPreservingState(IntPtr windowHandle)
    {
        if (windowHandle == IntPtr.Zero)
        {
            return false;
        }

        var rootWindow = WindowNativeMethods.GetAncestor(windowHandle, GetAncestorRoot);
        if (rootWindow != IntPtr.Zero)
        {
            windowHandle = rootWindow;
        }

        WindowNativeMethods.BringWindowToTop(windowHandle);
        WindowNativeMethods.SetWindowPos(windowHandle, TopMostWindow, 0, 0, 0, 0, SetWindowPosNoMove | SetWindowPosNoSize);
        WindowNativeMethods.SwitchToThisWindow(windowHandle, false);
        WindowNativeMethods.SetForegroundWindow(windowHandle);
        WindowNativeMethods.SetWindowPos(windowHandle, NoTopMostWindow, 0, 0, 0, 0, SetWindowPosNoMove | SetWindowPosNoSize);
        var foregroundWindow = WindowNativeMethods.GetForegroundWindow();
        if (IsRequestedForegroundWindow(windowHandle, foregroundWindow))
        {
            return true;
        }

        return TryFocusWindowForKeyboardInput(windowHandle);
    }

    internal static bool IsRequestedForegroundWindow(
        IntPtr requestedRootWindow,
        IntPtr foregroundWindow)
    {
        if (requestedRootWindow == IntPtr.Zero || foregroundWindow == IntPtr.Zero)
        {
            return false;
        }

        return foregroundWindow == requestedRootWindow ||
            WindowNativeMethods.GetAncestor(foregroundWindow, GetAncestorRoot) == requestedRootWindow;
    }

    private static bool IsWindowCoveringMonitor(IntPtr windowHandle)
    {
        if (!WindowNativeMethods.GetWindowRect(windowHandle, out var windowRect))
        {
            return false;
        }

        var monitorHandle = WindowNativeMethods.MonitorFromWindow(windowHandle, MonitorDefaultToNearest);
        if (monitorHandle == IntPtr.Zero)
        {
            return false;
        }

        var monitorInfo = new MonitorInfo { Size = Marshal.SizeOf<MonitorInfo>() };
        if (!WindowNativeMethods.GetMonitorInfo(monitorHandle, ref monitorInfo))
        {
            return false;
        }

        const int tolerance = 2;
        return Math.Abs(windowRect.Left - monitorInfo.Monitor.Left) <= tolerance &&
               Math.Abs(windowRect.Top - monitorInfo.Monitor.Top) <= tolerance &&
               Math.Abs(windowRect.Right - monitorInfo.Monitor.Right) <= tolerance &&
               Math.Abs(windowRect.Bottom - monitorInfo.Monitor.Bottom) <= tolerance;
    }

    private static bool TryFocusWindowForKeyboardInput(IntPtr windowHandle)
    {
        if (windowHandle == IntPtr.Zero)
        {
            return false;
        }

        var currentThreadId = WindowNativeMethods.GetCurrentThreadId();
        var targetThreadId = WindowNativeMethods.GetWindowThreadProcessId(windowHandle, out _);
        var foregroundWindow = WindowNativeMethods.GetForegroundWindow();
        var foregroundThreadId = foregroundWindow == IntPtr.Zero
            ? 0
            : WindowNativeMethods.GetWindowThreadProcessId(foregroundWindow, out _);

        var attachedToTarget = targetThreadId != 0 && targetThreadId != currentThreadId &&
            WindowNativeMethods.AttachThreadInput(currentThreadId, targetThreadId, true);
        var attachedToForeground = foregroundThreadId != 0 && foregroundThreadId != currentThreadId &&
            foregroundThreadId != targetThreadId &&
            WindowNativeMethods.AttachThreadInput(currentThreadId, foregroundThreadId, true);

        try
        {
            WindowNativeMethods.BringWindowToTop(windowHandle);
            WindowNativeMethods.SetWindowPos(windowHandle, TopMostWindow, 0, 0, 0, 0, SetWindowPosNoMove | SetWindowPosNoSize);
            WindowNativeMethods.SetWindowPos(windowHandle, NoTopMostWindow, 0, 0, 0, 0, SetWindowPosNoMove | SetWindowPosNoSize);
            WindowNativeMethods.SetActiveWindow(windowHandle);
            WindowNativeMethods.SetFocus(windowHandle);
            WindowNativeMethods.SetForegroundWindow(windowHandle);
        }
        finally
        {
            if (attachedToForeground)
            {
                WindowNativeMethods.AttachThreadInput(currentThreadId, foregroundThreadId, false);
            }

            if (attachedToTarget)
            {
                WindowNativeMethods.AttachThreadInput(currentThreadId, targetThreadId, false);
            }
        }

        return IsRequestedForegroundWindow(
            windowHandle,
            WindowNativeMethods.GetForegroundWindow());
    }

    private static unsafe string ReadWindowClass(IntPtr windowHandle)
    {
        Span<char> value = stackalloc char[128];
        fixed (char* pointer = value)
        {
            var length = WindowNativeMethods.GetClassName(
                windowHandle,
                pointer,
                value.Length);
            return length <= 0 ? string.Empty : new string(pointer, 0, length);
        }
    }

    private static unsafe string ReadWindowTitle(IntPtr windowHandle)
    {
        Span<char> value = stackalloc char[256];
        fixed (char* pointer = value)
        {
            var length = WindowNativeMethods.GetWindowText(
                windowHandle,
                pointer,
                value.Length);
            return length <= 0 ? string.Empty : new string(pointer, 0, length);
        }
    }

    private static void SendBrowserFullscreenShortcut()
    {
        try
        {
            using var inputInjector = new SendInputInjector();
            inputInjector.SpecialKey("F11", []);
        }
        catch (InvalidOperationException)
        {
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Win32Rect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct MonitorInfo
    {
        public int Size;
        public Win32Rect Monitor;
        public Win32Rect WorkArea;
        public uint Flags;
    }
}

internal static partial class WindowNativeMethods
{
    [return: MarshalAs(UnmanagedType.Bool)]
    internal delegate bool EnumWindowsCallback(nint windowHandle, nint state);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool EnumWindows(EnumWindowsCallback callback, nint state);

    [LibraryImport("user32.dll", EntryPoint = "GetClassNameW")]
    internal static unsafe partial int GetClassName(nint windowHandle, char* className, int maxCount);

    [LibraryImport("user32.dll", EntryPoint = "GetWindowTextW")]
    internal static unsafe partial int GetWindowText(nint windowHandle, char* text, int maxCount);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool SetForegroundWindow(nint windowHandle);

    [LibraryImport("user32.dll", EntryPoint = "SendNotifyMessageW", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool SendNotifyMessage(nint windowHandle, uint message, nint wParam, nint lParam);

    [LibraryImport("user32.dll")]
    internal static partial void SwitchToThisWindow(
        nint windowHandle,
        [MarshalAs(UnmanagedType.Bool)] bool altTab);

    [LibraryImport("user32.dll")]
    internal static partial nint GetForegroundWindow();

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool ShowWindow(nint windowHandle, int command);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool IsIconic(nint windowHandle);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool IsWindow(nint windowHandle);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool IsWindowVisible(nint windowHandle);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool BringWindowToTop(nint windowHandle);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool SetWindowPos(nint windowHandle, nint insertAfter, int x, int y, int width, int height, uint flags);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool GetWindowRect(nint windowHandle, out WindowsWindowActivator.Win32Rect rectangle);

    [LibraryImport("user32.dll")]
    internal static partial nint MonitorFromWindow(nint windowHandle, uint flags);

    [LibraryImport("user32.dll", EntryPoint = "GetMonitorInfoW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool GetMonitorInfo(nint monitorHandle, ref WindowsWindowActivator.MonitorInfo monitorInfo);

    [LibraryImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    internal static partial nint GetWindowLongPtr(nint windowHandle, int index);

    [LibraryImport("user32.dll")]
    internal static partial uint GetWindowThreadProcessId(nint windowHandle, out uint processId);

    [LibraryImport("kernel32.dll")]
    internal static partial uint GetCurrentThreadId();

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool AttachThreadInput(uint attachId, uint attachToId, [MarshalAs(UnmanagedType.Bool)] bool attach);

    [LibraryImport("user32.dll")]
    internal static partial nint SetActiveWindow(nint windowHandle);

    [LibraryImport("user32.dll")]
    internal static partial nint SetFocus(nint windowHandle);

    [LibraryImport("user32.dll")]
    internal static partial nint GetAncestor(nint windowHandle, uint flags);
}
