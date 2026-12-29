# Architecture

Voltura Air has two runtime halves: a React PWA captures user intent; a Windows
tray host authenticates clients, applies permissions, and performs Windows
operations.

## Dependency direction

```text
mobile app -> feature slices -> shared UI
     \             |
      +---- typed foundation ---- protocol ---- Windows session/policy
                                                   |
                                             platform adapters
```

Mobile source lives under `app`, `features`, `ui`, or `foundation/<domain>`.
Dependencies follow the diagram: UI imports no feature/foundation state;
foundation imports no React presentation; features use public entry points, not
another feature's private files.

The Windows host composes services at startup. Authenticated, bounded messages
move through one validation/policy boundary before focused command handlers and
platform adapters. UI and tray surfaces request lifecycle actions; the runtime
performs startup, rollback, and shutdown.

## Ownership map

| Area                                                                                                                            | Owner                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mobile shell, navigation, safe area, overlays                                                                                   | `app/`                                                                                                                                                                                         |
| Mobile capability UI and feature state                                                                                          | `features/<capability>/`                                                                                                                                                                       |
| Mobile controls and feedback without domain state                                                                               | `ui/`                                                                                                                                                                                          |
| Mobile sockets, protocol, input, persistence, platform                                                                          | `foundation/<domain>/`                                                                                                                                                                         |
| Host composition, rollback, shutdown                                                                                            | `Program` and `WpfHostRuntime`                                                                                                                                                                 |
| ASP.NET/static PWA and session capacity                                                                                         | `WebHostService`                                                                                                                                                                               |
| Secure Direct signaling and controller peer lifecycle                                                                           | Relay Worker `SecureDirectRoomObject`; host `SecureDirectHostConnection`, `SecureDirectSessions`, and `SecureDirectWebSocket`                                                                  |
| Pairing/authenticated session state                                                                                             | `PairingManager`, token authority, registry, store, and session handler                                                                                                                        |
| Persistent PC identity and fresh-pair bootstrap proofs                                                                          | `ScreenViewHostIdentity`, `PairingBootstrapCrypto`, and `PairingManager`                                                                                                                       |
| Framing, socket registration, serialized sends                                                                                  | `WebSocketTransport`                                                                                                                                                                           |
| Portable relay rooms, bounds, and provider contracts                                                                            | `services/relay/src/core`                                                                                                                                                                      |
| Cloudflare and standalone relay adapters                                                                                        | `services/relay/src/cloudflare` and `services/relay/src/standalone`                                                                                                                            |
| Cloud media policy, ICE, credential lifetime and route evidence                                                                  | Host `CloudMedia`, `CloudIceTransport`, `CloudTurnLease` and `LateRelayCandidate`, mobile `foundation/webrtc` and `foundation/diagnostics/mediaDiagnostics.ts`                                    |
| Screen-view tickets, single-viewer arbitration, encrypted records, and capture lifecycle                                        | `ScreenViewCoordinator`, `ScreenViewCrypto`, and `DxgiScreenViewCaptureSource`                                                                                                                 |
| Opaque open-window discovery, action revalidation, and short-lived static previews                                              | `AppsCommandHandler`, `WindowsAppsWindowAdapter`, `AppsPreviewSessionCoordinator`, `AppsWindowPreviewCapture`, and mobile `features/apps`                                                      |
| Phone-webcam producer arbitration, video/audio receive pipelines, explicit local audio monitor, frame pipe, and virtual devices | `PhoneWebcamCoordinator`, `PhoneWebcamVideoPipeline`, `PhoneWebcamAudioPipeline`, `PhoneWebcamAudioMonitor`, `PhoneWebcamAudioTarget`, `PhoneWebcamFeature`, and `Features/PhoneWebcam/Native` |
| Opaque file navigation, Windows file clipboard/Shell actions, persisted panel locations, and serialized mutation work           | `FileManagerService`, its platform/location/journal adapters, and `FileManagerCommandHandler`                                                                                                  |
| Lazy mobile screen renderer and fallback crypto                                                                                 | `features/screen-view/` dynamic import                                                                                                                                                         |
| Coalesced capability/status delivery                                                                                            | `HostStatusBroadcaster` and payload factory                                                                                                                                                    |
| Validated input and focused Windows actions                                                                                     | Command handlers and platform adapters                                                                                                                                                         |
| Host-local simulated activity                                                                                                   | `ActivitySimulationService`, `AppActivitySimulationSettings`, and the narrow activity-pulse sender                                                                                             |
| Custom-screen definitions, editing, assignment, and invocation                                                                  | `CustomScreenStore`, `CustomScreenService`, `Features/CustomScreens`, and `CustomScreenCommandHandler`                                                                                         |
| Settings and persisted data                                                                                                     | Their focused settings/store types; `HostSettingsJsonValue` supplies only the shared bounded exact-shape registry-JSON boundary                                                                |
| Logs and Diagnostics reads                                                                                                      | `AppLog`, file store, and per-view refresh session                                                                                                                                             |
| Usage-statistics consent, identity, counters, sender, and Diagnostics state                                                     | `UsageStatisticsSettings`, `UsageTelemetryService`, typed recorder, session-owned feature bitset, and `Features/Diagnostics/UsageStatisticsController`                                         |
| Usage-statistics ingest, storage, aggregate administration, and cleanup                                                         | `apps/public-site/telemetry` plus the existing Custom Screens administrator/session/CSRF/layout owner                                                                                          |
| Tray, main window, and WPF pages                                                                                                | Tray context, `MainWindow`, and `Features/<feature>`                                                                                                                                           |

`MainWindow` owns only shell composition, navigation, visibility, and
subscriptions needed by visible views. `MainWindow.xaml.cs` is its only
maintained source file; the other partial declaration is WPF-generated. Feature
behavior belongs in a named type under `Features/<feature>` or an existing
service owner, not another window partial.

