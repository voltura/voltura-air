using System.Threading.Channels;
using NAudio.CoreAudioApi;

namespace VolturaAir.Host.Tests;

public sealed class ScreenViewSystemAudioTests
{
    [Fact]
    public void AudioClockRetainsSamplePositionBeyondTheOldOverflowRange()
    {
        long ticks = TimeSpan.FromDays(365).Ticks + 12_345;
        long expected = (long)((Int128)ticks * ScreenViewSystemAudioCapture.SampleRate / TimeSpan.TicksPerSecond);

        Assert.Equal(expected, ScreenViewSystemAudioCapture.TimestampFromPosition(ticks));
        Assert.Equal(0L, ScreenViewSystemAudioCapture.TimestampFromPosition(0));
    }

    [Fact]
    public void OversizedAudioBlocksKeepTheNewestCompleteSamplesAndTheirTimestamp()
    {
        int size = ScreenViewSystemAudioCapture.FrameSamples * 4 * 5;
        byte[] capture = new byte[size + 8 + 2];
        capture[8] = 41;
        capture[8 + size - 1] = 42;

        using var block = ScreenViewSystemAudioCapture.CopyAudioBlock(capture, 0, TimeSpan.TicksPerSecond, 5);

        Assert.NotNull(block);
        Assert.Equal(size, block.Bytes.Length);
        Assert.Equal(41, block.Bytes.Span[0]);
        Assert.Equal(42, block.Bytes.Span[^1]);
        Assert.Equal(48_002L, block.Timestamp);
        Assert.Equal(7, block.SamplePosition);
        Assert.True(block.Discontinuity);
    }

    [Fact]
    public void AudioBlocksRespectWindowsDiscontinuityTimestampAndSilenceFlags()
    {
        byte[] capture = [2, 3, 4, 5];
        using var block = ScreenViewSystemAudioCapture.CopyAudioBlock(
            capture,
            AudioClientBufferFlags.Silent | AudioClientBufferFlags.DataDiscontinuity | AudioClientBufferFlags.TimestampError,
            TimeSpan.TicksPerSecond,
            3);

        Assert.NotNull(block);
        Assert.Equal([0, 0, 0, 0], block.Bytes.ToArray());
        Assert.Null(block.Timestamp);
        Assert.True(block.Discontinuity);
    }

    [Fact]
    public void UnflaggedDigitalSilenceSharesTheSilentBufferWithoutDiscardingQuietSamples()
    {
        var input = new byte[3840];
        using var silence = ScreenViewSystemAudioCapture.CopyAudioBlock(input, AudioClientBufferFlags.Silent, 0, 0)!;
        using var quiet = ScreenViewSystemAudioCapture.CopyAudioBlock(input, 0, 0, 0)!;
        Assert.True(silence.Bytes.Equals(quiet.Bytes));
        input[^1] = 1;
        using var sound = ScreenViewSystemAudioCapture.CopyAudioBlock(input, 0, 0, 0)!;
        Array.Clear(input);
        Assert.Equal(1, sound.Bytes.Span[^1]);
        Assert.Equal(0, quiet.Bytes.Span[^1]);
    }

    [Fact]
    public void AudioQueueKeepsNewBlocksAndIdentifiesLossAtTheCorrectBoundary()
    {
        var queue = ScreenViewSystemAudioCapture.CreatePendingAudioQueue();
        var blocks = Enumerable.Range(0, 6).Select(index => Block(1, 0, index)).ToArray();
        for (int index = 0; index < 6; index++)
            Assert.True(queue.Writer.TryWrite(blocks[index]));
        Assert.Throws<ObjectDisposedException>(() => blocks[0].Bytes);

        Assert.True(queue.Reader.TryRead(out var first));
        Assert.Equal(1, first.SamplePosition);
        Assert.True(queue.Reader.TryRead(out var second));
        Assert.Equal(2, second.SamplePosition);
        queue.Writer.TryComplete();
        first.Dispose();
        second.Dispose();
        Assert.False(queue.Writer.TryWrite(first));
        ScreenViewSystemAudioCapture.DiscardPendingAudio(queue.Reader);
        Assert.All(blocks, block => Assert.Throws<ObjectDisposedException>(() => block.Bytes));
    }

    [Fact]
    public async Task CancellationStopsWithinABlockAndDiscardsQueuedAudio()
    {
        using var stop = new CancellationTokenSource();
        var queue = ScreenViewSystemAudioCapture.CreatePendingAudioQueue();
        for (int i = 0; i < 5; i++)
            Assert.True(queue.Writer.TryWrite(Block(4800, 10_000 + i * 4800, i * 4800)));
        queue.Writer.Complete();
        int sent = 0;
        var clock = new ScreenViewSystemAudioCapture.AudioFrameClock();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            ScreenViewSystemAudioCapture.EncodeAsync(queue.Reader, clock, (_, _) =>
            {
                sent++;
                stop.Cancel();
                return true;
            }, () => ScreenViewSoundQuality.High, stop.Token));

