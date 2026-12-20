using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed class RelayHostConnectionTests
{
    [Fact]
    public async Task PeerClosePreservesNumericReasonWithoutLoggingPeerDescription()
    {
        using var socket = new FragmentedWebSocket(new Frame([], WebSocketMessageType.Close, true))
        {
            ReportedCloseStatus = (WebSocketCloseStatus)1011,
            ReportedCloseDescription = "private route and reconnect proof"
        };
        Assert.Null(await RelayHostConnection.ReceiveRelayEnvelopeAsync(socket,
            new byte[RelayEnvelope.MaximumEncodedBytes], CancellationToken.None));

        AppLogEntry entry = RelayHostConnection.CreateConnectionEndLog(socket, "receive", TimeSpan.FromSeconds(12), null);
        Assert.Equal("peer-close", entry.Code);
        Assert.Equal("closed", entry.Action);
        Assert.Contains("phase=receive ageMs=12000", entry.Detail);
        Assert.Contains("closeCode=1011", entry.Detail);
        Assert.DoesNotContain("private", JsonSerializer.Serialize(entry), StringComparison.Ordinal);
    }

    [Fact]
    public void AbruptSocketFailurePreservesErrorCategoryWithoutExceptionText()
    {
        using var socket = new FragmentedWebSocket();
        socket.Abort();
        var error = new WebSocketException(WebSocketError.ConnectionClosedPrematurely, "private token and typed text");
        AppLogEntry entry = RelayHostConnection.CreateConnectionEndLog(socket, "receive", TimeSpan.FromMinutes(15), error);

        Assert.Equal("websocket", entry.Code);
        Assert.Equal("failed", entry.Outcome);
        Assert.Contains("state=Aborted", entry.Detail);
        Assert.Contains("websocketError=ConnectionClosedPrematurely", entry.Detail);
        Assert.Contains("ageMs=900000", entry.Detail);
        Assert.DoesNotContain("private", JsonSerializer.Serialize(entry), StringComparison.Ordinal);
    }

    [Fact]
    public void MalformedEnvelopeIsDistinguishedFromNetworkFailure()
    {
        using var socket = new FragmentedWebSocket();
        AppLogEntry entry = RelayHostConnection.CreateConnectionEndLog(socket, "receive", TimeSpan.Zero,
            new InvalidDataException("private envelope content"));
        Assert.Equal("protocol-data", entry.Code);
        Assert.DoesNotContain("private", JsonSerializer.Serialize(entry), StringComparison.Ordinal);
    }

    public static TheoryData<string> MalformedTurnResponses => new()
    {
        "[]",
        ValidTurnResponse.Replace("\"allowed\": true", "\"allowed\": \"true\"", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"expiresAt\": \"2026-08-04T20:00:00Z\"", "\"expiresAt\": true", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"iceServers\": [{", "\"iceServers\": [true, {", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"username\": \"user\"", "\"username\": 5", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"credential\": \"secret\"", "\"credential\": false", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"urls\": [\"turns:turn.example.com:443?transport=tcp\"]", "\"urls\": [false]", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"forcedQuality\": null", "\"forcedQuality\": {}", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"usageBytes\": 0", "\"usageBytes\": \"0\"", StringComparison.Ordinal),
        ValidTurnResponse.Replace("\"checkedAt\": \"2026-08-03T20:00:00Z\"", "\"checkedAt\": 7", StringComparison.Ordinal)
    };

    [Theory]
    [MemberData(nameof(MalformedTurnResponses))]
    public async Task MalformedTurnValueKindsReturnUnavailableWithoutThrowing(string json)
    {
        await using var connection = CreateConnection();
        using var document = JsonDocument.Parse(json);

        var configuration = connection.ParseTurnConfiguration(document.RootElement, RelayScreenQuality.Standard);

        Assert.Null(configuration);
    }

    [Fact]
    public async Task ValidCustomTurnConfigurationStillParses()
    {
        await using var connection = CreateConnection();
        using var document = JsonDocument.Parse(ValidTurnResponse);

        var configuration = Assert.IsType<RelayTurnConfiguration>(
            connection.ParseTurnConfiguration(document.RootElement, RelayScreenQuality.Standard));

        Assert.Equal(RelayScreenQuality.Standard, configuration.EffectiveQuality);
        Assert.Single(configuration.IceServers);
    }

    [Fact]
    public async Task OfficialTurnConfigurationRequiresProviderCutoffWhileCustomRelayDoesNot()
    {
        await using var official = CreateConnection(RelayEndpointDescriptor.Official());
        await using var custom = CreateConnection();
        using var withoutCutoff = JsonDocument.Parse(ValidTurnResponse);
        using var withCutoff = JsonDocument.Parse(
            ValidTurnResponse
                .Replace("\"checkedAt\": \"2026-08-03T20:00:00Z\",", "\"checkedAt\": \"2026-08-03T20:00:00Z\",\n          \"usageWarningBytes\": 800000000000,\n          \"usageCutoffBytes\": 850000000000,", StringComparison.Ordinal)
                .Replace("turns:turn.example.com:443?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp", StringComparison.Ordinal));

        Assert.Null(official.ParseTurnConfiguration(withoutCutoff.RootElement, RelayScreenQuality.Standard));
        RelayTurnConfiguration officialConfiguration = Assert.IsType<RelayTurnConfiguration>(
            official.ParseTurnConfiguration(withCutoff.RootElement, RelayScreenQuality.Standard));
        Assert.NotNull(custom.ParseTurnConfiguration(withoutCutoff.RootElement, RelayScreenQuality.Standard));
        RelayTurnConfiguration customConfiguration = Assert.IsType<RelayTurnConfiguration>(
            custom.ParseTurnConfiguration(withCutoff.RootElement, RelayScreenQuality.Standard));
        Assert.Equal(850_000_000_000, officialConfiguration.CutoffBytes);
        Assert.Null(customConfiguration.WarningBytes);
        Assert.Null(customConfiguration.CutoffBytes);
    }

    [Theory]
    [InlineData(true, "file-transfer", true)]
    [InlineData(false, "file-transfer", false)]
    [InlineData(true, "terminal", true)]
    [InlineData(false, "terminal", false)]
    [InlineData(true, null, false)]
    public void OnlyOfficialFileTransferQuotaResponsesUseVolturaQuotaFailure(bool isOfficial, string? purpose, bool expected)
    {
        Assert.Equal(expected, RelayHostConnection.IsOfficialFileTransferQuotaRejection(
            isOfficial, HttpStatusCode.TooManyRequests, purpose));
    }

    [Theory]
    [InlineData((int)RelayScreenQuality.DataSaver, 2_000_000)]
    [InlineData((int)RelayScreenQuality.Standard, 4_000_000)]
    [InlineData((int)RelayScreenQuality.High, 8_000_000)]
    public void RelayQualityHasTheExpectedSenderCeiling(int qualityValue, int expectedBitrate)
    {
        var quality = (RelayScreenQuality)qualityValue;
        var configuration = new RelayTurnConfiguration([], [], DateTimeOffset.UtcNow.AddMinutes(15), 0, DateTimeOffset.UtcNow, quality);

        Assert.Equal(expectedBitrate, configuration.MaximumBitrate);
    }

    [Theory]
    [InlineData("2026-08-03T19:59:59Z")]
    [InlineData("2026-08-05T20:00:01Z")]
    public async Task RejectsExpiredOrUnreasonablyLongTurnCredentials(string expiresAt)
    {
        await using var connection = CreateConnection();
        using var document = JsonDocument.Parse(
            ValidTurnResponse.Replace("2026-08-04T20:00:00Z", expiresAt, StringComparison.Ordinal));

        Assert.Null(connection.ParseTurnConfiguration(document.RootElement, RelayScreenQuality.Standard));
    }

    [Fact]
    public async Task RejectsUnboundedTurnServerAndUrlCollections()
    {
        await using var connection = CreateConnection();
        var server = """{"urls":["turns:turn.example.com:443?transport=tcp"],"username":"user","credential":"secret"}""";
        var serversRoot = JsonNode.Parse(ValidTurnResponse)!.AsObject();
        var servers = new JsonArray();
        for (var index = 0; index < 9; index++) servers.Add(JsonNode.Parse(server));
        serversRoot["iceServers"] = servers;
        var urlsRoot = JsonNode.Parse(ValidTurnResponse)!.AsObject();
        var urls = new JsonArray();
        for (var index = 0; index < 9; index++) urls.Add("turns:turn.example.com:443?transport=tcp");
        urlsRoot["iceServers"]![0]!["urls"] = urls;

        using var serversDocument = JsonDocument.Parse(serversRoot.ToJsonString());
        using var urlsDocument = JsonDocument.Parse(urlsRoot.ToJsonString());
        Assert.Null(connection.ParseTurnConfiguration(serversDocument.RootElement, RelayScreenQuality.Standard));
        Assert.Null(connection.ParseTurnConfiguration(urlsDocument.RootElement, RelayScreenQuality.Standard));
    }

    [Fact]
    public async Task RejectsTurnResponsesAboveTheBoundBeforeParsing()
    {
        using var content = new ByteArrayContent(new byte[(64 * 1024) + 1]);

        await Assert.ThrowsAsync<InvalidDataException>(() =>
            RelayHostConnection.ReadBoundedJsonAsync(content, CancellationToken.None));
    }

    [Fact]
    public async Task RetryAndStartAreHarmlessAfterDisposal()
    {
        var connection = CreateConnection();
        await connection.DisposeAsync();

        Exception? exception = Record.Exception(() =>
        {
            connection.Retry();
            connection.Start();
        });

        Assert.Null(exception);
    }

    [Fact]
    public async Task StateSubscriberCanDisposeDuringInitialConnectionNotification()
    {
        var connection = CreateConnection();
        var disposalStarted = new TaskCompletionSource<Task>(TaskCreationOptions.RunContinuationsAsynchronously);
        connection.StateChanged += (_, args) =>
        {
            if (args.State == RelayConnectionState.Connecting)
            {
                disposalStarted.TrySetResult(connection.DisposeAsync().AsTask());
            }
        };

        connection.Start();

        Task disposal = await disposalStarted.Task.WaitAsync(TimeSpan.FromSeconds(2));
        await disposal.WaitAsync(TimeSpan.FromSeconds(2));
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("{\"type\":123}")]
    [InlineData("{\"type\":\"relay.host.challenge\",\"challenge\":false}")]
    public async Task InvalidHandshakeValuesAreProtocolFailures(string reply)
    {
        using var identity = RelayRoutingIdentity.CreateEphemeral();
        using var socket = new FragmentedWebSocket(
            new Frame(System.Text.Encoding.UTF8.GetBytes(reply), WebSocketMessageType.Text, true));
        await Assert.ThrowsAsync<InvalidDataException>(() =>
            RelayHostConnection.AuthenticateAsync(socket, identity, 4096, CancellationToken.None));
    }

    [Fact]
    public async Task ReceivesAnExactLimitMessageIntoTheCallerBufferIncludingAnEmptyFinalFragment()
    {
        using var socket = new FragmentedWebSocket(
            new Frame([1, 2], WebSocketMessageType.Binary, false),
            new Frame([], WebSocketMessageType.Binary, false),
            new Frame([3, 4], WebSocketMessageType.Binary, false),
            new Frame([], WebSocketMessageType.Binary, true),
            new Frame([5], WebSocketMessageType.Binary, true));
        var buffer = new byte[4];
        var message = await WebSocketTransport.ReceiveBoundedMessageAsync(
            socket, buffer, WebSocketMessageType.Binary, buffer.Length, CancellationToken.None);
        Assert.True(message.HasValue);
        Assert.True(message.Value.Equals(buffer.AsMemory()));
        Assert.Equal(new byte[] { 1, 2, 3, 4 }, buffer);
        var next = await WebSocketTransport.ReceiveBoundedMessageAsync(
            socket, buffer, WebSocketMessageType.Binary, buffer.Length, CancellationToken.None);
        Assert.Equal(new byte[] { 5 }, next!.Value.ToArray());
    }

    [Fact]
    public async Task FragmentedRelayMessagesRejectChangesOfTypeAndDiscardInterruptedMessages()
    {
        using var mixed = new FragmentedWebSocket(
            new Frame([1], WebSocketMessageType.Binary, false),
            new Frame([2], WebSocketMessageType.Text, true));
        var buffer = new byte[RelayEnvelope.MaximumEncodedBytes];
        await Assert.ThrowsAsync<InvalidDataException>(() =>
            RelayHostConnection.ReceiveRelayEnvelopeAsync(mixed, buffer, CancellationToken.None));

        using var interrupted = new FragmentedWebSocket(
            new Frame([1], WebSocketMessageType.Binary, false),
            new Frame([], WebSocketMessageType.Close, true));
        Assert.Null(await RelayHostConnection.ReceiveRelayEnvelopeAsync(interrupted, buffer, CancellationToken.None));
    }

    [Fact]
    public async Task ReassemblesAFragmentedBinaryRelayEnvelope()
    {
        var expected = new RelayEnvelope(RelayEnvelopeKind.Binary, Guid.NewGuid(), Enumerable.Range(0, 512).Select(value => (byte)value).ToArray());
        var encoded = expected.Encode();
        using var socket = new FragmentedWebSocket(
            new Frame(encoded[..173], WebSocketMessageType.Binary, EndOfMessage: false),
            new Frame(encoded[173..], WebSocketMessageType.Binary, EndOfMessage: true));

        var actual = await RelayHostConnection.ReceiveRelayEnvelopeAsync(
            socket,
            new byte[RelayEnvelope.MaximumEncodedBytes],
            CancellationToken.None);

        Assert.NotNull(actual);
        Assert.Equal(expected.Kind, actual.Kind);
        Assert.Equal(expected.SessionId, actual.SessionId);
        Assert.Equal(expected.Payload, actual.Payload);
    }

    [Fact]
    public async Task RejectsFragmentedRelayMessagesAboveTheExistingBound()
    {
        using var socket = new FragmentedWebSocket(
            new Frame(new byte[40_000], WebSocketMessageType.Binary, EndOfMessage: false),
            new Frame(new byte[30_000], WebSocketMessageType.Binary, EndOfMessage: true));

        await Assert.ThrowsAsync<InvalidDataException>(() => RelayHostConnection.ReceiveRelayEnvelopeAsync(
            socket,
            new byte[RelayEnvelope.MaximumEncodedBytes],
            CancellationToken.None));
    }

    [Fact]
    public void RelayEnvelopeAllowsEncryptionOverheadButNothingMore()
    {
        var maximum = new RelayEnvelope(
            RelayEnvelopeKind.Binary,
            Guid.NewGuid(),
            new byte[RelayEnvelope.MaximumPayloadBytes]);

        var encoded = maximum.Encode();

        Assert.Equal(RelayEnvelope.MaximumEncodedBytes, encoded.Length);
        Assert.True(RelayEnvelope.TryDecode(encoded, out var decoded));
        Assert.Equal(RelayEnvelope.MaximumPayloadBytes, decoded!.Payload.Length);
        Assert.Throws<ArgumentOutOfRangeException>(() => new RelayEnvelope(
            RelayEnvelopeKind.Binary,
            Guid.NewGuid(),
            new byte[RelayEnvelope.MaximumPayloadBytes + 1]).Encode());
    }

    [Fact]
    public async Task SessionCreationFailureClosesTheRelayDevice()
    {
        await using var connection = CreateConnection();
        var sessionId = Guid.NewGuid();

        connection.ProcessRelayEnvelope(
            new RelayEnvelope(RelayEnvelopeKind.Connected, sessionId, new byte[15]),
            CancellationToken.None);

        Assert.Equal(1, connection.PendingDeviceCloseCount);
    }

    [Fact]
    public async Task UnknownDeviceDeliveryClosesTheRelayDevice()
    {
        await using var connection = CreateConnection();
        var sessionId = Guid.NewGuid();

        connection.ProcessRelayEnvelope(
            new RelayEnvelope(RelayEnvelopeKind.Text, sessionId, [1]),
            CancellationToken.None);

        Assert.Equal(1, connection.PendingDeviceCloseCount);
    }

    [Fact]
    public async Task UnknownDeviceCloseIntentsRemainMemoryBoundedWhenTheSenderCannotDrain()
    {
        await using var connection = CreateConnection();

        for (var index = 0; index < 256; index++)
        {
            connection.ProcessRelayEnvelope(
                new RelayEnvelope(RelayEnvelopeKind.Text, Guid.NewGuid(), [1]),
                CancellationToken.None);
        }

        Assert.Equal(64, connection.PendingDeviceCloseCount);
    }

    private static RelayHostConnection CreateConnection(RelayEndpointDescriptor? endpoint = null) => new(
        endpoint ?? new RelayEndpointDescriptor(
            "custom-v1",
            new Uri("https://relay.example.com"),
            new Uri("wss://relay.example.com"),
            SupportsTurn: true),
        RelayRoutingIdentity.CreateEphemeral(),
        (_, _, _, _) => Task.CompletedTask,
        NullAppLog.Instance,
        new FixedTimeProvider(new DateTimeOffset(2026, 8, 3, 20, 0, 0, TimeSpan.Zero)));

    private sealed class FixedTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => utcNow;
    }

    private const string ValidTurnResponse = """
        {
          "allowed": true,
          "forcedQuality": null,
          "usageBytes": 0,
          "checkedAt": "2026-08-03T20:00:00Z",
          "expiresAt": "2026-08-04T20:00:00Z",
          "iceServers": [{
            "urls": ["turns:turn.example.com:443?transport=tcp"],
            "username": "user",
            "credential": "secret"
          }]
        }
        """;

    private sealed record Frame(byte[] Payload, WebSocketMessageType MessageType, bool EndOfMessage);

    private sealed class FragmentedWebSocket(params Frame[] frames) : WebSocket
    {
        private readonly Queue<Frame> _frames = new(frames);
        private int _offset;
        private WebSocketState _state = WebSocketState.Open;

        public WebSocketCloseStatus? ReportedCloseStatus { get; init; }
        public string? ReportedCloseDescription { get; init; }
        public override WebSocketCloseStatus? CloseStatus => ReportedCloseStatus;
        public override string? CloseStatusDescription => ReportedCloseDescription;
        public override WebSocketState State => _state;
        public override string? SubProtocol => null;

        public override void Abort() => _state = WebSocketState.Aborted;
        public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            _state = WebSocketState.Closed;
            return Task.CompletedTask;
        }
        public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken) =>
            CloseAsync(closeStatus, statusDescription, cancellationToken);
        public override void Dispose() => _state = WebSocketState.Closed;
        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken)
        {
            var frame = _frames.Peek();
            int count = Math.Min(frame.Payload.Length - _offset, buffer.Count);
            frame.Payload.AsSpan(_offset, count).CopyTo(buffer.AsSpan());
            _offset += count;
            bool complete = _offset == frame.Payload.Length;
            if (complete)
            {
                _frames.Dequeue();
                _offset = 0;
            }
            return Task.FromResult(new WebSocketReceiveResult(count, frame.MessageType, complete && frame.EndOfMessage));
        }
        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken) =>
            Task.CompletedTask;
    }
}