Menu favorites use `voltura-air.favoriteTools.v1` in browser local storage. Missing, malformed or oversized values yield no favorites. Only known tool IDs in the JSON array apply. Availability is evaluated independently on each PC.

## Resource contract

Every long-lived worker or native resource has one owner, bounded input,
cancellation where possible, deterministic cleanup, and a shutdown wait. Startup
rollback and shutdown release composition-owned resources in reverse order.

| Resource family                             | Required ownership                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sockets and status                          | Each socket serializes sends with a timeout. One capacity-one worker coalesces status requests. Each socket has at most one status send and one pending refresh. Shutdown awaits active work.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Screen capture and stream                   | The coordinator owns one expiring WebRTC offer or active viewer. The capture source owns one DXGI duplication session, D3D11 conversion resources, and hardware Media Foundation H.264 encoder. The peer owns its RTP track, DTLS data channel, ICE state, retransmission buffer, and native libdatachannel handles. Native resources are released on stop, switch, revocation, loss, or shutdown.                                                                                                                                                                                                                                                                                                                                                                                             |
| Apps discovery and previews                 | The command handler owns connection-scoped revision/opaque-ID maps and at most one host-wide short-lived preview session. The Windows adapter performs bounded current-session/current-desktop discovery, native-identity and current-permission action revalidation, and one in-memory capture at a time. The Apps preview peer coalesces its bounded inbound request slot to the newest visible-card request. Mobile owns the Apps peer, binary assembly buffers, object URLs, carousel listeners, shared input-foundation momentum scroller, and explicit entry/action/background-return refreshes. Closing, disconnect, permission loss, replacement, failure, or shutdown releases the complete preview chain; no worker, timer, discovery, capture, or peer exists while Apps is closed. |
| Phone webcam                                | The coordinator owns one expiring offer or active phone producer. The peer owns receive-only H.264 and optional Opus RTP plus ICE/TURN resources; duration-bounded pipelines own depacketization, Media Foundation/Concentus decode, and exact-endpoint WASAPI output. The Windows page may explicitly own one duration-bounded `CABLE Output`-to-default-speakers monitor while an audio track is active. The feature owns one latest decoded frame and authenticated versioned pipe; the Frame Server media source owns fixed 1920 x 1080 NV12 consumer output. Stop, hiding, revocation, loss, removal, and shutdown release their complete ownership chains.                                                                                                                               |
| Native input, Awake, and simulated activity | Input is decoded once and dispatched in order. Native calls have bounded callers; late completion reconciles before more work. Awake uses `IAwakeService`, never power-plan changes or elevation. Optional simulated activity owns one fixed-delay loop while enabled, probes input availability without waiting, releases the input gate before its one-event native call, and is disposed before the shared injector.                                                                                                                                                                                                                                                                                                                                                                        |
| Logs and files                              | Producers use bounded non-blocking queues. Filesystem work stays off input/UI loops. Stores validate bounds and content, replace atomically, and preserve the last complete state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Usage statistics                            | While disabled there is no accumulator, channel, worker, timer, or HTTP work. While enabled the runtime owns one fixed saturating accumulator, one capacity-one batch channel, separate scheduler/sender tasks, one in-flight retrying batch, five-second cancellable HTTPS attempts, and one shutdown-only final five-second attempt. Disable publishes the cached false state before cancellation and clears every unsent owner; graceful shutdown sends the active accumulator once, while crashes or power loss can lose unsent counters.                                                                                                                                                                                                                                                  |
| WPF and tray                                | Dispatcher work is owned and bounded. Timers, hooks, subscriptions, icons, windows, and refresh sessions are released on unload/shutdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Mobile effects                              | Each effect releases sockets, listeners, timers, pointer capture, animation frames, and speech events it acquires. Delayed clipboard, playback, and focus work checks its current interaction owner before publishing results.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Mobile pairing QR capture                   | The pairing feature owns one temporary camera stream and one lazy decoder worker per active scan. Live input is a centered capacity-one frame at a bounded cadence; cancellation, success, hiding, track loss, replacement, or unmount stops every track, timer, listener, and worker. Photo capture uses the same worker and pairing-link parser without retaining frames.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Cursor recovery                             | The build packs the source cursor templates into one embedded archive. The host opens it once per scheme change and decodes each bounded template in a reusable buffer. Cursor overrides require an independent recovery process. Host exit cannot terminate it. If either process exits, the remaining process restores the Windows cursor scheme.                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The mobile app owns the in-memory buffered Keyboard, Dictation and Send text
drafts through `useModeDrafts`. A tool can unmount without dropping its draft or
the refresh hold. Changing the active PC or client clears all three drafts.
Send text tracks the submitted operation while its editor is hidden. Editing
the draft or replacing the connection cancels the pending clear.

The explicitly started browser dictation session is document-owned by the input
foundation, shared by Dictation and Assistant. Feature hooks own only a detachable
text destination and one active-input inactivity timer. Pausing or unmounting a
destination does not release native recognition; hiding detaches delivery, while
page departure, native end, or error releases the session and its listeners.
The shared owner also aborts and clears a start that produces no audio or result
callback within 15 seconds, with the existing bounded end cleanup as a final backstop.
No microphone is acquired before an explicit gesture, and no automatic restart
loop runs. This keep-alive session is the explicit exception to disabled-feature
resource allocation below; the UI discloses ongoing microphone use.

Optional features allocate no feature-specific worker, timer, subscription,
native resource, or network activity while disabled. Hot input/render paths use
cached settings and event-driven updates, not registry reads or polling.
The installed-host update feature owns one cancellable worker that checks on startup once no controller is connected, then every 24 hours, and the fixed local pending directory. Startup checks do not wait for the persisted previous-check timestamp. It uses GitHub's latest-release metadata plus a pinned RSA public key to verify the exact manifest before streaming an installer; it is absent for portable, isolated, screenshot, health-check, development, and opted-out runs.
Simulated-activity success and busy skips perform no persistence, logging, UI,
or network work; remote input never enters its timer, state, or failure paths.

