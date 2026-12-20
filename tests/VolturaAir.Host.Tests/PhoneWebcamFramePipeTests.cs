using System.Buffers;
using System.Buffers.Binary;
using System.IO.Pipes;
using System.Security.Principal;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamFramePipeTests
{
    [Fact]
    public async Task DecoderKeepsDeliveringLiveVideoWhenConsumerReopensMidFrame()
    {
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using var server = CreateServer(pipeName, writeTimeout: TimeSpan.FromSeconds(2));
        await using var pipeline = new PhoneWebcamVideoPipeline(server.Publish, new PhoneWebcamFrameSequence());
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        byte[] key = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-keyframe.h264.b64");
        byte[] delta = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-frame-1.h264.b64");
        pipeline.Start();

        async Task<byte[]> ReceiveAsync(NamedPipeClientStream reader, uint timestamp)
        {
            byte[] header = await ReadHeaderAsync(reader, deadline.Token);
            Assert.True(header.AsSpan(0, 4).SequenceEqual("VAWF"u8));
            Assert.Equal((ulong)timestamp, BinaryPrimitives.ReadUInt64LittleEndian(header.AsSpan(16)));
            byte[] payload = new byte[3_110_400];
            await reader.ReadExactlyAsync(payload, deadline.Token);
            Assert.True(payload.AsSpan(0, 1920 * 1080).ContainsAnyExcept((byte)16));
            return payload;
        }

        byte[] initial;
        await using (var first = await ConnectAsync(pipeName, deadline.Token))
        {
            pipeline.Submit(key, 3000);
            initial = await ReceiveAsync(first, 3000);
            pipeline.Submit(delta, 6000);
            await ReadHeaderAsync(first, deadline.Token);
        }
        await using var next = await ConnectAsync(pipeName, deadline.Token);
        pipeline.Submit(key, 9000);
        byte[] resumed = await ReceiveAsync(next, 9000);
        Assert.True(initial.AsSpan().SequenceEqual(resumed));
        pipeline.Submit(delta, 12000);
        byte[] moving = await ReceiveAsync(next, 12000);
        Assert.False(resumed.AsSpan().SequenceEqual(moving));
        server.Clear();
        AssertClear(await ReadHeaderAsync(next, deadline.Token));
    }

    [Fact]
    public async Task IdleReaderDisconnectReleasesTheConnectionBeforeAnotherFrameArrives()
    {
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using PhoneWebcamFramePipeServer server = CreateServer(pipeName);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await using (NamedPipeClientStream reader = await ConnectAsync(pipeName, deadline.Token))
        {
            server.Clear();
            AssertClear(await ReadHeaderAsync(reader, deadline.Token));
        }

        await using NamedPipeClientStream replacement = await ConnectAsync(pipeName, deadline.Token);
        server.Clear();
        AssertClear(await ReadHeaderAsync(replacement, deadline.Token));
    }

    [Fact]
    public async Task StalledFrameWriteReleasesItsBufferAndLetsTheNextReaderReceiveTheClear()
    {
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using PhoneWebcamFramePipeServer server = CreateServer(pipeName);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await using NamedPipeClientStream stalled = await ConnectAsync(pipeName, deadline.Token);
        var owner = new TrackingFrameOwner();
        server.Publish(new PhoneWebcamFrame(1, 90, owner));
        byte[] header = await ReadHeaderAsync(stalled, deadline.Token);
        Assert.True(header.AsSpan(0, 4).SequenceEqual("VAWF"u8));
        Assert.Equal(1UL, BinaryPrimitives.ReadUInt64LittleEndian(header.AsSpan(8)));
        server.Clear();

        // Keep the first reader connected without draining its frame payload.
        await owner.Released.Task.WaitAsync(deadline.Token);
        await using NamedPipeClientStream replacement = await ConnectAsync(pipeName, deadline.Token);
        AssertClear(await ReadHeaderAsync(replacement, deadline.Token));
    }

    [Fact]
    public async Task CompleteFrameCarriesVersionOneDimensionsTimestampAndExactPayload()
    {
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using PhoneWebcamFramePipeServer server = CreateServer(pipeName, writeTimeout: TimeSpan.FromSeconds(2));
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await using NamedPipeClientStream reader = await ConnectAsync(pipeName, deadline.Token);
        var owner = new TrackingFrameOwner();
        const int lumaBytes = PhoneWebcamFrameContract.Width * PhoneWebcamFrameContract.Height;
        owner.Memory.Span[..lumaBytes].Fill(16);
        owner.Memory.Span[lumaBytes..].Fill(128);
        const uint cameraTimestamp = uint.MaxValue - 12;
        server.Publish(new PhoneWebcamFrame(17, cameraTimestamp, owner));

        byte[] header = await ReadHeaderAsync(reader, deadline.Token);
        Assert.True(header.AsSpan(0, 4).SequenceEqual("VAWF"u8));
        Assert.Equal(1, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(4)));
        Assert.Equal(17UL, BinaryPrimitives.ReadUInt64LittleEndian(header.AsSpan(8)));
        Assert.Equal((ulong)cameraTimestamp, BinaryPrimitives.ReadUInt64LittleEndian(header.AsSpan(16)));
        Assert.Equal(1920, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(24)));
        Assert.Equal(1080, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(28)));
        Assert.Equal(1, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(32)));
        Assert.Equal(3_110_400, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(36)));
        byte[] payload = new byte[3_110_400];
        await reader.ReadExactlyAsync(payload, deadline.Token);
        Assert.True(payload.AsSpan().SequenceEqual(owner.Memory.Span));
        await owner.Released.Task.WaitAsync(deadline.Token);
        Assert.Equal(1, owner.DisposeCount);

        server.Clear();
        AssertClear(await ReadHeaderAsync(reader, deadline.Token));
    }

    [Fact]
    public async Task UnsupportedHandshakesAreRejectedBeforeImpersonation()
    {
        int authentications = 0;
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using PhoneWebcamFramePipeServer server = CreateServer(pipeName, _ => Interlocked.Increment(ref authentications));
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await using (NamedPipeClientStream invalid = await ConnectAsync(pipeName, deadline.Token, version: 2))
        {
            Assert.Equal(0, await invalid.ReadAsync(new byte[1], deadline.Token));
        }
        Assert.Equal(0, Volatile.Read(ref authentications));

        await using NamedPipeClientStream valid = await ConnectAsync(pipeName, deadline.Token);
        server.Clear();
        AssertClear(await ReadHeaderAsync(valid, deadline.Token));
        Assert.Equal(1, Volatile.Read(ref authentications));
    }

    [Fact]
    public async Task IdentificationLevelClientAllowsTheHostToQueryThePeerIdentity()
    {
        using WindowsIdentity expected = WindowsIdentity.GetCurrent(TokenAccessLevels.Query);
        var knownGroup = new SecurityIdentifier(WellKnownSidType.WorldSid, null);
        var authenticated = new TaskCompletionSource<(SecurityIdentifier? Sid, TokenImpersonationLevel Level, bool HasGroup)>(
            TaskCreationOptions.RunContinuationsAsynchronously);
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using PhoneWebcamFramePipeServer server = CreateServer(pipeName, pipe => pipe.RunAsClient(() =>
        {
            using WindowsIdentity peer = WindowsIdentity.GetCurrent(TokenAccessLevels.Query);
            authenticated.TrySetResult((peer.User, peer.ImpersonationLevel, peer.Groups?.Contains(knownGroup) == true));
        }));
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await using NamedPipeClientStream reader = await ConnectAsync(pipeName, deadline.Token,
            impersonationLevel: TokenImpersonationLevel.Identification);
        server.Clear();
        AssertClear(await ReadHeaderAsync(reader, deadline.Token));

        var identity = await authenticated.Task.WaitAsync(deadline.Token);
        Assert.Equal(expected.User, identity.Sid);
        Assert.Equal(TokenImpersonationLevel.Identification, identity.Level);
        Assert.True(identity.HasGroup);
    }

    [Fact]
    public void FrameOwnerIsReleasedOnceAndCannotBeAccessedAfterDisposal()
    {
        var owner = new TrackingFrameOwner();
        using var frame = new PhoneWebcamFrame(1, 90, owner);
        frame.Dispose();
        frame.Dispose();

        Assert.Equal(1, owner.DisposeCount);
        Assert.Throws<ObjectDisposedException>(() => frame.Payload);
    }

    private static PhoneWebcamFramePipeServer CreateServer(
        string pipeName,
        Action<NamedPipeServerStream>? authenticate = null,
        TimeSpan? writeTimeout = null) => new(
        () => new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous, inBufferSize: 4096, outBufferSize: 4096),
        authenticate ?? (_ => { }), // Production requires Frame Server's identity.
        writeTimeout ?? TimeSpan.FromMilliseconds(500));

    private static async Task<NamedPipeClientStream> ConnectAsync(
        string pipeName,
        CancellationToken cancellationToken,
        byte version = 1,
        TokenImpersonationLevel impersonationLevel = TokenImpersonationLevel.None)
    {
        var reader = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous, impersonationLevel);
        try
        {
            await reader.ConnectAsync(cancellationToken);
            byte[] handshake = [(byte)'V', (byte)'A', (byte)'W', (byte)'H', version, 0, 0, 0];
            await reader.WriteAsync(handshake, cancellationToken);
            return reader;
        }
        catch
        {
            await reader.DisposeAsync();
            throw;
        }
    }

    private static async Task<byte[]> ReadHeaderAsync(NamedPipeClientStream reader, CancellationToken cancellationToken)
    {
        byte[] header = new byte[40];
        await reader.ReadExactlyAsync(header, cancellationToken);
        return header;
    }

    private static void AssertClear(byte[] header)
    {
        Assert.True(header.AsSpan(0, 4).SequenceEqual("VAWC"u8));
        Assert.Equal(PhoneWebcamFrameContract.ProtocolVersion, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(4)));
        Assert.Equal(-1, header.AsSpan(8).IndexOfAnyExcept((byte)0));
    }

    private sealed class TrackingFrameOwner : IMemoryOwner<byte>
    {
        private int _disposeCount;
        public Memory<byte> Memory { get; } = new byte[PhoneWebcamFrameContract.FrameBytes];
        internal TaskCompletionSource Released { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int DisposeCount => Volatile.Read(ref _disposeCount);
        public void Dispose()
        {
            Interlocked.Increment(ref _disposeCount);
            Released.TrySetResult();
        }
    }
}
