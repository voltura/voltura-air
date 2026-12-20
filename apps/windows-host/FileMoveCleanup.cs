using System.Buffers;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace VolturaAir.Host;

internal static partial class FileMoveCleanup
{
    // Cross-volume moves cannot rename atomically. Keep both versions locked
    // against writes and renames until the verified source handle is retired.
    internal static void RemoveVerifiedCopy(string source, string destination, Action<Action> authorize, CancellationToken cancellation)
    {
        const uint readAndDelete = 0x80000000 | 0x00010000;
        const uint openExisting = 3;
        const uint openReparsePoint = 0x00200000;
        using var handle = CreateFileW(source, readAndDelete, FileShare.Read, 0, openExisting, openReparsePoint, 0);
        if (handle.IsInvalid || File.GetAttributes(handle).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("The moved source is unavailable.");
        using var input = new FileStream(handle, FileAccess.Read);
        using var committed = File.OpenRead(destination);
        if (input.Length != committed.Length) throw new IOException("The moved file changed.");

        const int block = 64 * 1024;
        using var buffer = MemoryPool<byte>.Shared.Rent(2 * block);
        Span<byte> bytes = buffer.Memory.Span;
        int read;
        while ((read = input.Read(bytes[..block])) > 0)
        {
            cancellation.ThrowIfCancellationRequested();
            Span<byte> copy = bytes.Slice(block, read);
            committed.ReadExactly(copy);
            if (!bytes[..read].SequenceEqual(copy)) throw new IOException("The moved file changed.");
        }
        cancellation.ThrowIfCancellationRequested();
        authorize(() =>
        {
            const int fileDispositionInfo = 4;
            byte delete = 1;
            if (!SetFileInformationByHandle(handle, fileDispositionInfo, in delete, sizeof(byte)))
                throw new IOException("The moved source could not be removed.");
        });
    }

    [LibraryImport("kernel32.dll", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial SafeFileHandle CreateFileW(string path, uint access, FileShare share, nint security,
        uint disposition, uint flags, nint template);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetFileInformationByHandle(SafeFileHandle file, int infoClass, in byte info, uint size);
}