Usage statistics follows that optional-feature rule without introducing an
event bus or analytics SDK. `WpfHostRuntime` owns one service and disposes it
after admitted controller sessions stop. Producers capture one immutable enabled-
generation token, use a session-local fixed bitset bound to that generation, and
perform saturating integer increments only when the service still owns that exact
generation. Work paused across disable/re-enable is dropped instead of crossing
into the replacement identity. After making recording unavailable, Disable
synchronously clears every live session bitset through a fixed connection-bounded
registry before the transition completes; sessions use no reset subscription.
Producers never log, allocate a per-event record, await, or touch the Windows registry, disk, HTTP,
database, UI, or the Application-log queue. The scheduler atomically replaces
the current accumulator and uses `TryWrite`; a full channel drops the sealed
snapshot locally. HTTP delay and retry therefore cannot delay command or media
processing. The PWA supplies only capability-gated functional input context on
the existing authenticated transport and owns no telemetry identity or sender.

The fixed first-party PHP endpoint validates the complete version-1 batch,
derives domain-separated HMAC keys, applies installation/source/service bounds,
and commits deduplication plus daily upsert in one MariaDB transaction. Public
ingest never loads administrator cleanup or starts a catalog session. The
aggregate dashboard instead reuses the existing administrator, role, session,
CSRF, theme, and layout and issues only fixed telemetry-table queries. Automatic
retention is lease-controlled and bounded per table; manual deletion requires a
preview whose counts are rechecked under the deletion transaction, commits at
most 1,000 rows, and cannot address catalog tables.

Direct LAN and Relay converge on the same `WebSocketSessionHandler` and
`PairingManager`. In Relay mode a persistent routing key derives an opaque route
and authenticates the one outbound host socket. Each device becomes a bounded
virtual WebSocket. After the existing pairing or reconnect proof, P-256 ECDH,
signed identity transcripts, HKDF-SHA256, and direction-specific AES-256-GCM
protect every accepted-session frame. The service forwards opaque envelopes
and does not own product pairing, permissions, commands, or device identities.
The mobile encrypted channel lazily imports one non-extractable AES key per
direction for its session lifetime. Ordered queues retain the same independent
counters and authenticated record format; failed imports are not cached.
Relay forwarding contains send failures at the destination socket. A closing
client cannot turn a valid host message into a host protocol error or propagate
its send exception through the shared host event.

Secure Direct also converges on that same session handler. `WebHostService`
owns one non-blocking 64-session admission pool shared by local, Relay, pending
Secure Direct, and established Secure Direct sessions. The secure host
connection owns authenticated outbound signaling and retry. It shares Relay's
bounded connect, authentication, heartbeat and write handling. A device can
cancel a queued send. An admitted write belongs to its original host socket.
The session owner holds pending IDs, source keys, admission leases, peers,
timers, handlers and drain. It enforces the ten-second signaling deadline
locally even when the service never reports the device disconnect. `SecureDirectWebSocket` alone owns libdatachannel handles, callbacks,
offer/answer, the bounded text queue, and private direct-candidate validation.
Signaling owns cancellation only until answer application; afterward the peer
and existing controller lifecycle own the session. Disabled and Relay
compositions allocate no Secure Direct resources. Mobile setup owns signaling, peer/channel observers, the candidate observer, and its deadline; cancellation or setup failure releases them together, and an already closed channel cannot complete setup.

Forgetting a paired PC removes its local reconnect credential and per-PC settings only after confirmed host revocation, provided the credential still belongs to that request. A replacement pairing invalidates the older cleanup. Rejected or failed revocation preserves local data. No temporary or backup files are created by this operation.

Relay preserves the root responsiveness invariant: command/input framing is
bounded and independent from media, TURN/usage work, persistence, logging, and
UI. Slow consumers close instead of building lag; screen media may degrade or
stop while commands remain responsive. Status UI reads one immutable snapshot.