        ScreenViewSystemAudioCapture.DiscardPendingAudio(queue.Reader);
        Assert.Equal(1, sent);
        Assert.Equal(10_960u, clock.TakeFrame());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task EncoderReleasesCapturedAudioOnSendAndFailure(bool fail)
    {
        var queue = ScreenViewSystemAudioCapture.CreatePendingAudioQueue();
        var first = Block(960, 500, 0);
        Assert.True(queue.Writer.TryWrite(first));
        queue.Writer.Complete();
        Task encode = ScreenViewSystemAudioCapture.EncodeAsync(queue.Reader, new(),
            (_, _) => fail ? throw new IOException("Send failed.") : true,
            () => ScreenViewSoundQuality.High, TestContext.Current.CancellationToken);
        if (fail) await Assert.ThrowsAsync<IOException>(() => encode);
        else await encode;
        Assert.Throws<ObjectDisposedException>(() => first.Bytes);
    }

    [Fact]
    public async Task FragmentedCaptureProducesTheSameOpusPacketsAsWholeFrames()
    {
        byte[] source = new byte[960 * 4 * 4];
        new Random(17).NextBytes(source);
        async Task<List<byte[]>> EncodeAsync(int[] sizes)
        {
            var queue = ScreenViewSystemAudioCapture.CreatePendingAudioQueue();
            int position = 0;
            foreach (int samples in sizes)
            {
                byte[] capture = source.AsSpan(position * 4, samples * 4).ToArray();
                var block = ScreenViewSystemAudioCapture.CopyAudioBlock(capture, 0, position * TimeSpan.TicksPerSecond / 48_000, position);
                Assert.NotNull(block);
                Array.Clear(capture);
                Assert.True(queue.Writer.TryWrite(block));
                position += samples;
            }
            queue.Writer.Complete();
            List<byte[]> packets = [];
            await ScreenViewSystemAudioCapture.EncodeAsync(queue.Reader, new(), (packet, _) =>
            {
                packets.Add(packet.ToArray());
                return true;
            }, () => ScreenViewSoundQuality.High, TestContext.Current.CancellationToken);
            Assert.Equal(4, packets.Count);
            return packets;
        }

        var whole = await EncodeAsync([960, 960, 960, 960]);
        var split = await EncodeAsync([1, 958, 1922, 959]);
        for (int i = 0; i < whole.Count; i++) Assert.Equal(whole[i], split[i]);
    }

    [Fact]
    public async Task EncoderUsesUniformSampleTimingThroughCaptureJitterAndRtpWrap()
    {
        const long start = uint.MaxValue - 479L;
        uint[] timestamps = await EncodeTimestampsAsync(
            Block(960, start, 0),
            Block(480, start + 964, 960),
            Block(480, start + 1_436, 1_440),
            Block(960, start + 1_917, 1_920),
            Block(960, null, 2_880),
            Block(960, start + 3_841, 3_840));

        Assert.Equal([(uint)start, 480u, 1_440u, 2_400u, 3_360u], timestamps);
    }

    [Fact]
    public async Task EncoderPreservesRealIdleGapsAndDropsUnfinishedAudioAcrossThem()
    {
        uint[] timestamps = await EncodeTimestampsAsync(
            Block(960, 10_000, 0),
            Block(480, 10_963, 960),
            Block(480, 18_643, 1_440),
            Block(960, 19_124, 1_920),
            Block(480, 20_079, 2_880));

        // The idle gap is derived from adjacent QPC positions. Samples on opposite sides
        // of the gap are never combined into one frame.
        Assert.Equal([10_000u, 18_640u, 19_600u], timestamps);
    }

    [Fact]
    public async Task EncoderCountsShortQueueLossEvenWhenTheNextTimestampIsUnreliable()
    {
        uint[] timestamps = await EncodeTimestampsAsync(
            Block(960, 10_000, 0),
            Block(480, null, 1_440),
            Block(480, 11_920, 1_920),
            Block(960, 12_400, 2_400));

        Assert.Equal([10_000u, 11_440u, 12_400u], timestamps);
    }

    [Fact]
    public async Task EncoderContinuesForwardAcrossCaptureDiscontinuityAndEndpointReplacement()
    {
        var clock = new ScreenViewSystemAudioCapture.AudioFrameClock();
        uint[] before = await EncodeTimestampsAsync(clock,
            Block(960, 10_000, 0),
            Block(480, 10_960, 960),
            Block(960, 11_400, 1_440, discontinuity: true));
        uint[] after = await EncodeTimestampsAsync(clock,
            Block(960, 12_300, 0),
            Block(960, 13_260, 960));

        Assert.Equal([10_000u, 11_440u], before);
        Assert.Equal([12_400u, 13_360u], after);
    }

