using System.Buffers;
using System.Buffers.Binary;
using System.Diagnostics.CodeAnalysis;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading.Channels;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal static class PhoneWebcamFrameContract
{
    internal const string PipeName = "VolturaAirWebcam-v1";
    internal const int ProtocolVersion = 1;
    internal const int Nv12Format = 1;
    internal const int Width = 1920;
    internal const int Height = 1080;
    internal const int FrameBytes = Width * Height * 3 / 2;
}

internal sealed class PhoneWebcamFrameSequence
{
    private long _value;

    internal ulong Next()
    {
        long value = Interlocked.Increment(ref _value);
        return value > 0
            ? (ulong)value
            : throw new OverflowException("The Phone-webcam frame sequence was exhausted.");
    }
}

internal sealed class PhoneWebcamFrame(
    ulong sequence,
    ulong sourceTimestamp90Khz,
    IMemoryOwner<byte> owner) : IDisposable
{
    [SuppressMessage("Usage", "CA2213:Disposable fields should be disposed", Justification = "Dispose atomically detaches and releases the frame buffer owner.")]
    private IMemoryOwner<byte>? _owner = owner;

    internal ulong Sequence { get; } = sequence;

    internal ulong SourceTimestamp90Khz { get; } = sourceTimestamp90Khz;

    internal bool IsRepeatedRecoveryFrame { get; init; }

    internal (int Width, int Height) DecodedSize { get; init; }

    internal Memory<byte> Payload => (Volatile.Read(ref _owner) ??
        throw new ObjectDisposedException(nameof(PhoneWebcamFrame))).Memory;

    public void Dispose() => Interlocked.Exchange(ref _owner, null)?.Dispose();
}

internal sealed class PhoneWebcamLatestFrameQueue : IDisposable
{
    private readonly Lock _frameLock = new();
    private readonly Channel<PhoneWebcamFrame?> _frames = Channel.CreateBounded<PhoneWebcamFrame?>(
        new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropOldest },
        static frame => frame?.Dispose());
    private ulong _latestSequence;
    private bool _disposed;

    internal void Publish(PhoneWebcamFrame frame) => Replace(frame);

    // A clear is an explicit waiting picture and supersedes any queued frame.
    internal void Clear() => Replace(null);

    private void Replace(PhoneWebcamFrame? frame)
    {
        lock (_frameLock)
        {
            if (frame is not null && !_disposed)
            {
                if (frame.Sequence <= _latestSequence)
                {
                    frame.Dispose();
                    throw new InvalidDataException("Phone-webcam frame sequences must be nonzero and strictly monotonic.");
                }
                _latestSequence = frame.Sequence;
            }
            if (_frames.Writer.TryWrite(frame)) return;
        }
        frame?.Dispose();
    }

    internal async ValueTask<PhoneWebcamFrame?> TakeAsync(CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
        cancellationToken.ThrowIfCancellationRequested();
        // Keep replacing the pending frame until the consumer actually reads it.
        PhoneWebcamFrame? frame;
        while (!_frames.Reader.TryRead(out frame))
        {
            if (!await _frames.Reader.WaitToReadAsync(cancellationToken).ConfigureAwait(false))
            {
                throw new OperationCanceledException("The phone-webcam frame queue has closed.");
            }
        }

        return frame;
    }

    public void Dispose()
    {
        PhoneWebcamFrame? pending;
        lock (_frameLock)
        {
            if (_disposed) return;
            Volatile.Write(ref _disposed, true);
            _frames.Reader.TryRead(out pending);
            _frames.Writer.TryComplete();
        }
        pending?.Dispose();
    }
}

