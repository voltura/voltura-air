using System.Buffers;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamLatestFrameQueueTests
{
    [Fact]
    public async Task LatestFrameQueueDisposesTheDisplacedFrameInsteadOfBuildingBacklog()
    {
        using var queue = new PhoneWebcamLatestFrameQueue();
        var firstOwner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);
        var secondOwner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);

        queue.Publish(new PhoneWebcamFrame(1, 10, firstOwner));
        queue.Publish(new PhoneWebcamFrame(2, 20, secondOwner));

        Assert.True(firstOwner.IsDisposed);
        Assert.False(secondOwner.IsDisposed);
        using PhoneWebcamFrame latest = Assert.IsType<PhoneWebcamFrame>(await queue.TakeAsync(CancellationToken.None));
        Assert.Equal((ulong)2, latest.Sequence);
        Assert.Equal((ulong)20, latest.SourceTimestamp90Khz);
    }

    [Fact]
    public async Task ExplicitClearDisplacesTheLastFrameAndProducesAWaitingRecord()
    {
        using var queue = new PhoneWebcamLatestFrameQueue();
        var owner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);
        queue.Publish(new PhoneWebcamFrame(1, 10, owner));

        queue.Clear();

        Assert.True(owner.IsDisposed);
        Assert.Null(await queue.TakeAsync(CancellationToken.None));
    }

    [Fact]
    public void LatestFrameQueueDisposesItsPendingFrameOnShutdown()
    {
        var owner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);
        var queue = new PhoneWebcamLatestFrameQueue();
        queue.Publish(new PhoneWebcamFrame(1, 10, owner));

        queue.Dispose();

        Assert.True(owner.IsDisposed);
    }

    [Fact]
    public async Task LatestFrameQueueDisposalReleasesAnActiveWaiterAndIsIdempotent()
    {
        var queue = new PhoneWebcamLatestFrameQueue();
        Task<PhoneWebcamFrame?> waiting = queue.TakeAsync(CancellationToken.None).AsTask();

        queue.Dispose();
        queue.Dispose();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
            await waiting.WaitAsync(TimeSpan.FromSeconds(2)));
    }

    [Fact]
    public async Task CancelledReaderLeavesTheLatestImageForTheNextConnection()
    {
        using var queue = new PhoneWebcamLatestFrameQueue();
        using var disconnected = new CancellationTokenSource();
        Task<PhoneWebcamFrame?> waiting = queue.TakeAsync(disconnected.Token).AsTask();
        disconnected.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting.WaitAsync(TimeSpan.FromSeconds(2)));

        queue.Clear();
        queue.Clear();
        var owner = new TrackingMemoryOwner(1);
        queue.Publish(new PhoneWebcamFrame(1, 10, owner));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => queue.TakeAsync(disconnected.Token).AsTask());
        Assert.False(owner.IsDisposed);
        using (PhoneWebcamFrame? latest = await queue.TakeAsync(CancellationToken.None))
        {
            Assert.Equal(1UL, Assert.IsType<PhoneWebcamFrame>(latest).Sequence);
        }
        Assert.True(owner.IsDisposed);

        queue.Clear();
        var duplicate = new TrackingMemoryOwner(1);
        Assert.Throws<InvalidDataException>(() => queue.Publish(new PhoneWebcamFrame(1, 20, duplicate)));
        Assert.True(duplicate.IsDisposed);
        Assert.Null(await queue.TakeAsync(CancellationToken.None));
    }

    [Fact]
    public void LatestFrameQueueDisposesFramesPublishedAfterShutdown()
    {
        var owner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);
        var queue = new PhoneWebcamLatestFrameQueue();
        queue.Dispose();

        queue.Publish(new PhoneWebcamFrame(1, 10, owner));

        Assert.True(owner.IsDisposed);
    }

    [Fact]
    public void LatestFrameQueueRejectsAndDisposesNonMonotonicFrames()
    {
        var firstOwner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);
        var staleOwner = new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes);
        using var queue = new PhoneWebcamLatestFrameQueue();
        queue.Publish(new PhoneWebcamFrame(2, 20, firstOwner));

        Assert.Throws<InvalidDataException>(() =>
            queue.Publish(new PhoneWebcamFrame(1, 10, staleOwner)));

        Assert.True(staleOwner.IsDisposed);
        Assert.False(firstOwner.IsDisposed);
    }

    [Fact]
    public async Task FrameSequenceRemainsMonotonicAcrossProducerPipelines()
    {
        using var queue = new PhoneWebcamLatestFrameQueue();
        var sequence = new PhoneWebcamFrameSequence();
        await using var first = new PhoneWebcamVideoPipeline(queue.Publish, sequence);
        await using var second = new PhoneWebcamVideoPipeline(queue.Publish, sequence);
        queue.Publish(new PhoneWebcamFrame(
            first.AllocateFrameSequence(),
            10,
            new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes)));
        queue.Publish(new PhoneWebcamFrame(
            second.AllocateFrameSequence(),
            20,
            new TrackingMemoryOwner(PhoneWebcamFrameContract.FrameBytes)));

        using PhoneWebcamFrame latest = Assert.IsType<PhoneWebcamFrame>(await queue.TakeAsync(CancellationToken.None));
        Assert.Equal((ulong)2, latest.Sequence);
    }

    private sealed class TrackingMemoryOwner(int length) : IMemoryOwner<byte>
    {
        private byte[]? _buffer = new byte[length];

        internal bool IsDisposed => _buffer is null;

        public Memory<byte> Memory => _buffer ?? throw new ObjectDisposedException(nameof(TrackingMemoryOwner));

        public void Dispose() => _buffer = null;
    }
}