    [Fact]
    public async Task FullCaptureBlockFitsAlongsideAnUnfinishedFrame()
    {
        uint[] timestamps = await EncodeTimestampsAsync(
            Block(480, 10_000, 0),
            Block(4_800, 10_480, 480),
            Block(480, 15_280, 5_280));

        Assert.Equal([10_000u, 10_960u, 11_920u, 12_880u, 13_840u, 14_800u], timestamps);
    }

    private static ScreenViewSystemAudioCapture.AudioBlock Block(
        int samples,
        long? timestamp,
        long samplePosition,
        bool discontinuity = false) =>
        new(new byte[samples * ScreenViewSystemAudioCapture.Channels * sizeof(short)], timestamp, samplePosition, discontinuity);

    private static Task<uint[]> EncodeTimestampsAsync(params ScreenViewSystemAudioCapture.AudioBlock[] blocks) =>
        EncodeTimestampsAsync(new ScreenViewSystemAudioCapture.AudioFrameClock(), blocks);

    private static async Task<uint[]> EncodeTimestampsAsync(
        ScreenViewSystemAudioCapture.AudioFrameClock clock,
        params ScreenViewSystemAudioCapture.AudioBlock[] blocks)
    {
        var queue = Channel.CreateUnbounded<ScreenViewSystemAudioCapture.AudioBlock>();
        foreach (var block in blocks)
            Assert.True(queue.Writer.TryWrite(block));
        queue.Writer.Complete();

        List<uint> timestamps = [];
        await ScreenViewSystemAudioCapture.EncodeAsync(queue.Reader, clock, (packet, timestamp) =>
        {
            Assert.False(packet.IsEmpty);
            timestamps.Add(timestamp);
            return true;
        }, () => ScreenViewSoundQuality.High, TestContext.Current.CancellationToken);
        return [.. timestamps];
    }

    [Fact]
    public async Task CaptureCompletionLeavesTheNextDeviceChangeAvailableForRecovery()
    {
        Channel<bool> changes = Channel.CreateUnbounded<bool>();

        ScreenViewAudioRunEnd result = await ScreenViewSystemAudioCapture.WaitForCaptureOrDeviceChangeAsync(
            Task.CompletedTask,
            changes.Reader,
            TestContext.Current.CancellationToken);

        Assert.Equal(ScreenViewAudioRunEnd.CaptureStopped, result);
        Assert.True(changes.Writer.TryWrite(true));
        Assert.True(await changes.Reader.ReadAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task CaptureFailureLeavesTheNextDeviceChangeAvailableForRecovery()
    {
        Channel<bool> changes = Channel.CreateUnbounded<bool>();
        Task failed = Task.FromException(new InvalidOperationException("Injected capture failure."));

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            ScreenViewSystemAudioCapture.WaitForCaptureOrDeviceChangeAsync(
                failed,
                changes.Reader,
                TestContext.Current.CancellationToken));

        Assert.True(changes.Writer.TryWrite(true));
        Assert.True(await changes.Reader.ReadAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task DeviceChangeWinsWithoutWaitingForCaptureCompletion()
    {
        Channel<bool> changes = Channel.CreateUnbounded<bool>();
        Assert.True(changes.Writer.TryWrite(true));

        ScreenViewAudioRunEnd result = await ScreenViewSystemAudioCapture.WaitForCaptureOrDeviceChangeAsync(
            Task.Delay(Timeout.InfiniteTimeSpan, TestContext.Current.CancellationToken),
            changes.Reader,
            TestContext.Current.CancellationToken);

        Assert.Equal(ScreenViewAudioRunEnd.DefaultDeviceChanged, result);
    }

    [Fact]
    public async Task WaitHonorsSessionCancellation()
    {
        Channel<bool> changes = Channel.CreateUnbounded<bool>();
        using var cancellation = new CancellationTokenSource();
        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            ScreenViewSystemAudioCapture.WaitForCaptureOrDeviceChangeAsync(
                Task.Delay(Timeout.InfiniteTimeSpan, cancellation.Token),
                changes.Reader,
                cancellation.Token));
    }

    [Fact]
    public void AudioAvailabilityRequiresTheDocumentedNonEmptyBounds()
    {
        Assert.Throws<ArgumentException>(() => ScreenViewRecordEncoder.EncodeAudioAvailability(true, "", "ready"));
        Assert.Throws<ArgumentException>(() => ScreenViewRecordEncoder.EncodeAudioAvailability(true, "audio-ready", ""));
        Assert.Equal(5 + 64 + 512, ScreenViewRecordEncoder.EncodeAudioAvailability(true, new string('c', 64), new string('m', 512)).Length);
    }
}