internal sealed class PhoneWebcamFramePipeServer : IAsyncDisposable
{
    private static readonly byte[] Handshake = "VAWH"u8.ToArray();
    private static readonly byte[] RecordMagic = "VAWF"u8.ToArray();
    private static readonly byte[] ClearMagic = "VAWC"u8.ToArray();
    private readonly SecurityIdentifier _userSid = GetCurrentUserSid();
    private readonly SecurityIdentifier _frameServerSid = (SecurityIdentifier)new NTAccount("NT SERVICE", "FrameServer")
        .Translate(typeof(SecurityIdentifier));
    private readonly PhoneWebcamLatestFrameQueue _frames = new();
    private readonly CancellationTokenSource _shutdown = new();
    private readonly Task _worker;
    private readonly Func<NamedPipeServerStream> _createPipe;
    private readonly Action<NamedPipeServerStream> _authenticateClient;
    private readonly TimeSpan _writeTimeout;
    private readonly IDisposable _tokenAccessLease;
    private readonly Lock _disposeGate = new();
    private Exception? _failure;
    private Task? _disposal;

    internal PhoneWebcamFramePipeServer(Func<NamedPipeServerStream>? createPipe = null)
        : this(createPipe, null, TimeSpan.FromSeconds(2))
    {
    }

    internal PhoneWebcamFramePipeServer(
        Func<NamedPipeServerStream>? createPipe,
        Action<NamedPipeServerStream>? authenticateClient,
        TimeSpan writeTimeout)
    {
        _tokenAccessLease = PhoneWebcamProcessTokenAccess.Grant(_frameServerSid);
        try
        {
            _createPipe = createPipe ?? CreatePipe;
            _authenticateClient = authenticateClient ?? AuthenticateClient;
            _writeTimeout = writeTimeout;
            NamedPipeServerStream initialPipe = _createPipe();
            _worker = RunAsync(initialPipe, _shutdown.Token);
        }
        catch
        {
            DisposeResources();
            throw;
        }
    }

    internal event Action<PhoneWebcamFramePipeServer, Exception>? Failed;

    internal Exception? Failure => Volatile.Read(ref _failure);

    internal void Publish(PhoneWebcamFrame frame)
    {
        ArgumentNullException.ThrowIfNull(frame);
        if (frame.Payload.Length != PhoneWebcamFrameContract.FrameBytes)
        {
            frame.Dispose();
            throw new ArgumentException("The phone-webcam frame does not satisfy the version 1 contract.", nameof(frame));
        }

        _frames.Publish(frame);
    }

    internal void Clear() => _frames.Clear();

    public ValueTask DisposeAsync()
    {
        lock (_disposeGate)
        {
            return new ValueTask(_disposal ??= DisposeCoreAsync());
        }
    }

    private async Task DisposeCoreAsync()
    {
        try
        {
            await _shutdown.CancelAsync().ConfigureAwait(false);
            try
            {
                await _worker.ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
            }
        }
        finally
        {
            DisposeResources();
        }
    }

    private void DisposeResources()
    {
        try { _frames.Dispose(); }
        finally
        {
            _shutdown.Dispose();
            _tokenAccessLease.Dispose();
        }
    }

