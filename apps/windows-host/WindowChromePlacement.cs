using System.Runtime.InteropServices;

namespace VolturaAir.Host;

internal readonly partial record struct WindowChromePlacement(
    uint ThreadId, int Left, int Top, int Right, int Bottom, bool Maximized)
{
    internal static bool TryRead(nint windowHandle, out WindowChromePlacement placement)
    {
        var threadId = WindowNativeMethods.GetWindowThreadProcessId(windowHandle, out var processId);
        if (threadId == 0 || processId != Environment.ProcessId ||
            !WindowNativeMethods.GetWindowRect(windowHandle, out var bounds))
        {
            placement = default;
            return false;
        }

        placement = new(threadId, bounds.Left, bounds.Top, bounds.Right, bounds.Bottom, IsZoomed(windowHandle));
        return true;
    }

    internal bool Matches(WindowChromePlacement current, uint dispatcherThreadId) =>
        ThreadId == dispatcherThreadId && this == current;

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool IsZoomed(nint windowHandle);
}
