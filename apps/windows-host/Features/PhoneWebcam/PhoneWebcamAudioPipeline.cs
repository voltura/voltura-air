using System.Threading.Channels;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.InteropServices;
using Concentus;
using Concentus.Enums;
using Concentus.Structs;
using NAudio.Wave;

namespace VolturaAir.Host.Features.PhoneWebcam;

[SuppressMessage("Usage", "CA2213:Disposable fields should be disposed", Justification = "The shared retirement task disposes the cancellation source after the decoder and device stop.")]
internal sealed class PhoneWebcamAudioPipeline : IAsyncDisposable
{
    private const int SampleRate = OpusCodecs.SampleRate;
    private const int Channels = OpusCodecs.Channels;
    private const int MaximumFrameSamplesPerChannel = 5760;
    private const int OpusFrameStep = SampleRate / 400; // 2.5 milliseconds
    private const int MaximumConcealmentSamples = SampleRate * 60 / 1000;
    private const int MaximumBurstPackets = 3;
    private const int MaximumBurstSamples = SampleRate * 60 / 1000;
    private const int MaximumInvalidPacketStreak = 50;
    private static readonly TimeSpan MaximumBufferedAudio = TimeSpan.FromMilliseconds(200);
    private readonly Channel<EncodedAudioPacket> _packets = Channel.CreateBounded<EncodedAudioPacket>(MaximumBurstPackets);
    private readonly Lock _packetGate = new();
    private readonly Lock _lifecycleGate = new();
    private readonly TaskCompletionSource _startFinished = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly CancellationTokenSource _cancellation = new();
    private readonly IPhoneWebcamAudioPlayer _output;
    private readonly BufferedWaveProvider _buffer;
    private Task? _worker;
    private Task? _disposal;
    private bool _started;
    private int _failed;
    private int _invalidPacketStreak;
    private int _disposed;
    private ushort? _expectedSequence;
    private long _receivedAudioPackets;
    private long _receivedSamples;
    private bool _transportGap;

    private PhoneWebcamAudioPipeline(
        IPhoneWebcamAudioPlayer output,
        BufferedWaveProvider buffer)
    {
        _output = output;
        _buffer = buffer;
        _output.Stopped += OnPlaybackStopped;
    }

    internal static async Task<PhoneWebcamAudioPipeline> CreateAsync(
        IPhoneWebcamAudioTarget target,
        IPhoneWebcamAudioDeviceFactory? deviceFactory = null)
    {
        var buffer = new BufferedWaveProvider(
            new WaveFormat(SampleRate, 16, Channels),
            MaximumBufferedAudio)
        {
            DiscardOnBufferOverflow = true,
            ReadFully = true
        };
        IPhoneWebcamAudioPlayer output = await (deviceFactory ?? PhoneWebcamAudioDeviceFactory.Instance)
            .CreateCablePlayerAsync(target, buffer)
            .ConfigureAwait(false);
        return new PhoneWebcamAudioPipeline(output, buffer);
    }

    internal static PhoneWebcamAudioPipeline CreateForTest(IPhoneWebcamAudioPlayer output) =>
        new(output, new BufferedWaveProvider(
            new WaveFormat(SampleRate, 16, Channels),
            MaximumBufferedAudio)
        {
            DiscardOnBufferOverflow = true,
            ReadFully = true
        });

    internal event EventHandler? Failed;

    internal void Start()
    {
        lock (_lifecycleGate)
        {
            ObjectDisposedException.ThrowIf(_disposed != 0, this);
            if (_started) return;
            _started = true;
        }

        try
        {
            _output.Play();
            if (Volatile.Read(ref _disposed) == 0 && Volatile.Read(ref _failed) == 0)
                _worker = Task.Run(ProcessAsync);
        }
        finally
        {
            _startFinished.TrySetResult();
        }
    }