Official Cloud Relay sessions automatically try direct media alongside
permitted TURN routes. **Force TURN relay for media** in Developer tools
restricts new sessions and renewals to TURN. `AppDeveloperSettings` caches
the policy so offers never wait for registry access. `HostStatusPayloadFactory`
advertises the permitted policy and the browser
negotiates on the authenticated socket. `RelayVirtualWebSocket` owns that
decision for the connection. `CloudMedia.Select` combines it with each
authorized grant. `CloudMedia.BindOffer` includes the chosen policy in the
signed offer. An absent grant cannot imply LAN or direct access. This
applies to Screen View, Phone Webcam, Apps previews, files and screenshots,
and Terminal. Custom endpoints and older clients retain their original
policy. Standard Local and Enhanced Direct retain their existing ICE rules.
The [connection guide](network-and-host-selection.md#media-paths-in-cloud-relay)
describes the address disclosure and the separate command and media paths.

`foundation/webrtc/cloudMedia.ts` owns the browser policy, ICE configuration,
selected-pair classification and credential timing. It accepts a direct
result only when both sides of a successful selected pair are recognized
non-relay candidates. A relay at either end means TURN. Ambiguous or missing
evidence stays unknown. `foundation/diagnostics/mediaDiagnostics.ts` keeps
per-tool page-lifetime counts, first delivery timing, route durations and
bounded failure categories. Video features reuse their quality samples.
Each active data channel owns its polling and abort signal. These local
diagnostics carry no addresses, raw signaling, device identity or media and
do not create usage telemetry.

Screen viewing is navigation/capability wiring in the initial PWA bundle. Its
workspace, WebRTC video renderer, event parser, host-identity verification, and
diagnostics stay in the Screen dynamic chunk and load only when the tool opens.
Developer Gesture debug also loads only when opened; its diagnostic renderer
does not increase the initial controller bundle.
Presentation, custom screens (including browser previews), Remote controls
and the text editors load when opened. Third-party notices also load on demand
from Menu. Collapsed settings defer rendering their controls except Connection,
which keeps the QR picker available and preserves manual entry drafts.
The Windows host serves precompressed HTML, CSS and JavaScript when the browser
accepts Brotli or gzip. The entry document and pairing routes remain uncached.
Each host resolves its web root and build ID once at startup. Status updates
read one immutable pairing record per device, resolve preferences outside the
pairing lock and send independently through each connection's send gate.
`foundation/pwa/usePwaLifecycle.ts` owns guarded refresh. Hosted controllers
read their own same-origin build identifier while paired, visible and idle.
`hostedBuild.ts` cancels pending reads when checks stop. Feature-owned
`refreshActivity.ts` holds defer refresh during streaming, recording,
transfers, Terminal and unsaved edits, including work outside the visible
tool. Local controllers continue to use their host's build identifier.

The JSON control socket owns discovery, signed offer/answer signaling,
source-switch, stop, and optional direct-pointer commands. Mobile allows one source switch at a time; an unconfirmed switch stops local viewing after ten seconds so an unknown display is not left active. Direct mouse mode is
browser-local; `ScreenViewCoordinator` authorizes the active viewer/display,
maps normalized positions inside the selected monitor's Windows desktop bounds
and then across the virtual desktop, and owns held-button cleanup. The existing input dispatcher and
`SendInputInjector` perform guarded atomic absolute position/action batches.
Mobile drops queued pointer movement and scrolling when the authenticated control
session changes. `screenDelivery.ts` observes the first presented picture
once per active stream, with a decoded-frame fallback. It records subsequent
progress separately. An unchanged desktop may remain visible indefinitely.
The foreground player can retry a browser pause once per confirmed playback.
During replacement, the first loaded picture advances the next statistics
check, with one early retry for a cached report. Only a decoded report for
the active track can start confirmation on the replacement channel.

Both video features bound browser statistics reads in `mediaStats.ts`.
Each monitor waits for one report at a time and discards late results.
If a native request hangs, one replacement can proceed. Two unresolved
requests suspend further reads until a slot is freed. Stopping the owner
cancels its waiting timers.

Screen media uses H.264 and Opus RTP tracks on one sending peer. For Relay
credential renewal, the existing coordinator and mobile workspace prepare one
bounded replacement through signed start/answer messages. The active session ID,
capture/encoder, quality controller and audio run survive the handover. The
capture loop switches only after the candidate accepts a keyframe for the
current display selection. Backpressure keeps the original transport active,
and a native send failure ends only the candidate. Each video frame is accepted
by at most one peer, and retired native teardown is awaited outside that loop.
Failed candidates leave the current session intact until bounded expiry recovery.
For a Relay network change, the mobile workspace keeps the active operation
in memory across the command-connection epoch and reuses the same renewal path.
Pending and active host sessions carry command-socket ownership; a validated
replacement transfers ownership before negotiation, while disconnect cleanup is
owner-specific. This prevents a late disconnect from the old Relay socket from
canceling the new peer without weakening single-viewer arbitration.
Stopping a pending offer cancels its work and keeps the peer owned until native
offer preparation has finished using it. An in-progress native answer retains
the same responsibility for peer cleanup even when shutdown reaches its wait limit.
`ScreenViewCoordinator`
owns one session-scoped WASAPI loopback/Concentus pipeline for the current default
multimedia output, follows endpoint changes through notifications, and isolates
audio startup and failure from video. `AppScreenViewSettings` owns the separate
exact-shape global sound preset; the pairing record owns its optional per-device override.
The coordinator resolves override then global default into one lock-free cached
active-session value. The existing encoder reads it between audio frames and
updates Opus bitrate/channel mode in place, without capture restart, a new peer,
track replacement, negotiation, mute changes, or video-budget changes.
`OpusCodecs` loads the bundled libopus library for screen encoding and phone
microphone decoding through Concentus. Screen encoding uses low-delay mode
(120 samples of lookahead at 48 kHz). If the local DLL cannot load, the same
profiles use the managed codecs without searching for another library.
The bounded capture queue shares a silent block and rents buffers for live PCM.
It clears and returns each rental after encoding, eviction, failed handoff, or
shutdown. The encoder reads complete frames directly from the block and buffers
only a split frame. The synchronous Opus sender borrows the occupied part of
one reusable packet buffer. Cancellation stops queued audio between frames and discards
an encode that finishes after cancellation.
Cursor/status/audio availability uses the `screen-events` data channel, so media backpressure cannot
consume the command socket's serialized send queue.

Apps follows the lazy mobile boundary but is not part of the Screen or Files
lifecycle. The shell loads `features/apps` only on entry. `AppsCommandHandler`
owns bounded connection-scoped window maps; `WindowsAppsWindowAdapter`
enumerates and revalidates only current-session, current-virtual-desktop
application windows. `AppsPreviewSessionCoordinator` owns exactly one optional
preview peer, while `AppsWindowPreviewCapture` owns bounded static capture and
encoding. Capture checks window responsiveness and tries the window's client
area before falling back to its full frame. The adapter revalidates the window before capture and
before returning a successful preview. JSON carries bounded display
metadata and opaque IDs only. A verified unchanged native identity may retain its
opaque ID across list revisions. A higher-integrity window that UIPI prevents the
host from lifetime-tagging remains listable, but preview and close fail closed.
Static JPEG previews use a distinct
data-channel-only peer created through the lower-level reliable ordered
`FileTransferWebRtcPeer` factory, with shared ICE/TURN configuration and TLS TURN
bridge primitives but no `FileTransferCoordinator`, file state, Screen peer, or
Phone webcam owner. Mobile requests only the centered card and neighbors, owns
all assembly buffers and object URLs, and tears them down on every exit or
authorization/transport boundary.

Phone webcam follows the same lazy mobile feature boundary and authenticated
connection owner, with media direction reversed. The phone selects and sends one
H.264 camera track; `PhoneWebcamCoordinator` owns the single pending or active
producer, signed offer/answer expiry, permission and pairing revocation, Relay
credential renewal, and terminal cleanup. The phone normally checks outbound
statistics once a second. After four seconds of Windows reports at 20 fps or
better, checks follow the two-second report cadence. Missing or slow feedback
restores one-second checks. If a browser rejects or hangs on a peer query,
Air tries the video sender on the next tick after the failure or timeout.
It returns to the peer if the sender also fails.
`cameraFrames.ts` stages a muted replacement and checks dimensions, available
identity and advancing frames before the sender changes. A detached player can
count decoded frames even when rendering is skipped. A visible preview checks
presentation progress. The playback clock alone cannot prove either.
The workspace owns
the capture deadline, cancellation, optional private preview and phone-only
grid. `webcamQuality.ts` uses sustained encoder and receiver evidence to step
down, cool down and probe recovery within the 1080p Auto ceiling. A 720p cap
can be selected instead. This leaves microphone state and the independent
packet-loss rate controller intact.

Compatible paired sessions can negotiate Windows decode feedback.
`PhoneWebcamDecodeReceipts` counts new published pictures and their visible
dimensions. The existing session watchdog samples cadence and stalls. It
coalesces sends outside the decoder and discards stale work on retirement.
`useWebcamFeedback.ts` keeps capture, encoding and Windows reception separate.
Expanded view keeps measuring without redrawing hidden numbers. Stall notices
remain live, and restoring the controls shows the latest measurements.
Recent Windows cadence takes precedence over frozen sender counters. Automatic
retries reset after 15 seconds of sustained Windows video, or 20 seconds of
advancing encoded frames with a host that lacks decode feedback. The latter
interval exceeds the Windows 18-second idle deadline.
The fixed virtual-camera canvas and any meeting application's camera choice
are independent of those observations.

The H.264 RTP receiver ignores recent
duplicates and late packets and can reorder one adjacent pair of NAL fragments.
After loss it drops the incomplete picture and resumes at the next known frame
boundary. Padding-only packets carry no media but consume sequence numbers.
For browsers that negotiated video REMB, `PhoneWebcamReceiveRate` uses the same
packet headers to detect sustained gaps that also damaged a picture. In a
400 ms window, at least three missing packets and 5% loss trigger a lower video
budget based on delivered bytes. Reductions are spaced at least a second apart.
Clean traffic can probe upwards after four seconds, with a longer hold after a
failed probe. The original Direct or Relay ceiling still applies.
The assembler lends complete pictures to the synchronous callback. The video
pipeline owns a pooled copy of each admitted access unit and releases it after
decoding, replacement, cancellation or failure. It can absorb up to four pictures
spanning 100 ms without waiting to start decoding. A new keyframe supersedes
pending pictures. Codec configuration survives replacement of the original
records. An RTP discontinuity or a dropped queue entry returns the decoder to
keyframe recovery. `Nv12FrameComposer` centers the visible aperture on the
1920 × 1080 canvas without upscaling. Frames that fit use direct copies.
Larger frames use an area filter that weights the overlap of each source sample
with the output pixel. It filters luma and each chroma component separately,
uses one row of intermediate sums and rounds once after both passes. Codec
padding stays outside the filter. The pipeline publishes one latest fixed-size
NV12 frame to the feature-owned pipe. When the idle watchdog requests a
keyframe, the decoder fingerprints only the first decoded picture in reply,
and only if it is a keyframe. An identical isolated reply still goes to the
camera but does not reset the idle deadline. Any intervening picture clears
the comparison, even if the scene is motionless. The digest stays in the
decoder session. Concurrent retirement calls await the same decoder worker
and release pending input.

The optional microphone passes the peer-owned RTP packet to Opus decoding
without another payload copy. The receiver checks the negotiated payload type
and accepts bundled Opus frames within the RTP datagram limit. Recent duplicate
and late packets are ignored. Decoding starts as soon as a packet is available.
While the decoder is busy, the queue retains up to three packets totaling up
to 60 ms of encoded audio, counting all frames in each packet. Exceeding either
limit replaces the backlog with the newest complete packet. A single longer
packet can still play on its own. The separate PCM playback buffer holds up
to 200 ms.

Short RTP losses and isolated corrupt Opus packets share a 60 ms recovery
budget. For whole 10 ms gaps, the decoder uses in-band repair data from the
next packet when present and falls back to loss concealment. It adds recovered
samples only while audio is still buffered for playback. A sustained streak
of corrupt packets fails the microphone pipeline. The pipeline accounts for
padding-only sequence numbers without decoding audio. Longer clock interruptions
and locally dropped packets discard old PCM and resume at the latest audio
packet. Windows prefers the standard VB-CABLE input when the driver also exposes
a 16-channel input. Ending microphone playback discards queued PCM and shares one
awaited device retirement across concurrent stop callers. A replacement microphone
offer waits for that output to retire. Video-only offers can proceed during audio
retirement. The local audio test
keeps the newest complete samples when capture outruns playback and shares one
awaited retirement across its capture and playback endpoints.
The decoder owns and reuses its caller-provided native output sample and buffer;
decoded published frames remain separately owned. Flush retains the scratch
buffer, resolution changes grow it only when required, and disposal releases it.
The native Frame Server media source reuses one private receive buffer and one
published buffer across clear and reconnect, swapping only after a complete
validated read. The pipe may wait for a new record while the phone is idle.
Incomplete transfers expire, and closing the pipe returns the camera to its
waiting frame. The native reader cancels and drains pending I/O on stream stop or
shutdown. The stream preserves its allocator across pause and releases its sample
pool on stop. Sample allocation runs outside the state lock. If the calling
application holds all ten samples, the stream retries only allocator exhaustion
at 10 ms intervals for up to two seconds, without growing the pool. A per-stream
high-resolution waitable timer paces samples outside
the state lock, with a timed event wait as fallback. For input near 30 fps,
the stream moves its next sample away from frame arrival by at most 0.5 ms
per request and half a frame in total, without queuing a decoded image.
Slower or stalled input keeps the nominal interval. Pause, stop and shutdown
interrupt pacing waits. A request that finishes allocating after its stream
generation retires cannot deliver a sample. Each
sample write validates the NV12 stride and accessible bytes from scanline zero
and unlocks the buffer even when validation fails. The native reader contains no
network or credential logic. The Windows page consumes the
registered virtual camera like any other application and never becomes a second
media broker. Switching phone cameras replaces the sender track on the active peer;
it does not replace the peer or command connection. The host attaches the media
receivers before applying the answer and retires the specific operation when a
successful offer or answer result cannot be delivered. Phone-webcam negotiation
and cleanup run outside the authenticated command receive loop. Webcam removal and
host shutdown wait for any already-retiring webcam media resources. Neither
stop nor camera switching closes or marks the paired device connection unavailable.
The pipe carries capacity-one frame or clear records. The host detects an idle
reader's disconnect and gives each record write up to two seconds before retiring
the connection. Only the current producer can
publish frames. A camera handoff holds the last valid frame while the phone switches
cameras. Ending the producer clears the frame slot at the ownership transition and
stops the audio and video pipelines independently of native peer cleanup. The
terminal protocol event still identifies the retiring operation.

The mobile shell tracks only active file job IDs from the latest complete status snapshot. Switching PCs resets the badge and completion tracking.

Files follows the same lazy feature boundary: the initial shell carries only capability/navigation wiring and loads `features/file-manager` on entry. The host resolves every opaque session, location, entry, revision, continuation, and job reference. Effective device Files policy is applied while the host constructs each directory revision, including removal of protected Hidden+System items before any client-visible count or opaque entry reference exists. Journal-owned temporary and backup paths are always removed before counts, signatures, or opaque references are built, independently of the protected-item policy. `FileManagerService` validates source and destination revisions together with queue admission so a changed directory cannot redirect or partially resolve an operation. Its bounded workers own the single mutation queue, upload commit/recovery, panel-location persistence, and atomic local job journal; shutdown cancels and awaits them. Every temporary, backup, or partially committed artifact remains durably owned until cleanup, commit, or rollback is confirmed. Windows clipboard, Shell, location-store, and journal behavior remain replaceable adapters so destructive transitions can be fault-injected independently.

`FileTransferCoordinator` is a sibling session owner, not part of `FileManagerService` or a media peer. It owns one host-wide transfer slot, signed offer/answer setup, progress/stall/expiry cancellation, and a dedicated data-channel-only `FileTransferWebRtcPeer`. The peer reuses existing ICE configuration, Relay routing credentials, and the bounded TLS TURN bridge without sharing or genericizing Screen/Phone peers. Downloads hold a stable read handle; uploads enter `FileManagerService` through one internal receiver and therefore reuse its mutation queue, journal, conflicts, and recovery. Upload admission captures the destination directory and signature; execution revalidates that captured directory rather than the panel's later revision or location. The mobile Files sibling owns one picker input, transfer peer, and Save/Share activation. A shared device-file helper owns the existing page-scoped OPFS directory and holds its origin-scoped browser lock for the page lifetime without polling. Startup reuses and sweeps an inherited owner only after acquiring that exclusive claim; a cloned live tab or unavailable claim receives a fresh owner and never sweeps the inherited directory. Fresh owners use a v2 UUID prefix only after taking a lifetime lock. Initialization may remove abandoned v2 directories under an exclusive nonblocking claim held through deletion. Legacy and lockless directories are excluded from cross-tab recovery. Failed removal leaves the directory for a later attempt. The helper supports both transferred files and locally generated Screen View recordings without either flow sweeping the other's active artifact.

The Screen View feature owns its browser-local recording controller separately from the live WebRTC workspace. It clones only the received video track and, when locally enabled at start, its audio track; MediaRecorder writes bounded one-second chunks serially into one OPFS partial. The controller owns format selection, duration and byte limits, finalization, Save/Share, and cleanup without adding host, protocol, Relay, permission, upload, or recovery state. It never stops the original live tracks, and recording failure leaves the mirror running.
The recorder's stop event closes chunk admission before the controller commits
the file. A canceled recording releases its clones immediately. Its own cleanup
still owns a delayed storage open or commit and removes only that recording's
partial after the active filesystem operation settles. The shared owner sweep
covers partials left behind when the browser exits or cleanup fails.

`TerminalCoordinator` owns the single host-wide terminal lifecycle, paired-device ownership, signed setup and reattachment, acknowledged output buffer, reconnect deadline and permission checks. `ConPtyTerminalProcessFactory` creates Windows PowerShell suspended, attaches it to ConPTY and a kill-on-close Job Object, then resumes it. Failure before ownership transfer terminates the suspended process. `TerminalWebRtcPeer` owns the dedicated `voltura-terminal` DataChannel and negotiated ICE path. Bounded queues and pipe backpressure isolate Terminal traffic from `WebSocketSessionHandler`. The mobile `features/terminal` chunk owns xterm.js, the peer, rendered-offset acknowledgement, mobile keys, resize and in-memory terminal state. App keeps that chunk mounted after first entry so ordinary navigation and credential renewal preserve the shell.

Terminal output keeps a next-unsent list cursor under the session gate and coalesces data and capacity notifications to one pending wakeup each. Attach resets the cursor to the first retained chunk.

Host Terminal re-attachment commits the signed output boundary with the new
command socket. Only the current peer can commit an answer, input, or
acknowledgement. Timeout and disconnect handlers check the owner they observed.

`AiAssistantSessionManager` owns the one host-wide exclusive Assistant lease,
app-server lifetime, persistent transcript, and turn state shared by the WPF
screen and one paired device. An opening attempt owns its client through
lease admission or cleanup, and shutdown waits for that work.
`AiAssistantPageController` is the local adapter;
`AiAssistantCoordinator` remains the authenticated mobile adapter and owns its
cancellable pending-open state, operation replay window, and ordered bounded
output. `CodexAppServerClient` owns persistent
Assistant-thread discovery, creation and replacement, exact-name repair after
an interrupted operation, bounded newest-turn paging, and the app-server protocol
shapes. It launches Codex only through hidden stdio;
no app-server listener is exposed. A discovery app-server instance inventories
configured MCP names without starting a model turn, then a fresh instance starts
with each one disabled and verifies the effective isolation configuration before
reading or creating the Assistant thread. The thread runs in Codex's read-only
sandbox with tool network access disabled; shell and command execution are also
disabled. Stdio records, held app-server notifications, and device-bound output
are bounded; overflow or an uncertain turn-start result fails the private session
closed before another question is accepted. Its only client-executed tools search or read the shipped
`AiAssistantKnowledge` documents and find likely user-document names and metadata
under the local Windows profile. Mobile loads
`features/ai-assistant` only on entry, sends signed control messages through the
existing command connection, reassembles ordered answer chunks, and retains no
durable transcript of its own.

The capture owner uses Desktop Duplication GPU frames and cursor metadata. A
D3D11 conversion stage supplies NV12 GPU surfaces to a capability-selected
hardware Media Foundation H.264 transform. The capture session owns format-aware
duplication, cached Windows SDR reference-white metadata and its display-setting
subscriptions, one converter-owned GPU copy of the latest desktop, and encoder
continuity state. For unrotated, native-size BGRA, the video processor reads the
cached desktop directly. Other conversions rotate into Windows desktop bounds
and use area weights for downscaling through 3:1, with four bilinear samples
for larger reductions. Native-size and exact 2:1 scaling need at most one sample.
After a signed start is admitted, the host
compiles and caches the shader bytecode for that rotation during WebRTC setup.
GPU resource creation and pixel acquisition still wait for the connected peer.
Cursor positions and shapes arrive in the monitor's desktop bounds and scale to
the latest encoded dimensions, including while the pointer is stationary during
a quality change.
Floating-point scRGB is normalized and tone mapped to SDR; BGRA bypasses that
stage. Explicit BT.709 limited-range conversion is paired with sRGB transfer
signaling. Once the encoder observes length-prefixed output it keeps that
framing until the media type changes, even when a length looks like a start
code. The encoder normalizes only SPS color-description fields because
hardware transforms may omit requested color attributes; picture data, timing,
profile, and all other SPS fields remain intact. Each encoded frame owns one
pooled buffer through the synchronous RTP send. The encoder normalizes NAL
lengths in that buffer and replaces headers in place when capacity allows.
Only the occupied slice reaches the peer. The send loop clears and returns
the rental on success, refusal, cancellation, display changes and failure.
The native sender retains up to 1024 video packets for retransmission, enough
to cover large 1080p keyframes when the browser requests missing fragments.
The 90 kHz video clock accounts for short intervals after a late frame. It
carries at most one 60 fps step of advance into the next accepted send.
Successful capture polls with no new picture advance that clock without
sending a duplicate frame. Interrupted capture retains the one-second bound
on unobserved gaps. This keeps resumed video aligned with ongoing audio.
The capture loop consumes the latest optional receiver bitrate estimate
(REMB) once. A sustained estimate below half the target can skip unaffordable
profiles, preserving the readability floor, audio allowance and Relay ceiling.
At the smallest readable picture, the Standard and Data saver bitrate budgets
allow further compression without lowering resolution. The controller compares
accepted pictures with consecutive decoding reports. It discounts freezes
caused by a quiet desktop and estimates that lag confirmed delivery. A fresh
loss report or growing deficit still counts. The browser samples at 250 ms
intervals for at most eight startup attempts while waiting for the first
decoded picture, then every two seconds. During startup the host allows
for the size of the first keyframe. If pictures are still being sent but
none have been decoded, it can reduce the bitrate to the Data saver budget.
If the first decoding report covers less than half the pictures sent since
the previous report, it can use the High budget instead. The selected
resolution policy is unchanged.
During an upgrade trial an unchanged or rising estimate that recently
sustained the previous profile gets time to catch up with the new rate
while decoding keeps up.
Healthy playback during the trial counts toward the next upgrade. Two
consecutive reports that fall behind during motion can roll back a trial
even if the receiver drops no frames. If the estimate has also fallen by
more than 15% from the last confirmed rate and is below the previous
profile's target, the host drops one additional step to clear the backlog.
A compression change that would
double the bitrate at the same dimensions and frame rate waits up to
18 seconds of healthy playback for a low estimate to recover. Smaller steps
use the usual six seconds. Decoder reports and sender pressure still work
without REMB.
Capability-checked ICodecAPI controls request keyframes and update bitrate.
At 32 Mbps or higher and at least 30 fps the host requests 360 pictures per
group to space out large periodic keyframes. This does not delay a requested
recovery frame. Lower profiles restore the normal two-second interval.
If the driver locks that setting during streaming, Air replaces the encoder
for that transition and keeps rate changes available on the replacement.
At fixed dimensions the capture session coalesces frame-rate changes and
bitrate changes rejected by the live control until the next surface.
It flushes the transform, clears invalidated input requests
with bounded nonblocking reads, renegotiates both media types and restarts the
stream. Only a new keyframe can complete the change. A driver failure or
dependent first frame causes replacement on the same surface and disables
in-place rate changes for that capture session. Dimension changes always
replace the transform. Recovery remains pending until a keyframe is encoded. After a rejected video send the coordinator
withholds dependent pictures until the peer accepts a keyframe. Each quality
profile starts with a fresh count of sender pressure events. On a capture timeout the converter can
reuse its NV12 output or render the cached desktop at new dimensions. The capture
session releases each acquired DXGI frame. During each hardware encode the
host requests 4 ms Windows timer resolution for its process to reduce delays
waiting for transform events. A successful request is released on return or
failure, before waiting for another desktop frame. Pacing and the two-second
deadline per frame still apply when Windows declines the request. A silent event queue causes shutdown of that
transform and enters bounded capture recovery on the existing peer.
Optional low-latency and
peak-constrained rate controls preserve existing budgets and driver fallback.
A bundled libdatachannel peer sends
the Annex-B access units as H.264 RTP and owns DTLS-SRTP, negotiated ICE,
sender reports, NACK retransmission, and keyframe requests. The controller sends
bounded aggregate receiver-health counters over the authenticated command path.
Relay sessions request grants through the authenticated routing identity.
`CloudIceTransport` owns discovery per peer. For permitted TURN, the Windows
peer keeps libjuice as the ICE/TURN owner and supplies it a loopback-only
TURN endpoint. A host-owned bounded bridge
connects that endpoint to the issued `turns` service with certificate-validated
TLS/TCP, translates only RFC 8656 datagram/stream framing, accepts one loopback
owner, and ends with the peer. Each direction owns one 64 KiB scratch buffer;
its socket write completes before that buffer is reused. LAN and direct-only
cloud peers create no TURN bridge.

Parallel cloud peers gather authorized TURN and direct candidates together.
A usable offer need not wait for every route. `LateRelayCandidate` can add
one delayed TURN candidate after an authenticated answer, bound to the exact
offer, client, media section and ICE generation within a ten-second window.
The browser's `hostRelayCandidate.ts` verifies the host signature and retires
its listener on completion, cancellation or expiry. Screen View and Apps also
support separately signed browser candidate updates scoped to their peer and
command socket. Browser address masking remains enabled. Unsupported
candidates stay local. Legacy peers retain their existing answer format.

Cloud quality ceilings apply regardless of the path. On parallel peers
`CloudTurnLease` retires unused TURN bridges at expiry and checks the native
selected pair independently of the browser. Confirmed direct video or Terminal
can continue. Unknown or relayed paths require renewal or stop. File transfers
with TURN credentials retain their transfer deadline. Fresh TURN use requires
a new grant. The [relay service](relay-deployment.md#voltura-operated-service)
owns provider timeouts, shared usage thresholds and direct-only decisions.

The capture loop
disposes the previous encoder and duplication session after each
source switch or capture stop. The new source begins with a keyframe. Frame-rate
changes reset encoder pacing and retain GPU conversion resources when the
output dimensions are unchanged.

Display-mode changes can invalidate DXGI duplication. The capture source releases
the invalid native session and identifies recoverable device/display errors. The
active coordinator preserves the peer and audio while retrying a capture failure
at 250 ms intervals for at most 10 seconds. Each failed attempt refreshes display
geometry before the next capture. Unchanged dimensions and DPI retain the adaptive
quality profile, and unchanged pointer bounds retain held buttons. Recovery
finishes when the peer accepts a keyframe. A source switch retires the previous
selection's capture and recovery results. Stop, revocation and shutdown cancel
recovery. Access denial and session disconnection stop capture immediately.
DXGI frames with `ProtectedContentMaskedOut` continue through the normal pipeline
with Windows masking intact. An exhausted recovery reports the capture error and releases the
viewing session.

Custom screens cross the trust boundary as visual definitions and opaque IDs
only. The host-owned store retains actions and assignments, the status
broadcaster publishes assigned summaries, and the command handler rechecks
assignment, revision, effective permission, and current approved
application availability before dispatching through existing input,
HTTP(S)-URL, known-application, or allow-listed system-action owners. Destructive
action confirmation is host-derived visual metadata rather than package policy.
Screen components and actions remain shared identities; optional
portrait and landscape records are peer layout overrides for visibility, order,
width/size, and button row rather than duplicated action definitions.
Button and trackpad panels share the same row composer: content rows reserve
their measured height, and fill rows divide the remaining viewport by weight.
Collapsible trackpads are the existing trackpad wire kind plus collapsible
presentation state; fullscreen is local mobile state and never mutates the
stored layout.
The saved-screen preview reuses that visual projection through a loopback-only
HTTP read. A themed WPF window owns the fixed device,
orientation, and Rotate controls and embeds the saved mobile surface in
WebView2 below them. The HTML contains no preview toolbar or window-resize
logic. The embedded surface has no WebSocket command channel and therefore
cannot invoke actions. The Custom screens page owns every preview window and
closes them together after navigation away succeeds. Editor lifecycle outcomes
enter the existing non-blocking `AppLog`; no custom-screen names, labels,
action payloads, or drag events are recorded.

Official screens are owned by `scripts/custom-screens`: concise definitions use
shared action/layout builders, and `scripts/generate-custom-screens.mjs`
deterministically emits exact package-version-1 JSON, catalog metadata, and a
fixed-timestamp ZIP. Generated packages are artifacts, never hand-maintained.
The catalog stages and validates a complete official bundle before its locked
database reconciliation. Provenance-keyed official rows retain stable package
IDs, ratings, and download counters; only absent rows with Voltura provenance
are removed. Upload/delete/import database transactions enqueue narrowly owned
content-file cleanup jobs. Mutating requests drain a bounded number and the same
idempotent owner is available through the catalog maintenance CLI; referenced,
missing, or hash-mismatched files are never destructively guessed.

## Source limits

Review maintained source above 300 lines/12 KiB; above 500 lines/20 KiB is a
strong mixed-ownership warning. Split by responsibility, lifecycle, or
dependency. Cohesive algorithms, schemas, interop declarations, or data tables
may remain larger with a recorded rationale.

`npm run size:report` reports thresholds.
`npm run size:check` validates strong-warning reviews in
`scripts/source-size-reviews.json`. `npm run host:ownership:check` rejects a
maintained host type spread across source files except framework/generated
partials.