    private async Task RunAsync(NamedPipeServerStream initialPipe, CancellationToken cancellationToken)
    {
        NamedPipeServerStream? nextPipe = initialPipe;
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                await using NamedPipeServerStream pipe = nextPipe ?? _createPipe();
                nextPipe = null;
                try
                {
                    await pipe.WaitForConnectionAsync(cancellationToken).ConfigureAwait(false);
                    byte[] handshake = new byte[8];
                    using (var handshakeTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
                    {
                        handshakeTimeout.CancelAfter(TimeSpan.FromSeconds(2));
                        try
                        {
                            await pipe.ReadExactlyAsync(handshake, handshakeTimeout.Token).ConfigureAwait(false);
                        }
                        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                        {
                            throw new InvalidDataException("The virtual camera pipe handshake timed out.");
                        }
                    }

                    if (!handshake.AsSpan(0, 4).SequenceEqual(Handshake) ||
                        BinaryPrimitives.ReadInt32LittleEndian(handshake.AsSpan(4)) != PhoneWebcamFrameContract.ProtocolVersion)
                    {
                        throw new InvalidDataException("The virtual camera sent an invalid pipe handshake.");
                    }

                    _authenticateClient(pipe);
                    await ServeClientAsync(pipe, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception exception) when (exception is IOException or InvalidDataException or UnauthorizedAccessException)
                {
                    // A closed or rejected consumer only retires this pipe instance.
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            Volatile.Write(ref _failure, exception);
            Failed?.Invoke(this, exception);
        }
        finally
        {
            if (nextPipe is not null)
            {
                await nextPipe.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    private async Task ServeClientAsync(NamedPipeServerStream pipe, CancellationToken cancellationToken)
    {
        using var connection = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        Task clientClosed = WatchClientAsync(pipe, connection);
        byte[] header = new byte[40];
        try
        {
            while (!connection.IsCancellationRequested)
            {
                using PhoneWebcamFrame? frame = await _frames.TakeAsync(connection.Token).ConfigureAwait(false);
                Array.Clear(header);
                (frame is null ? ClearMagic : RecordMagic).CopyTo(header, 0);
                BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(4), PhoneWebcamFrameContract.ProtocolVersion);
                if (frame is not null)
                {
                    BinaryPrimitives.WriteUInt64LittleEndian(header.AsSpan(8), frame.Sequence);
                    BinaryPrimitives.WriteUInt64LittleEndian(header.AsSpan(16), frame.SourceTimestamp90Khz);
                    BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(24), PhoneWebcamFrameContract.Width);
                    BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(28), PhoneWebcamFrameContract.Height);
                    BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(32), PhoneWebcamFrameContract.Nv12Format);
                    BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(36), PhoneWebcamFrameContract.FrameBytes);
                }

                connection.CancelAfter(_writeTimeout);
                await pipe.WriteAsync(header, connection.Token).ConfigureAwait(false);
                if (frame is not null) await pipe.WriteAsync(frame.Payload, connection.Token).ConfigureAwait(false);
                connection.CancelAfter(Timeout.InfiniteTimeSpan);
            }
        }
        catch (OperationCanceledException) when (connection.IsCancellationRequested)
        {
        }
        finally
        {
            await connection.CancelAsync().ConfigureAwait(false);
            await clientClosed.ConfigureAwait(false);
        }
    }

    private static async Task WatchClientAsync(NamedPipeServerStream pipe, CancellationTokenSource connection)
    {
        try
        {
            // The handshake is the client's only version 1 record. EOF or more data ends this connection.
            await pipe.ReadAsync(new byte[1], connection.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (connection.IsCancellationRequested)
        {
        }
        catch (IOException)
        {
        }
        finally
        {
            await connection.CancelAsync().ConfigureAwait(false);
        }
    }

    private NamedPipeServerStream CreatePipe()
    {
        var security = new PipeSecurity();
        security.SetOwner(_userSid);
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        security.AddAccessRule(new PipeAccessRule(_userSid, PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(_frameServerSid, PipeAccessRights.ReadWrite, AccessControlType.Allow));
        return NamedPipeServerStreamAcl.Create(
            PhoneWebcamFrameContract.PipeName,
            PipeDirection.InOut,
            1,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous,
            0,
            0,
            security,
            HandleInheritability.None,
            PipeAccessRights.ChangePermissions);
    }

    private static SecurityIdentifier GetCurrentUserSid()
    {
        using WindowsIdentity identity = WindowsIdentity.GetCurrent();
        return identity.User ?? throw new InvalidOperationException("The current Windows user has no SID.");
    }

    private void AuthenticateClient(NamedPipeServerStream pipe)
    {
        bool isFrameServer = false;
        pipe.RunAsClient(() =>
        {
            using WindowsIdentity identity = WindowsIdentity.GetCurrent(TokenAccessLevels.Query);
            isFrameServer = identity.Groups?.Contains(_frameServerSid) == true;
        });
        if (!isFrameServer)
        {
            throw new UnauthorizedAccessException("The pipe client is not Windows FrameServer.");
        }
    }
}