    internal void Submit(byte[] packet)
    {
        if (Volatile.Read(ref _disposed) != 0 || Volatile.Read(ref _failed) != 0) return;
        if (packet.Length > PhoneWebcamWebRtcPeer.MaximumAudioRtpPacketBytes ||
            !RtpPacket.TryRead(packet, out RtpPacketHeader header) ||
            (packet[1] & 0x7f) != PhoneWebcamWebRtcPeer.OpusPayloadType)
        {
            if (Interlocked.Increment(ref _invalidPacketStreak) >= MaximumInvalidPacketStreak) ReportFailure();
            return;
        }
        // The peer supplies an owned copy of the native RTP datagram.
        ReadOnlyMemory<byte> payload = packet.AsMemory(header.PayloadOffset, header.PayloadLength);
        lock (_packetGate)
        {
            if (Volatile.Read(ref _disposed) != 0 || Volatile.Read(ref _failed) != 0) return;
            int offset = RtpPacket.SequenceOffset(header.Sequence, _expectedSequence);
            if (RtpPacket.IsLate(offset)) return;
            _expectedSequence = unchecked((ushort)(header.Sequence + 1));
            _transportGap |= offset != 0;
            if (payload.IsEmpty) return;

            Interlocked.Exchange(ref _invalidPacketStreak, 0);
            // Count bundled frames too. Invalid packets still go through the decoder's
            // corruption handling and occupy a packet slot regardless of duration.
            int samples = Math.Max(0, OpusPacketInfo.GetNumSamples(payload.Span, SampleRate));
            long number = ++_receivedAudioPackets;
            if (_packets.Reader.TryPeek(out var oldest) &&
                (number - oldest.Number >= MaximumBurstPackets ||
                 _receivedSamples + samples - oldest.StartSample > MaximumBurstSamples))
            {
                // Only Submit writes under this gate. A real overrun drops the backlog
                // and the decoder observes the local skip via the packet number.
                DiscardPendingPackets();
            }
            _packets.Writer.TryWrite(new EncodedAudioPacket(payload, header.Timestamp, number, _receivedSamples, samples, _transportGap));
            _receivedSamples += samples;
            _transportGap = false;
        }
    }

    private async Task ProcessAsync()
    {
        try
        {
            using var decoder = OpusCodecs.CreateMicrophoneDecoder();
            var pcm = new short[MaximumFrameSamplesPerChannel * Channels];
            long previousPacket = 0;
            bool haveTimestamp = false;
            int corruptPacketStreak = 0;
            int concealedSinceDecodedPacket = 0;
            uint expectedTimestamp = 0;
            await foreach (EncodedAudioPacket packet in _packets.Reader.ReadAllAsync(_cancellation.Token).ConfigureAwait(false))
            {
                if (Volatile.Read(ref _disposed) != 0 || Volatile.Read(ref _failed) != 0) break;
                bool skippedLocally = previousPacket != 0 && packet.Number != previousPacket + 1;
                previousPacket = packet.Number;
                if (haveTimestamp)
                {
                    int gap = unchecked((int)(packet.Timestamp - expectedTimestamp));
                    if (skippedLocally || gap < 0 || gap > MaximumConcealmentSamples - concealedSinceDecodedPacket ||
                        gap % OpusFrameStep != 0)
                    {
                        decoder.ResetState();
                        _buffer.ClearBuffer();
                        haveTimestamp = false;
                    }
                    else if (gap > 0 && (packet.TransportGap || corruptPacketStreak != 0))
                    {
                        int concealedSamples = RecoverMissingSamples(decoder, packet.Payload.Span, pcm, gap);
                        // An empty device buffer has already begun supplying silence for the gap.
                        // Never let concealment crowd out the real packet and flush queued speech.
                        int buffered = _buffer.BufferedBytes;
                        int needed = (concealedSamples + packet.Samples) * Channels * sizeof(short);
                        if (buffered > 0 && needed <= _buffer.BufferLength - buffered)
                            WritePcm(pcm, concealedSamples);
                        concealedSinceDecodedPacket += gap;
                        expectedTimestamp = packet.Timestamp;
                    }
                }

                int samplesPerChannel;
                try
                {
                    samplesPerChannel = decoder.Decode(packet.Payload.Span, pcm, MaximumFrameSamplesPerChannel, false);
                }
                catch (OpusException exception) when (exception.OpusErrorCode == OpusError.OPUS_INVALID_PACKET)
                {
                    samplesPerChannel = 0;
                }
                if (samplesPerChannel <= 0)
                {
                    if (++corruptPacketStreak < MaximumInvalidPacketStreak) continue;
                    ReportFailure();
                    break;
                }
                corruptPacketStreak = 0;
                concealedSinceDecodedPacket = 0;
                WritePcm(pcm, samplesPerChannel);
                haveTimestamp = true;
                expectedTimestamp = unchecked(packet.Timestamp + (uint)samplesPerChannel);
            }
        }
        catch (OperationCanceledException) when (_cancellation.IsCancellationRequested)
        {
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            ReportFailure();
        }
    }

