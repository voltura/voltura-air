using System.Buffers.Binary;
using NAudio.Wave;
using Concentus;
using Concentus.Enums;
using Concentus.Structs;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed partial class PhoneWebcamAudioLifecycleTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void MicrophoneDecoderHandlesSpeechLossAndResetWithAndWithoutTheBundledCodec(bool native)
    {
        using var decoder = OpusCodecs.CreateMicrophoneDecoder(
            native ? null : Path.Combine(AppContext.BaseDirectory, "missing-codec", "opus.dll"));
        Assert.Equal(!native, decoder is OpusDecoder);
        using var encoder = OpusCodecFactory.CreateEncoder(48_000, 1, OpusApplication.OPUS_APPLICATION_VOIP);
        encoder.Bitrate = 24_000;
        encoder.UseInbandFEC = true;
        encoder.PacketLossPercent = 10;
        var packet = new byte[1275];
        var pcm = new short[960];
        for (int i = 0; i < pcm.Length; i++)
            pcm[i] = (short)(Math.Sin(i * Math.PI / 75) * 10_000);
        var output = new short[1920];
        for (int i = 0; i < 10; i++)
        {
            int length = encoder.Encode(pcm, 960, packet, packet.Length);
            if (i == 3) Assert.Equal(960, decoder.Decode([], output, 960, false));
            if (i == 6) Assert.Equal(960, decoder.Decode(packet.AsSpan(0, length), output, 960, true));
            if (i == 8) decoder.ResetState();
            Assert.Equal(960, decoder.Decode(packet.AsSpan(0, length), output, 960, false));
            Assert.Contains(output, sample => Math.Abs((int)sample) > 500);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PipelineCopiesOnlyDecodedSamplesBeforeReusingItsPcmBuffer(bool startNearCapacity)
    {
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        using var decoder = OpusCodecs.CreateMicrophoneDecoder();
        if (startNearCapacity)
        {
            buffer.AddSamples(new byte[buffer.BufferLength - buffer.WaveFormat.BlockAlign]);
        }
        pipeline.Start();
        var expected = new List<byte>();
        ushort sequence = 0;
        uint timestamp = 0;
        foreach (int samples in new[] { 960, 480, 2880 })
        {
            short[] pcm = Enumerable.Range(0, samples * 2).Select(index => (short)(Math.Sin(index * 0.1) * 12000)).ToArray();
            byte[] encoded = new byte[1275];
            int length = encoder.Encode(pcm, samples, encoded, encoded.Length);
            short[] decoded = new short[5760 * 2];
            int decodedSamples = decoder.Decode(encoded.AsSpan(0, length), decoded, 5760, false);
            byte[] expectedFrame = new byte[decodedSamples * 2 * sizeof(short)];
            Buffer.BlockCopy(decoded, 0, expectedFrame, 0, expectedFrame.Length);
            expected.AddRange(expectedFrame);
            pipeline.Submit(CreateRtpPacket(sequence++, timestamp, encoded.AsSpan(0, length)));
            timestamp += (uint)samples;
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            while (buffer.BufferedBytes != expected.Count)
                await Task.Delay(10, timeout.Token);
        }
        byte[] actual = new byte[expected.Count];
        Assert.Equal(actual.Length, buffer.Read(actual));
        Assert.Equal(expected.ToArray(), actual);
        Assert.Equal(0, buffer.BufferedBytes);
    }

    [Fact]
    public async Task PaddingProbesDoNotCountAsInvalidAudioPackets()
    {
        var player = new FakePlayer();
        await using PhoneWebcamAudioPipeline pipeline = PhoneWebcamAudioPipeline.CreateForTest(player);
        int failures = 0;
        pipeline.Failed += (_, _) => failures++;
        byte[] padding = [0xa0, 111, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 2];
        for (int index = 0; index < 60; index++) pipeline.Submit(padding);
        Assert.Equal(0, failures);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UnexpectedRtpPayloadTypeCannotAdvanceTheOpusSequence(bool padding)
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        pipeline.Start();

        pipeline.Submit(CreateRtpPacket(1, 0, Encode(encoder, samples)));
        await AssertBufferedAudioAsync(buffer, frameBytes);
        byte[] unrelated = padding
            ? CreateRtpPacket(3, 0, [0, 2], padding: true)
            : CreateRtpPacket(3, samples * 2, Encode(encoder, samples * 2));
        unrelated[1] = 110;
        pipeline.Submit(unrelated);
        byte[] nextOpus = CreateRtpPacket(2, samples, Encode(encoder, samples));
        nextOpus[1] |= 0x80;
        pipeline.Submit(nextOpus);

        await AssertBufferedAudioAsync(buffer, frameBytes * 2);
    }

    [Theory]
    [InlineData(2, 280_000)]
    [InlineData(4, 140_000)]
    public async Task OpusPacketCanContainSeveralFramesWithinTheRtpDatagramLimit(int frames, int bitrate)
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        encoder.Bitrate = bitrate;
        encoder.UseVBR = false;
        byte[] frame = Encode(encoder, samples);
        var repacketizer = new OpusRepacketizer();
        for (int i = 0; i < frames; ++i)
            Assert.Equal(OpusError.OPUS_OK, repacketizer.AddPacket(frame, 0, frame.Length));
        byte[] opus = new byte[PhoneWebcamWebRtcPeer.MaximumAudioRtpPacketBytes];
        int length = repacketizer.CreatePacket(opus, 0, opus.Length);
        Assert.True(length > 1275);
        byte[] rtp = CreateRtpPacket(1, 0, opus.AsSpan(0, length));
        Assert.True(rtp.Length <= PhoneWebcamWebRtcPeer.MaximumAudioRtpPacketBytes);

        pipeline.Start();
        pipeline.Submit(rtp);

        await AssertBufferedAudioAsync(buffer, frameBytes * frames);
    }

    [Theory]
    [InlineData(false, false, 3)]
    [InlineData(true, false, 2)]
    [InlineData(false, true, 1)]
    public async Task PipelineConcealsOnlyUnplayedShortLossAcrossRtpRollover(
        bool paddingInsteadOfLoss, bool playbackAlreadyDrained, int expectedFrames)
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        const uint initialTimestamp = uint.MaxValue - samples + 1;
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        byte[] firstFrame = Encode(encoder, samples);
        byte[] nextFrame = Encode(encoder, samples);
        pipeline.Start();
        pipeline.Submit(CreateRtpPacket(ushort.MaxValue, initialTimestamp, firstFrame));
        await AssertBufferedAudioAsync(buffer, frameBytes);
        if (playbackAlreadyDrained) Assert.Equal(frameBytes, buffer.Read(new byte[frameBytes]));

        if (paddingInsteadOfLoss)
            pipeline.Submit(CreateRtpPacket(0, 0, [0, 2], padding: true));
        pipeline.Submit(CreateRtpPacket(1, samples, nextFrame));

        await AssertBufferedAudioAsync(buffer, frameBytes * expectedFrames);
    }

    [Fact]
    public async Task ConcealmentDoesNotEvictQueuedSpeechWhenOnlyTheLiveFrameFits()
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using var pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using var encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_VOIP);
        using var reference = OpusCodecs.CreateMicrophoneDecoder();
        var decoded = new short[samples * 2];
        var expected = new byte[buffer.BufferLength];
        pipeline.Start();
        for (ushort i = 0; i <= 10; i++)
        {
            byte[] frame = Encode(encoder, samples);
            if (i == 9) continue; // Lost 20 ms while 180 ms of real speech is pending.
            if (i == 10) reference.Decode(frame, decoded, samples, true);
            Assert.Equal(samples, reference.Decode(frame, decoded, samples, false));
            int length = (Math.Min((int)i, 9) + 1) * frameBytes;
            Buffer.BlockCopy(decoded, 0, expected, length - frameBytes, frameBytes);
            pipeline.Submit(CreateRtpPacket(i, (uint)i * samples, frame));
            await AssertBufferedAudioAsync(buffer, length);
        }
        byte[] played = new byte[buffer.BufferLength];
        Assert.Equal(played.Length, buffer.Read(played));
        Assert.Equal(expected, played);
    }

    [Fact]
    public async Task RecentDuplicateOrLatePacketsDoNotReplaySpeech()
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        byte[] first = CreateRtpPacket(ushort.MaxValue, 0, Encode(encoder, samples));
        byte[] next = CreateRtpPacket(0, samples, Encode(encoder, samples * 2));
        pipeline.Submit(first);
        pipeline.Submit(next);
        pipeline.Submit(next);
        pipeline.Submit(first);
        pipeline.Start();
        await AssertBufferedAudioAsync(buffer, frameBytes * 3);
    }

    [Theory]
    [InlineData(3, 960, 3)]
    [InlineData(4, 480, 1)]
    [InlineData(5, 960, 2)]
    [InlineData(2, 1920, 1)]
    [InlineData(2, 2880, 1)]
    public async Task MicrophoneDecodesShortBurstsInOrderAndRestartsAtNewestOnOverrun(
        int packets, int samples, int retained)
    {
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using var pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using var encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        using var reference = OpusCodecs.CreateMicrophoneDecoder();
        var expected = new short[retained * samples * 2];
        int written = 0;
        ushort sequence = ushort.MaxValue - 1;
        uint timestamp = uint.MaxValue - (uint)samples + 1;

        // Queue before Start to simulate a busy decoder without depending on thread timing.
        for (int i = 0; i < packets; ++i)
        {
            byte[] frame = Encode(encoder, samples);
            pipeline.Submit(CreateRtpPacket(sequence++, timestamp, frame));
            timestamp = unchecked(timestamp + (uint)samples);
            if (i == 0) pipeline.Submit(CreateRtpPacket(sequence++, timestamp, [0, 2], padding: true));
            if (i >= packets - retained)
            {
                Assert.Equal(samples, reference.Decode(frame, expected.AsSpan(written), samples, false));
                written += samples * 2;
            }
        }

        pipeline.Start();
        byte[] played = new byte[expected.Length * sizeof(short)];
        await AssertBufferedAudioAsync(buffer, played.Length);
        Assert.Equal(played.Length, buffer.Read(played));
        Assert.Equal(System.Runtime.InteropServices.MemoryMarshal.AsBytes(expected.AsSpan()).ToArray(), played);
        Assert.Equal(TimeSpan.FromMilliseconds(200), buffer.BufferDuration);
    }

    [Fact]
    public async Task MicrophoneUsesInBandRecoveryWithoutDelayingTheNextPacket()
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using var pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using var encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_VOIP);
        encoder.Bitrate = 32_000;
        encoder.ForceChannels = 1;
        encoder.UseInbandFEC = true;
        encoder.PacketLossPercent = 15;
        using var reference = OpusCodecs.CreateMicrophoneDecoder();
        using var concealment = OpusCodecs.CreateMicrophoneDecoder();
        var expected = new short[samples * 2 * 3];
        var predicted = new short[samples * 2];
        pipeline.Start();
        for (ushort i = 0; i < 3; i++)
        {
            byte[] frame = Encode(encoder, samples);
            Assert.Equal(samples, reference.Decode(frame, expected, samples, false));
            Assert.Equal(samples, concealment.Decode(frame, predicted, samples, false));
            pipeline.Submit(CreateRtpPacket(i, (uint)i * samples, frame));
            await AssertBufferedAudioAsync(buffer, frameBytes);
            if (i < 2) buffer.ClearBuffer();
        }

        _ = Encode(encoder, samples); // Lost in transit.
        byte[] next = Encode(encoder, samples);
        Assert.Equal(samples, reference.Decode(next, expected.AsSpan(samples * 2), samples, true));
        Assert.Equal(samples, concealment.Decode([], predicted, samples, false));
        Assert.False(expected.AsSpan(samples * 2, samples * 2).SequenceEqual(predicted));
        Assert.Equal(samples, reference.Decode(next, expected.AsSpan(samples * 4), samples, false));
        pipeline.Submit(CreateRtpPacket(4, 4 * samples, next));

        await AssertBufferedAudioAsync(buffer, 3 * frameBytes);
        var played = new byte[3 * frameBytes];
        Assert.Equal(played.Length, buffer.Read(played));
        Assert.Equal(System.Runtime.InteropServices.MemoryMarshal.AsBytes(expected.AsSpan()).ToArray(), played);
    }

    [Fact]
    public async Task CorruptOpusPacketDoesNotTerminatePlaybackAndConcealsTheShortLoss()
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        int failures = 0;
        pipeline.Failed += (_, _) => Interlocked.Increment(ref failures);
        pipeline.Start();

        pipeline.Submit(CreateRtpPacket(1, 0, Encode(encoder, samples)));
        await AssertBufferedAudioAsync(buffer, frameBytes);
        pipeline.Submit(CreateRtpPacket(3, samples * 2, [0x03]));
        // Concealment for the missing packet confirms the decoder has taken the corrupt packet from the queue.
        await AssertBufferedAudioAsync(buffer, frameBytes * 2);
        pipeline.Submit(CreateRtpPacket(4, samples * 3, Encode(encoder, samples)));

        await AssertBufferedAudioAsync(buffer, frameBytes * 4);
        Assert.Equal(0, Volatile.Read(ref failures));
    }

    [Fact]
    public async Task ConsecutiveCorruptOpusPacketsShareOneConcealmentBudget()
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        pipeline.Start();
        pipeline.Submit(CreateRtpPacket(1, 0, Encode(encoder, samples)));
        await AssertBufferedAudioAsync(buffer, frameBytes);

        // There is one lost packet followed by three corrupted packets, for an 80 ms gap overall.
        for (ushort sequence = 3; sequence <= 5; sequence++)
        {
            pipeline.Submit(CreateRtpPacket(sequence, (uint)(sequence - 1) * samples, [0x03]));
            await AssertBufferedAudioAsync(buffer, frameBytes * (sequence - 1));
        }

        pipeline.Submit(CreateRtpPacket(6, samples * 5, Encode(encoder, samples)));

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while (buffer.BufferedBytes != frameBytes) await Task.Delay(10, timeout.Token);
    }

    [Fact]
    public async Task ALongDiscontinuityDiscardsOldAudioAndRestartsFromTheNewestFrame()
    {
        const int samples = 960;
        const int frameBytes = samples * 2 * sizeof(short);
        var factory = new FakeDeviceFactory(new FakeRecorder());
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        using IOpusEncoder encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_AUDIO);
        pipeline.Start();
        pipeline.Submit(CreateRtpPacket(1, 20_000, Encode(encoder, samples)));
        await AssertBufferedAudioAsync(buffer, frameBytes);

        byte[] newest = Encode(encoder, samples * 2);
        pipeline.Submit(CreateRtpPacket(6, 29_600, newest));
        await AssertBufferedAudioAsync(buffer, frameBytes * 2);

        using var fresh = OpusCodecs.CreateMicrophoneDecoder();
        var expected = new short[5760 * 2];
        int decodedSamples = fresh.Decode(newest, expected, 5760, false);
        Assert.Equal(samples * 2, decodedSamples);
        var expectedBytes = new byte[frameBytes * 2];
        Buffer.BlockCopy(expected, 0, expectedBytes, 0, expectedBytes.Length);
        var actual = new byte[expectedBytes.Length];
        Assert.Equal(actual.Length, buffer.Read(actual));
        Assert.Equal(expectedBytes, actual);
    }

    private static async Task AssertBufferedAudioAsync(BufferedWaveProvider buffer, int length)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while (buffer.BufferedBytes < length) await Task.Delay(10, timeout.Token);
        Assert.Equal(length, buffer.BufferedBytes);
    }

    private static byte[] Encode(IOpusEncoder encoder, int samples)
    {
        short[] tone = Enumerable.Range(0, samples * 2).Select(index => (short)(Math.Sin(index * 0.1) * 12000)).ToArray();
        byte[] encoded = new byte[1275];
        int length = encoder.Encode(tone, samples, encoded, encoded.Length);
        return encoded[..length];
    }

    private static byte[] CreateRtpPacket(ushort sequence, uint timestamp, ReadOnlySpan<byte> payload, bool padding = false)
    {
        byte[] rtp = new byte[12 + payload.Length];
        rtp[0] = padding ? (byte)0xa0 : (byte)0x80;
        rtp[1] = 111;
        BinaryPrimitives.WriteUInt16BigEndian(rtp.AsSpan(2), sequence);
        BinaryPrimitives.WriteUInt32BigEndian(rtp.AsSpan(4), timestamp);
        payload.CopyTo(rtp.AsSpan(12));
        return rtp;
    }
}