    private static int RecoverMissingSamples(IOpusDecoder decoder, ReadOnlySpan<byte> nextPacket, Span<short> pcm, int gap)
    {
        // The next packet is already here. Opus can use its in-band redundancy for the
        // missing speech and otherwise falls back to ordinary loss concealment.
        if (gap % (SampleRate / 100) == 0)
        {
            try
            {
                int recovered = decoder.Decode(nextPacket, pcm, gap, true);
                if (recovered > 0) return recovered;
            }
            catch (OpusException exception) when (exception.OpusErrorCode == OpusError.OPUS_INVALID_PACKET)
            {
                // Conceal the gap separately. Normal decoding still accounts for the corrupt packet.
            }
        }
        return decoder.Decode([], pcm, gap, false);
    }

    private void WritePcm(ReadOnlySpan<short> pcm, int samplesPerChannel)
    {
        if (samplesPerChannel <= 0 || Volatile.Read(ref _disposed) != 0) return;
        ReadOnlySpan<byte> bytes = MemoryMarshal.AsBytes(pcm[..(samplesPerChannel * Channels)]);
        if (bytes.Length > _buffer.BufferLength - _buffer.BufferedBytes) _buffer.ClearBuffer();
        _buffer.AddSamples(bytes);
    }

    private void DiscardPendingPackets()
    {
        while (_packets.Reader.TryRead(out _)) { }
    }

    private readonly record struct EncodedAudioPacket(
        ReadOnlyMemory<byte> Payload, uint Timestamp, long Number, long StartSample, int Samples, bool TransportGap);

    private void OnPlaybackStopped(object? sender, PhoneWebcamAudioStoppedEventArgs args)
    {
        if (Volatile.Read(ref _disposed) == 0)
        {
            ReportFailure();
        }
    }

    private void ReportFailure()
    {
        if (Volatile.Read(ref _disposed) == 0 && Interlocked.Exchange(ref _failed, 1) == 0)
        {
            Failed?.Invoke(this, EventArgs.Empty);
        }
    }

    public ValueTask DisposeAsync()
    {
        lock (_lifecycleGate)
        {
            if (_disposal is null)
            {
                Volatile.Write(ref _disposed, 1);
                if (!_started) _startFinished.TrySetResult();
                _packets.Writer.TryComplete();
                // Playback may report its failure from a native callback.
                _disposal = Task.Run(DisposeCoreAsync);
            }
            return new ValueTask(_disposal);
        }
    }

    private async Task DisposeCoreAsync()
    {
        try
        {
            await _startFinished.Task.ConfigureAwait(false);
            await _cancellation.CancelAsync().ConfigureAwait(false);
            if (_worker is not null) await _worker.ConfigureAwait(false);
        }
        finally
        {
            DiscardPendingPackets();
            _output.Stopped -= OnPlaybackStopped;
            _buffer.ClearBuffer();
            try
            {
                _output.Stop();
            }
            catch (Exception exception) when (exception is not OutOfMemoryException)
            {
            }
            try
            {
                await _output.DisposeAsync().ConfigureAwait(false);
            }
            catch (Exception exception) when (exception is not OutOfMemoryException)
            {
            }
            finally
            {
                _cancellation.Dispose();
            }
        }
    }
}
