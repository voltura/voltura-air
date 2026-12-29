# Product capabilities

Current user-visible capabilities, permissions, limits, states, and guarantees.
Installation and connection: [README](../README.md#download-and-install).
Development: [setup](setup.md). Wire detail: [protocol](protocol.md).

## Scope and guarantees

- A Windows 11 host accepts a paired browser-based PWA on a phone, tablet, or
  computer over local Wi-Fi/LAN or the internet. Standard Local serves the PWA
  from the host; Enhanced Direct and Relay use the first-party hosted PWA.
- No app-store install, account, subscription, or trial is required.
  Standard Local connections use no cloud service. Enhanced Direct uses the
  first-party hosted PWA and bounded setup signaling before established control
  traffic stays on the selected private LAN. The optional Cloud Relay connects
  over the internet without opening an inbound connection to the PC.
- **View PC screen** lets a paired device view one selected Windows display;
  touch devices use its touch controls, while another computer can use direct
  mouse and keyboard control. Supporting browsers can save screenshots or
  five-minute device-local recordings of the clean PC picture.
- **Phone webcam** turns a selected paired-phone camera into an optional-audio
  `Voltura Air Webcam` virtual camera for Windows applications.
- It is not a file-sync, backup, notification-sync, or cloud clipboard service.
- The client cannot control or wake a sleeping, shut-down, or unreachable PC.
- One host runs per signed-in Windows user. A second launch focuses it.

## Introduction and replay

New browser clients see **Welcome to Voltura Air** after authenticated connection
and initial host status, once dialogs and active input are clear. **Skip** closes
it; **Show me** guides the real menu in rendered order, then returns to mode
navigation. The Find a tool step explains task search and starring favorites.
Guidance identifies available tools without activating them or
requesting permissions. AI Assistant keeps its normal visibility without a stop;
Custom screens receives one group introduction. Restricted tools use limited copy.

The bottom card keeps Back, Next and Pause/Resume together and offers Skip tour.
Playback waits six seconds after positioning each target; the last stop waits for
Done. Manual scrolling and keyboard use pause playback; resuming is explicit.
Reduced motion starts paused. Escape, menu dismissal, a conflicting dialog,
disconnect, switching PCs or hiding the page ends the tour. Replay is under
**Menu → Settings → App → Show introduction** and requires a connection.

One versioned browser-local introduction record is initialized before pairing
saves a PC. Existing saved clients start suppressed; new clients stay eligible
until their first connection. Skip, Show me and Done suppress later automatic
prompts. Replay remains available after interruption. Reconnect, updates and
Forget PC do not reset the record. Malformed/unknown records suppress automatic
presentation; persistence failure never blocks use and session suppression remains.
Separate origins or isolated PWA storage can introduce themselves independently;
clearing website data resets local state.

On new Windows hosts, the first authenticated device connection makes a passive
**Your device is connected** card available on Connect. Pairing actions and QR
remain visible. The card explains Devices, Custom screens, Presentations,
Connection/Preferences, Diagnostics and closing to the tray. It never opens or
focuses the window or adds a notification; existing device-access notices remain.
**Got it** dismisses the card. **Preferences → Application → Show introduction**
opens Connect and replays it. Independent host settings retain a pending card
across hiding and restart; remembered hosts start suppressed. Unknown/malformed
records suppress automatic presentation while preserving replay. Persistence
failure keeps session state without a background retry loop.

## Appearance

In **Appearance**, **Color mode** follows the system or selects Light or Dark.
**Theme** offers Air, Forest, Retro Wood, Modern Metallic, Modern Black,
Midnight, Matrix, Blood Red, Burnt Orange, Golden God, and Pink Panther.
Each theme supports both light and dark. The Windows host and each browser
profile remember their choices independently. Missing or unknown themes use
Air without changing the saved color mode. Windows High Contrast takes
precedence over the WPF palette.

## Windows host

### Shell, connection, and pairing

- The Windows tray app provides Connect, Devices, Custom screens,
  Presentations, Connection, Preferences, and Diagnostics. Closing the window
  leaves the host running.
- Diagnostics system details include an on-demand snapshot of Windows, system
  and processor models, logical processors, the primary display mode, installed
  and available memory, system-disk capacity, and uptime. Each field can report
  `Unavailable` independently; no system information is polled in the background.
- Per-user installation, portable ZIP, and installer packages are supported.
- Eligible installed stable builds can automatically stage a signed newer GitHub Release; the user explicitly installs it from the shared tray/sidebar update action. Automatic checks run on startup once devices disconnect, then every 24 hours while running. Checking, downloading, and waiting for devices replace the cached install action until the operation finishes; a failed check or download restores the cached action. Portable and development runs do not check for updates.
- Connect shows a short-lived QR code, refresh countdown, **New code**, and
  **Copy link**. Mobile can reconnect to saved PCs or enter a host manually.
- Adapter and port selection are automatic by default. Connection allows a
  saved adapter and validated custom port; pending changes require **Save and
  restart** and remain visually distinct from active settings.
- Pairing creates one remembered relationship per client ID. Removing a device
  revokes it immediately and requires fresh pairing.
- Connection offers exclusive **Direct local network** and **Cloud relay
  through Voltura** methods. Direct remains the default. Relay binds the local
  host to loopback and makes the PC and device connect outward without opening
  the LAN listener; it never falls back to Direct automatically.
- A read-only **How connections work** dialog illustrates the selected Direct
  local network or Cloud relay route. Its selector changes only the explanation,
  and its illustration-only enhanced-features toggle does not change Connection
  settings. Its moving route glow is hidden while idle and stops when it finishes
  or the dialog closes. **Play flow** replays the animation. Automatic playback
  continues with reduced motion enabled. The button's rotating coloured border is an idle cue and
  it is replaced by the normal button border while the route is moving. Enhanced
  Direct presents initial secure web-app loading once, followed by two normal-
  local-use passes. Standard Local shows only the local route without a stage
  heading and plays it twice.
- On the official Cloud Relay, Air automatically checks direct and permitted
  TURN routes in parallel. This is the default for new and existing users.
  A direct attempt can reveal network addresses to the paired device.
  Select **Preferences → Developer tools → Force TURN relay for media**
  on the PC to require TURN for new media sessions, transfers and renewals.
  Air remembers explicit choices across upgrades.
  The animated guide keeps encrypted commands on Relay in both passes. By
  default it illustrates direct media and then TURN. When forced, it shows
  only TURN for media. View PC screen and Phone Webcam report the actual
  selected path separately. Existing permissions still apply. Older clients
  and custom relays keep the original policy.
- Hosted app automatic refresh checks its own publication channel when the
  paired app is visible and idle. Updates wait while a stream, recording,
  transfer, Terminal session or unsaved work is active. Manual refresh can
  queue behind the same work. Local app updates follow the connected PC build.
- Media diagnostics stay in memory on the device. They count starts, retries,
  renewals, route changes and time by path. A first picture uses a displayed
  frame or decoder evidence. Apps preview timing begins with its offer and
  ends when an image loads. An application list is no proof of image delivery.
- Direct offers a default-off **Enhanced device features** preference. When
  enabled, the primary QR opens the first-party `/s` HTTPS controller and uses
  bounded hosted signaling to establish an authenticated WebRTC DataChannel
  over the selected private IPv4 LAN. Established commands do not pass through
  the hosted service. The local listener and `/ws` remain active, and Connect
  retains an explicit **Copy Standard Local link** action. Loading the hosted
  controller and completing setup require internet access. There is no probing,
  silent fallback, or automatic transport switching.
- Relay pairing uses the short first-party `https://voltura.se/a/<route>` QR.
  Its 32-character token stays in the URL fragment. Existing pairing,
  reconnect, identity pinning, permissions, revocation, and rate limits are
  reused inside an additional end-to-end encrypted relay session. Relay always
  includes enhanced browser capabilities because its controller already runs
  in Voltura Air's secure hosted app; the separate opt-in applies only to
  Direct connections using `/s`.
- Reconnect uses proof of possession; the private reconnect key remains on the
  client. Fresh pairing uses the single short QR token to authenticate and pin
  the PC's persistent public identity after opening; no host identity or second
  identifier is added to the QR. Pairing, reconnect, and commands are
  authenticated, bounded, and validated.

### Devices, permissions, and settings

- Devices shows name, platform/browser metadata, connection/activity state, the
  last authenticated connection method, and per-device settings. Its always-visible
  summary keeps the existing activity date and time on the same row as the method.
  A disconnected device is neutral when its method is available to the running host;
  an unavailable current host mode is identified with the existing negative status pill.
  Users can rename/remove one device or remove all.
- Pointer speed, mode-button visibility, the protected-file filter, and the
  optional 3D control effect retain their global-plus-device settings.
- Profile-managed product permissions use **My device**, **Remote controls**, or
  an explicit per-device **Custom** matrix. My device allows every current product
  permission. Remote controls explicitly allows pointer/keyboard, volume,
  Presentation, application launch, open-application control, PC lock, Blackout,
  and screen saver only.
  Preferences selects My device or Remote controls for newly paired devices;
  changing it never recalculates existing devices. Devices shows effective values
  and materializes a complete Custom matrix before an individual edit.
- Existing paired devices are migrated to Custom using their previous effective
  global-plus-device values. A complete Custom matrix saved before Transfer files
  or View diagnostics existed gains each missing permission as blocked. Other unknown or incomplete profile data remains paired
  and blocks all profile-managed permissions. Pairing links, QR data, tokens,
  authentication messages, and protocol shapes are unchanged.
- The Windows host's 3D control effect is a separate appearance preference and
  defaults off. The mobile/device default is on; each paired device can inherit,
  enable, or disable it.
- The new-pairing profile default, legacy permission input, network selection,
  and Awake state each persist as one
  bounded exact-shape registry JSON value. A failed write leaves the last cached
  state unchanged. Missing values use defaults; malformed permissions deny
  remote capabilities, malformed network state returns to automatic Direct,
  and malformed Awake state is Off. Superseded individual registry fields are
  not read.
- Profile-managed permissions cover sleep, volume, **View PC screen**, Phone webcam,
  Presentation, file browsing/opening, file changes, file transfer, Terminal,
  open-application control, application launch, web
  addresses, PC clipboard reads, View diagnostics, Lock, Blackout, display off, screen saver,
  sign out, restart, shutdown, Keep awake, and pointer/keyboard input. Control of
  the Voltura Air Windows application is a separate setting that remains disabled
  by default. When enabled, it applies only to My device and Custom devices;
  Remote controls devices are always blocked from the application so they cannot
  operate its access settings.
- A newly paired device's first authenticated connection shows one mandatory
  profile notification and opens that device's access selector when clicked.
  Its pending marker remains durable until the tray can present it. The tray
  presents one notification at a time, prioritizes pending profile notices, and
  retains the latest ordinary notification while one is visible.
  Later optional single-device notifications include the current profile; the
  existing multiple-device summary is unchanged.
- The PC's **PC input paused** administrator-app warning appears once per
  connected session. It is rearmed after all devices disconnect and a device
  connects again. The web warning continues to follow the active app.
  **Show desktop** uses Windows' desktop action (Win+D), including for windows
  that do not support minimization. It leaves an already active desktop in place
  and reports success only after Windows confirms the desktop is foreground.
- Unsupported actions are omitted; host-disabled actions explain the relevant
  permission. Manually sent unauthorized commands are rejected.
- Custom screens and Presentation are supported capabilities and remain
  available subject to their action permissions.
- Browser, Spotify, VLC, PowerPoint, and custom executable buttons are
  configured and tested locally. Mobile receives only an opaque action ID and a
  1–10-character label; paths and arguments stay on the PC.
- Custom executable add/edit requires a local warning confirmation and each
  launch revalidates its target.
- Custom pointer is host-wide, off by default, and configurable by size/color.
  Paired devices may toggle it. Cursor overrides return to the configured
  Windows scheme when Voltura Air exits.

### Live screen mirror

- **View PC screen** is a lazy-loaded mobile tool. It remains visible on hosts
  that support it and explains whether the effective **View PC screen** permission
  or a fresh identity-pinning pairing is required.
- Direct viewing uses LAN ICE. With the official Cloud Relay, compatible
  devices automatically try a direct route alongside TURN when permitted.
  When TURN is selected, Air renews its 15-minute credentials while the
  current mirror remains active. All cloud media paths use **High** (8 Mbps),
  **Standard** (4 Mbps), or **Data saver** (2 Mbps). At the service-defined monthly
  TURN transfer warning threshold the service forces Data saver. At the cutoff it stops issuing
  credentials while command relay remains available. The host shows the
  provider's current used-versus-remaining allowance and thresholds on Connection.
- A confirmed direct picture can continue when unused TURN credentials
  expire. Switching to TURN then requires fresh authorization. On sustained
  network loss and visible degradation Air can prepare a TURN replacement.
  For this switch it keeps the original until the phone decodes a picture
  on the replacement. An unchanged desktop stays visible.
- Relay renewal preserves the display, sound setting, fullscreen and picture
  quality. If renewal fails or the service changes its quality ceiling, viewing
  reconnects before the existing credentials expire. Before a recording that
  could overlap renewal, the connection renews first so the five-minute recording
  can use one uninterrupted received track.
- If the same open PWA changes networks while using Relay, Screen View retains
  its signed active-session identity and automatically replaces the interrupted
  media peer after the command connection reconnects. The selected display,
  sound setting, fullscreen, and local zoom survive a successful replacement;
  direct mouse mode is disabled and an active recording is finalized because
  its received track was interrupted. If host cleanup already released the old
  session, the PWA performs one fresh start. It never displaces another paired
  device that acquired the single-viewer slot.
- The bundled Windows libdatachannel peer retains libjuice as its ICE and TURN
  owner. In relay mode a bounded loopback bridge carries libjuice's TURN
  messages over certificate-validated TLS/TCP 443, including the stream framing
  and ChannelData padding required by RFC 8656. The PC therefore needs no
  outbound UDP for relay screen viewing; Direct LAN behavior is unchanged.
- **View PC screen** follows the paired device's profile or explicit Custom value.
- One authorized device can view one selected display at a time. Multiple
  displays are selectable before or during viewing; another device receives a
  busy result. Leaving the workspace stops viewing. Pressing **Stop** on the
  viewing device or in the Windows tray keeps the open workspace idle through
  reconnects and display-list refreshes until the user presses **Start**.
  Interrupted or failed mirrors retain their existing
  automatic recovery behavior unless the user presses **Stop**.
- Screen View shows startup progress until video arrives. The player attaches
  once a video track is present. Audio joins that stream without reloading it.
  If the browser pauses a live player, Air tries to resume it once when the
  page is visible and connected. If playback is blocked or cannot resume,
  **Show video** retries on the existing connection. An unchanged desktop
  can stay on screen indefinitely.
- The same authorized session captures the current default Windows multimedia
  output at 48 kHz stereo and sends Opus beside the video. **High** uses a
  configured nominal 96 kbps in stereo, **Standard** 64 kbps in stereo, and
  **Low** 48 kbps with encoder downmix to mono while retaining the negotiated
  `Opus/48000/2` media contract. Opus constrained VBR means instantaneous packet
  traffic varies with the audio. Device playback starts
  muted in each new viewing session and a visible local **Sound** action enables
  or mutes it. Display switching and Relay renewal retain that mute choice while
  playback is available. If sound cannot resume after renewal, video retries
  muted. Audio unavailability or
  output-device changes are reported in the live view and never stop video.
  Sound notices disappear after eight seconds, including in full screen;
  local PC playback continues normally.
- With Sound on and volume permission available, **−** and **+** adjust PC output
  volume by five percentage points per tap. The top-left **Hide controls / Show
  controls** button hides or restores volume, Sound, screenshot, recording, and
  Scroll/Zoom actions without interrupting playback or recording. Fullscreen and
  the visibility toggle remain available. Controls start visible when opening
  Screen View and retain their visibility across rotation and fullscreen changes.
- **Preferences → Screen viewing** owns the High default. Each paired device may
  inherit it or select High, Standard, or Low from Windows **Devices → Screen
  viewing** or mobile **Menu → Settings → Screen viewing**. A supporting host
  advertises the effective value and whether it is overridden; older hosts omit
  those fields and mobile hides the selector. Changes update the active encoder
  before its next audio frame without restarting capture, replacing tracks,
  renegotiating WebRTC, changing local mute, or interrupting video.
- While a display is live, a camera action can copy one cursor-free frame at the
  selected display's native orientation and resolution, encode it as lossless
  opaque RGB PNG, and send it through the existing one-file Save/Share flow.
  The **View PC screen** and Transfer files permissions are sufficient. The host
  accepts at most 33,177,600 pixels and 64 MiB of encoded PNG, holds no PC
  temporary file or history, and keeps the live mirror running independently
  of the screenshot copy and encode. The device keeps only the existing
  per-tab OPFS partial until native sharing, Discard, cancellation, navigation,
  disconnect, reload, or failure.
  Starting a display switch or ending the live mirror cancels an unfinished
  screenshot. A screenshot already ready to save stays available in the open
  workspace while its connection and permissions remain valid. The camera waits
  for the selected display to be confirmed. If the PC does not acknowledge a
  screenshot request within 30 seconds, the app cancels it and allows a retry.
- On browsers with MediaRecorder and writable OPFS support, a separate Record
  action captures the received PC video directly on the viewing device for up to
  five minutes. It records the clean incoming picture, without the PC cursor
  overlay, device controls, or local zoom. PC sound is included only when Sound is
  on at the start; Sound stays fixed until recording stops. If that live audio
  ends, video recording continues and reports that later sound is unavailable.
  The browser selects supported MP4/H.264/AAC or WebM/VP8/Opus output, with
  8 Mbps requested for video and 96 kbps for included audio.
- Recording requires at least 512 MiB of confirmed available browser storage,
  writes one-second chunks to the existing tab-owned OPFS staging directory,
  stops near 480 MiB, and never exceeds 512 MiB or 16 MiB of queued writes.
  Recording and screenshot staging are mutually exclusive. The five-minute
  limit, Screen View stop, stream loss, or foreground loss finalizes the usable
  partial for Save/Share or Discard; leaving the workspace or page discards it.
  Opening storage, writing a chunk, stopping the recorder, and final storage each have a
  15-second deadline. A failure releases cloned media and reports the error
  immediately. If an abandoned file commit is still running, cleanup removes
  that recording's partial after the commit settles. The displayed duration ends
  when capture stops, excluding storage finalization time.
  Canceled shares and browser downloads remain retryable. Successful native sharing or
  Discard removes the staged file. No recording history, upload, background
  recorder, PC-side copy, permission, protocol, host, or Relay behavior is added.
- Windows Desktop Duplication supplies GPU display frames and cursor metadata.
  HDR-capable capture preserves floating-point scRGB when available and tone maps
  it on the GPU using the selected display's Windows SDR reference white. The
  outgoing stream remains SDR: limited-range BT.709 YCbCr with explicit sRGB
  transfer metadata. SDR capture bypasses tone mapping. Unsupported capture
  configurations retain the original BGRA fallback; this does not provide true
  HDR playback or reproduce a TV's own picture processing.
  D3D11 converts frames to NV12 and a capability-selected hardware Media
  Foundation transform encodes baseline H.264 using the selected display's
  native aspect ratio and resolution/frame-rate combinations within the sender's
  advertised H.264 level, up to 60 frames per second. A direct LAN WebRTC peer
  sends H.264 video and Opus system audio over DTLS-SRTP and cursor/status/audio
  availability over a DTLS data channel.
  Monotonic capture pacing drops early frames from higher-refresh desktops before
  GPU conversion and encoding, so the selected profile's frame rate is a real
  wall-clock ceiling rather than only an encoder timestamp.
  Direct starts at the selected display's native resolution at 30 fps. Automatic
  derives a readable resolution floor from that display's physical pixels and
  effective Windows scaling; it reduces frame rate and generated intermediate
  resolutions without crossing that floor. Three bounded sender-pressure events
  or a sustained decoding shortfall can lower one profile. Pauses while
  reading a still desktop do not by themselves reduce quality. If the first
  picture is slow to arrive or a sustained bandwidth estimate falls below
  half the target, Air can skip directly to a lower bitrate. At the minimum
  frame rate it can increase compression to preserve readable dimensions.
  Six seconds of healthy
  receiver decoding probes one profile upward. Sustained receiver loss
  or sender pressure during the probe rolls it back and cools down before retry.
  An encoder-rejected profile uses the bounded fallback and later becomes
  eligible again.
- Direct Screen View has **Automatic**, **Full resolution**, and **Data saver** host
  settings. Full resolution retains the selected display's native dimensions
  while adapting frame rate. At 30 fps it targets 25% more video bitrate than
  Automatic for the same dimensions, within the Direct ceiling.
  Data saver is limited to 4 Mbps and starts within
  1920 x 1080 (1080 x 1920 in portrait). It is the explicit mode allowed to cross the readability floor.
  Relay uses the same adaptive engine within the selected 8/4/2 Mbps ceiling.
  When only the fixed audio allowance would disqualify a profile, the encoder
  fits it into the remaining video budget. This keeps 1080p30 available at 8 Mbps.
  The mobile view shows its actual received resolution, frame rate, and bitrate
  from WebRTC statistics and sends bounded aggregate decoder-health counters
  while the media peer is connected. A disconnect retires the previous sample.
- Screen media is independent of the JSON command socket, so a slow viewer
  cannot delay trackpad or keyboard commands. The WebRTC sender bounds queued
  media, supports packet retransmission and receiver keyframe requests, and
  starts capture only after its video track and event channel connect. A
  keyframe request uses the running hardware encoder when supported, including
  recovery on an unchanged desktop. Supported encoders can adjust bitrate
  and change frame rate at the same resolution without restarting. Air replaces
  the encoder if the driver rejects a change, fails to deliver a new keyframe,
  or needs different dimensions. Pending recovery survives capture timeouts and
  frame pacing. Initial peer setup has a local deadline after the PC accepts
  the request. A transient WebRTC `disconnected` state may recover on the
  existing Screen View peer. Terminal `failed` or `closed` states stop the stream.
  Display discovery also has a local deadline, and a failed transport send gives
  immediate feedback. A display switch that cannot be sent keeps the current mirror.
- Every video budget retains the same fixed 128 kbps transport allowance for
  96 kbps sound plus protocol overhead. Selecting a lower sound preset does not
  increase or otherwise change the video encoder budget. Sound quality is
  explicit only: there is no congestion detector, automatic preset switching,
  polling, timer, or health-check interaction.
- One-finger movement controls the relative pointer. The compact two-finger
  switch defaults to **Zoom**, where spread/pinch locally magnifies the mirror
  from 1× to 10× around the
  gesture midpoint and two-finger drag pans locally. Switching modes preserves
  the current magnification and position. In **Scroll**, two-finger drag scrolls
  the PC; the separate scale action returns the mirror to 1x. A compact corner
  action available in both
  orientations expands the mirror edge-to-edge across the device viewport and
  remains expanded across orientation changes; its explicit exit action restores
  the normal workspace, including while the stream is reconnecting.
  **ABC** and **123** beside **Scroll/Zoom** request the device's text or numeric
  keyboard while staying in the mirror. Input is sent live to the PC under
  **Pointer and keyboard** permission, without a visible local editor or Send step.
  Fullscreen also places **Enter**, **Copy**, and **Paste** at the bottom in both
  orientations. They send Enter, Ctrl+C, and Ctrl+V to the focused Windows app
  under the same permission. Copy and Paste use the PC clipboard. The fullscreen
  shortcuts and device-keyboard actions follow Hide controls. The hidden input
  stays inside the fullscreen workspace. Opening the keyboard may cover content
  while the mirror and controls keep their layout. Native keyboard layout and fullscreen
  interaction remain browser-controlled. Opening or dismissing the keyboard does
  not reset local mirror zoom or pan. Browsers exposing the keyboard-overlay option
  use it while these controls are available and restore it on cleanup. ABC/123
  are omitted when input-mode support is absent; uncertain native-keyboard
  availability does not hide them. **Keys** still opens Keyboard mode.
  Compact Sound, Click, keyboard, display, and Stop controls sit around the responsive
  canvas. Screen View excludes microphone/per-app capture, recording pause or
  editing, annotations, absolute touch, windows, all-monitor composition,
  multiple viewers, and game optimization.
- On browsers with an available fine hovering pointer, supported hosts add a
  session-only mouse-and-keyboard icon action beside **Scroll/Zoom**. It starts
  inactive and directly maps movement, left/right click, drag, and wheel over
  the displayed image while excluding letterbox bars and overlay controls.
  Local zoom and pan remain usable. While the action is active, physical-key
  presses reuse the existing keyboard protocol; printable text, supported keys,
  Escape, and delivered modifier shortcuts are forwarded, while browser-reserved
  shortcuts may remain local. A second activation, navigation, reconnect,
  display or permission change, pointer removal, and stream termination disable
  it and release held buttons. Browser fullscreen may reserve Escape to exit
  fullscreen; leaving fullscreen does not otherwise disable the action. The
  local cursor is hidden only over the image while the mirrored Windows cursor
  remains visible. **Pointer and keyboard** permission is required; a supported
  but blocked device keeps a disabled explanatory action. Click, Keys, and all
  touch gestures are unchanged.
- The Windows tray shows a persistent viewing indicator with the paired device
  name and an immediate Stop action. Its submenu can stop the stream and set
  that device's **View PC screen** permission to **Block** so it cannot reconnect
  until the permission is changed. Both tray actions close the complete menu and
  tell the viewer whether the PC stopped or disallowed it. Permission/toggle
  revocation, disconnect, lock or session loss, host exit, display removal, and
  capture-device loss stop the stream and release native/network resources.
  A superseded Relay control socket releases only Screen View work that it still
  owns, so its delayed disconnect cannot stop a replacement owned by the same PWA.
  Live mirror continues with protected content hidden by Windows. The host
  never switches capture methods to reveal hidden content or the secure desktop.

### Phone webcam

- Phone webcam is a normal app tool and is not behind Developer mode. The Windows
  **Phone webcam** page reports protected-component status and active-phone state,
  previews the same camera exposed to other Windows applications, and directs
  unavailable or mismatched installations to installer maintenance. Windows
  **Installed apps → Voltura Air → Modify** reopens that same retained installer,
  preselects Phone Webcam from its protected installation state, and applies checking
  or unchecking through the existing install/repair/removal transaction. The optional
  installer component owns those changes through an explicit UAC boundary. App
  upgrades compare a source-derived Phone Webcam component revision and leave an
  installed, verified current component untouched; UAC is requested only when the
  component revision changed or its protected installation needs repair or removal.
  The per-user host never elevates its LocalAppData executable.
- **Use phone as webcam** follows the paired device's profile or explicit Custom
  value. Remote controls blocks it; My device allows it.
  Removing a pairing, revoking permission, stopping from the tray, host shutdown,
  capture loss, or transport loss terminates the owned session and returns the
  virtual camera to its waiting frame.
- The paired PWA asks for camera permission explicitly, releases the temporary
  permission probe, lists the cameras returned by the browser, and lets the user
  select one before **Start**. **Preview** opens that camera privately. The framing
  grid stays on the phone. Preview sends nothing to Windows, runs without
  microphone capture, and stops when the PWA is hidden. If its picture stops
  advancing, Air releases the camera so you can retry **Preview**. **Start** can use the
  previewed camera or open the selected camera directly. Losing a previously
  granted camera permission releases capture, including when the browser
  resets the permission to ask again.
  Before opening the camera, choose **Auto** up to 1080p or a **720p cap**.
  Both request up to 30 fps. Auto can reduce the capture limit on the same
  connection after six seconds of poor Windows delivery compared with fresh
  encoder measurements. A slow camera alone cannot trigger the change.
  After a 30-second cooldown and eight seconds of healthy delivery, Auto can
  try the higher limit once per camera selection. The lower limit can return
  if delivery deteriorates again.
  **Capture** shows camera settings. **Encoded** shows available outbound video
  statistics. Compatible Windows hosts report **Received** from decoded frames
  and flag stalled video. These measurements describe the phone-to-PC path.
  They cannot tell whether a meeting app is using the virtual camera.
  Compatible browsers get an initial bitrate estimate for faster startup. If
  sustained packet loss damages video, Windows asks the browser to send less
  video data and raises the limit again as delivery stabilizes.
  **Use microphone** is off by default and appears only when the PC has a ready
  base VB-CABLE endpoint. Selecting it requests microphone permission from that
  gesture. Mute appears in the workspace and expanded camera view once permission
  and an audio track are available. Revoking webcam access on Windows also
  clears the phone's microphone selection.
  While that audio track is actively streaming, the Windows page exposes an
  explicit **Test audio** monitor that reads the same `CABLE Output` capture endpoint
  used by receiving apps and plays it through the default Windows speakers. The
  monitor is never automatic and stops with the page or session. Because it plays
  the phone microphone locally, use headphones or keep the phone away from the
  speakers during the test to avoid acoustic echo or feedback.
- Camera switching checks the browser's reported camera identity when available
  and waits for advancing video in a temporary muted preview before replacing the
  video track. The current microphone and mute state stay intact. The old camera
  remains active if the browser can open both. When exclusive access is required,
  the phone clears its preview and detaches the old video sender before retrying.
  A newer selection, Stop, permission revocation or page hiding cancels the switch.
  After rotation the phone refreshes the selected camera on the same connection.
  If encoder counters stop advancing, recent reports of continuing video from
  Windows keep the current track active. Otherwise a sustained encoder stall
  triggers a camera refresh on the same connection. A browser can re-encode
  one keyframe from a frozen camera. After a stall, Air checks the next
  sample for continued progress. A brief connection interruption can recover
  on the existing peer. If the camera stops, video stays stalled, or
  the media connection fails or stays disconnected for eight seconds, the PWA
  releases capture and tries a fresh authenticated session for the same PC.
  Windows checks for missing decoded frames once a second and requests a fresh
  keyframe after a second of silence. It retries every two seconds and ends the
  session after 18 seconds without video progress so the phone can recover.
  Isolated copies of the same requested picture cannot keep a frozen call
  alive. A continuous stream of a still scene stays connected.
  The expanded workspace stays open, shows recovery progress, and provides **Stop**.
  Recovery uses up to four attempts with increasing delays, including when the
  browser times out finding a route or finishes setup without a Relay route.
  Sustained video progress restores the retry budget. Connecting without
  delivering pictures still counts as a failed attempt.
  Camera permission denial, pairing or permission revocation,
  or a deliberate stop ends recovery. If the browser reports the selected camera is
  unavailable, choose an available camera and start again. A recovered session preserves
  microphone mute. A temporary microphone pause by the browser appears in the
  status and leaves your mute choice intact. If the phone microphone or Windows audio output fails, the PWA recovers
  with video only. If the browser pauses the camera, the PWA waits for it to
  resume the existing track. If the PC session expires during the pause, the PWA
  releases the microphone and waits for video to resume before reconnecting.
  While streaming, a stalled local preview can reattach to a live track
  without restarting the webcam connection. Page hiding releases capture immediately.
  Returning to the visible paired PWA resumes the requested session using a fresh peer.
- Enhanced Direct sends DTLS-SRTP media on the selected private LAN and is free and
  unlimited. The official Cloud Relay automatically considers both direct
  and permitted TURN routes on compatible devices. Direct video keeps
  the same quota-derived 8/4/2 Mbps policy and can continue when unused TURN
  credentials expire. A relayed session renews before its 15-minute deadline.
  A scheduled refresh keeps healthy camera
  and microphone tracks open with the current mute setting while replacing
  the encrypted connection. Voltura-operated Relay use is initially free,
  shares the existing aggregate, service-defined Data Saver threshold and cutoff, and
  adds no webcam-specific account, billing, entitlement, or quota.
- The host receives one H.264 track and decodes it through Media Foundation.
  It accepts bursts of up to four compressed pictures spanning at most 100 ms
  without waiting to fill the queue. A new keyframe supersedes the backlog.
  Windows keeps only the latest decoded image on a fixed NV12 1920 x 1080
  canvas and coalesces closely spaced keyframe requests.
  Adjacent out-of-order fragments within an H.264 picture can be reassembled
  without delaying in-order packets or requesting a new keyframe.
  The Windows preview averages each 2 x 2 block into a
  960 x 540 image and accepts the virtual camera's full 30 fps cadence.
  Larger frames are area-averaged to reduce jagged edges and shimmer in fine
  detail. Smaller frames keep their original resolution. The native camera
  advertises only NV12 1920 x 1080 at 30 fps. A transient camera handoff retains the
  last valid frame; explicit stop, session loss, removal, and shutdown clear it
  immediately to the waiting frame.
- Optional audio adds one bounded Opus track, decoded with libopus when available and written
  to the exact detected VB-CABLE endpoint. Short bursts of microphone packets
  are decoded in order without waiting for more packets. If the decoder falls
  behind, it resumes with the newest packet. When the playback buffer fills, the
  newest complete audio frame takes precedence. Loss concealment uses only space
  left after reserving room for incoming speech. An unexpected playback stop
  ends the audio-enabled webcam session. VB-CABLE is third-party donationware,
  is not included or distributed with Voltura Air, and must be obtained directly
  from VB-Audio under the licence applicable to the user's use.

### Input and Windows actions

- Pointer movement, tap/click, held-button drag, right click, vertical/horizontal
  wheel, pinch zoom, Unicode text, special keys, function keys, browser/media/
  volume keys, and common modifier shortcuts are supported.
- Dispatch failures are reported; stale pointer movement stops after touch ends.
- Unicode text is sent in bounded batches without splitting surrogate pairs.
- The host reads/sets default output volume and mute.
- Allowed actions include sleep, Lock, Blackout, screen saver, display off, sign
  out, restart, and shutdown. Display off can suspend some PCs and requires
  physical input to wake them; it does not sign out the user.
- Blackout covers connected monitors without changing power state and ends on
  local or remote input.
- Keep awake offers Off, timed, date/time, or indefinite modes plus optional
  **Keep screen on**, without changing the selected Windows power plan.
- The host-only **Simulate activity every 59 seconds** option is independent of
  Keep awake modes and sends only an F15 key-up in the signed-in Windows
  session. It never moves or clicks the pointer, and applications that handle
  F15 or use their own presence rules can still react differently.
- Optional JSON Lines application logging is off by default, retained 1–30 days
  (2 days by default), and omits typed text, URLs, pointer coordinates, and
  pairing credentials. Diagnostics provides filters, copy, folder, delete, and
  session-only automatic refresh. Routine Screen View quality adjustments are
  recorded only with the opt-in debug trace described in [setup](setup.md);
  failures and connection recovery remain available with ordinary logging.
  Routine pointer movement and scrolling are excluded, including in PC Screen.

### Usage statistics

- Usage statistics are optional and off until explicitly allowed. A normal
  installer shows equal **Allow usage statistics** and **Do not allow** actions
  only when the installed choice is unset. The safe choice has initial keyboard
  focus and ordinary Next navigation stays disabled until one action is
  activated. Silent installation leaves the choice unset/off. An existing
  Allow or Do not allow choice survives upgrades and reinstalls and skips the
  page; an upgrade from a version without a choice prompts once.
- The installer holds an unset choice only in memory and saves the single
  installed-consent registry value after the verified install transaction
  commits. Cancel, rollback, or pre-commit health failure writes nothing. A
  failed write leaves statistics off and directs the user to Diagnostics. The
  installer never creates the telemetry identifier.
- Installed execution is selected only when the normalized host executable
  directory exactly matches the existing uninstall entry's `InstallLocation`.
  Every other execution is portable. Installed and portable choices and random
  identifiers are separate. A portable copy starts off without a first-run
  popup and preserves a later explicit choice for that Windows account.
- **Diagnostics → Usage statistics** is separate from Application log. It shows
  On/Off, the applicable installed/portable profile, collected categories,
  prohibited categories, the privacy policy, and one serialized Enable/Disable
  action. It never displays the identifier. Enable is effective only after a
  new identifier and Allow are durably saved. Disable becomes locally effective
  first, cancels and clears all telemetry work, saves Do not allow, and removes
  the identifier. Save failures offer **Retry disable**. If removing the old
  local ID fails, **Retry cleanup** keeps statistics off and retries the removal.
- While allowed, the Windows host counts one telemetry-active start per consent-enabled local-identifier lifetime (normally once per process; disabling discards that lifetime, and re-enabling starts a new unlinkable one),
  successful authenticated sessions by Standard Local, Enhanced Direct, or
  Relay, and at most one use per authenticated session in each consent-enabled
  identifier lifetime of Trackpad, Keyboard, Dictation, Media controls,
  Presentation, Custom screens, Files, Screen
  viewing, Phone webcam, and Gyro mouse. These are feature-using sessions, not
  clicks or guaranteed downstream outcomes. The closed content exclusions and
  server retention are owned by the [privacy policy](../PRIVACY.md#optional-usage-statistics).
- The PWA has no telemetry endpoint, identifier, consent state, queue, or
  persistence. It sends only capability-gated functional input context through
  the existing authenticated PC connection. Telemetry is a no-op when disabled
  and never delays input, media, UI, rendering, or connection processing.

### Custom screens

- The Windows editor creates reusable, explicitly saved control screens and
  assigns each screen to any number of paired devices. The library supports
  native-window Preview, duplicate, delete, assignment, and drag-handle ordering;
  screen order is the order shown on mobile. Preview is read-only and uses the
  saved mobile rendering through the host's loopback address beneath fixed
  themed WPF device, orientation, and Rotate controls. The editor also provides
  Preview beside Save; it becomes available after Save and disables again when
  the draft has unpublished changes. Preview device choices include Generic
  phone/tablet, the selected paired Mobile device dimensions when applicable,
  and the maintained phone/tablet sizes used by UI validation. Leaving Custom
  screens closes every open preview window.
- The editor calls its responsive containers panels and uses them rather than
  free coordinates. Regular and collapsible button panels use a 12-column outer
  grid, six snapped widths, content or weighted fill height, and automatic or
  one-to-six explicit button rows. Each button panel places its intrinsic
  button widths using Start, Center, End, Space between, Space around, or Space
  evenly; Start is the default. Fill-height button panels grow to contain their
  configured rows, and the workspace scrolls vertically when those rows exceed
  the available client height. A collapsible panel requires its name as a
  toggle header while retaining the regular panel properties. Its folded state
  in the preview is saved as the device default. Regular and collapsible
  trackpad panels use those same snapped widths, wrapping, content/fill height,
  fill-weight, and orientation rules. They offer optional Left/Right buttons
  beneath the surface in either order, an optional fullscreen/restore control,
  and an optional Touch/Gyro movement selector.
- A standalone Volume slider component reuses the normal mobile volume control
  and existing device volume permission. It occupies 25%, 50%, 75%, or 100% of
  the custom-screen row and may use independent orientation width, order, and
  visibility.
- A Navigation ring component reuses the Remote ring's repeatable directions
  and places it on the regular gridded trackpad surface under the existing remote-input
  permission. The center and surrounding surface both accept pointer gestures.
  It uses 50%, 67%, 75%, or 100% width so every ring zone remains usable, and
  supports content/fill height plus independent orientation width, order, and
  visibility.
- Buttons have separate editor names and visible labels, bundled icons,
  icon/label presentation, compact/standard/wide/fill sizing, and optional
  repeat for actions explicitly marked repeatable. Actions are short literal
  text, a single key or modifier shortcut, a host-local application action, an
  HTTP(S) website, a portable known-application profile, an allow-listed
  host/system action, or a curated media/navigation/browser/Windows action.
  Literal text and custom
  key/shortcut actions are label-only; built-ins and approved applications may
  use bundled icons. Screen and button editor
  names are limited to 24 characters, panel, trackpad, and navigation-ring names to 20, and
  visible button labels to 16.
- The dedicated **Laser pointer** palette item creates a normal button with a
  fixed Laser pointer action, a non-repeatable default configuration, and a
  Default, Red, Green, or Blue color choice. Default follows the current
  Presentation laser color; explicit colors override only that activation.
  Laser buttons retain the normal name, label, icon, size, row, orientation,
  movement, and delete properties and cannot be created by changing a generic
  button's action type.
- The shortcut builder stages a command before applying it. Selected modifiers
  leave the available choices and appear in the command preview in selection
  order. A selected letter or number remains visibly selected. The editor does
  not offer AltGr together with Ctrl or Alt because those choices overlap on
  Windows keyboard layouts. The Letter
  or number selector provides A-Z and 0-9. Dedicated Function
  and Special key selectors provide F1-F12,
  Backspace, Delete, Enter, Insert, Page up/down, Home, End, and the four arrow
  keys. A Symbol key selector provides common punctuation including period,
  comma, and semicolon. A Numpad or media selector covers Numpad0-9, arithmetic
  and decimal keys, media transport, and volume keys. Reset clears the staged command, and **Save command** is
  available once any non-modifier final key completes it; for example,
  `CTRL + ALT + Escape` and `CTRL + SHIFT + Escape` are valid while
  `CTRL + ALT` is not.
- Optional portrait and landscape layouts begin as peer copies of the
  responsive layout; neither orientation becomes the master. Component
  identity, names, labels, and actions remain shared, while each orientation
  independently controls visibility, order, section width, button size, and
  button row. Components added after orientation layouts are enabled start
  visible only in the active orientation. **Hidden controls** lists components
  hidden from the active canvas and can show and select them there.
  Showing a hidden panel also restores all of its contained controls in that
  orientation. Hidden button entries identify their containing panel.
- Drag/drop and the properties panel move components and explicit button rows.
  The selected row is the Add-button target. Dragging follows the pointer with
  a scaled, translucent snapshot that preserves the original grab point while retaining the
  destination marker. Dropping a new or existing button on open workspace
  creates a regular panel and places the button in it. Panels and buttons use a
  compact themed context menu. Dragging a nested button moves only that button;
  panel dragging begins from panel space outside nested interactive controls.
  With orientation layouts enabled, **Hide in Portrait/Landscape** affects only
  that layout and **Delete everywhere** removes the shared component. Delete
  and Hide confirmations are independently configurable; both operations
  remain undoable until Save.
- The component palette scrolls when its available height is constrained.
  Palette labels wrap instead of clipping. The themed dividers around the
  preview resize the component and properties columns from their default
  minimum widths, persist both widths for the signed-in user, and leave the
  remaining space to the uniformly scaled device preview.
  Available components starts expanded, while Layout, Hidden controls, and
  Editing start collapsed; all use the same compact `+`/`−` disclosure rows as
  the properties inspector and support header-level expand-all and collapse-all.
  Hidden controls is a separate row shown when orientation layouts are enabled.
  Layout also controls whether the mobile workspace shows its Back/title row.
  The Action group starts open, and controls
  belonging to the selected action type share a subtle framed background.
  Generated Name and Label groups start open, and the inspector header can
  expand or collapse every property group.
- Definitions and assignments use the exact version-4 lower-camel JSON shape. They are
  stored atomically under the signed-in
  user's application-data folder. Invalid current-format files are preserved
  and reported instead of replaced. Other versions are rejected without
  migration or fallback. A themed recovery dialog can keep the invalid file or
  delete it and start with an empty library.
- The editor's **Validate** action checks the unsaved draft without changing it
  or disabling Save. It uses the real mobile renderer at 360 x 640 and 640 x
  360 to report clipped labels and horizontal overflow, checks shortcut and URL
  validity, and reports unavailable applications or disabled permissions.
  Findings explain potential resolutions and can select the affected panel or
  button; intentional clipping and other warnings remain allowed. Validation
  runs entirely as the signed-in user and never requests administrator rights.
- Successful and rejected Save, assignment, duplicate, reorder, delete,
  preview, and validation operations use the optional Application log. Entries contain
  the operation and outcome only, never screen names, labels, literal text,
  shortcuts, executable details, or drag activity.
- Each saved screen can be exported as a versioned `.volturascreen` package to
  a local file or prepared for submission through the authenticated community
  library upload page. Portable packages reject host-local application actions,
  executable paths, commands, alternate JSON shapes, and device assignments;
  known applications use fixed portable profiles. Imports show panels, buttons,
  and action types, never retain device assignments, and generate new local IDs.
- `npm run screens:official` deterministically generates 14 official Windows 11
  screens plus `catalog.json` and one ZIP bundle from concise source definitions.
  The collection covers VLC, Spotify, Web Browser, Netflix, Prime Video,
  Disney+, Twitch, Plex, Zoom, Windows, Power, Displays, Windows Photos, and
  Blender Numpad. A screen with exactly one known-application target disables
  every control while that application is unavailable. Windows Photos requires
  a usable Microsoft Photos URI handler and never falls back to File Explorer.
  Regeneration is byte-identical when definitions do not change.
- Reviewed community packages are available from
  `https://voltura.se/air/screens/`. Catalog installation opens the same import
  review and never executes actions automatically. The library supports search,
  previews, downloads, account-based ratings, and reports emailed to Voltura Air
  for review. Authors can open
  their submission history directly, remove rejected entries from that history
  without permanently deleting their records, receive approval or rejection
  email, read optional approval or required rejection feedback, and resubmit
  edited metadata for review. Administrators can permanently delete an
  approved entry from the library after confirmation. Administrators can also
  import the complete official ZIP atomically by stable official ID after
  confirming the current Windows 11 smoke matrix; updates preserve package IDs,
  ratings, and download counters.
- The Windows tray menu links directly to the community library.
  The Custom Screens library also provides a **Browse library** button beside
  local import and creation actions.

## Mobile PWA

The mobile web app runs in modern browsers and can be installed where
supported. Its browser profile stores device identity/name, saved PCs, local UI
preferences, text snippets, and theme. App refresh clears caches owned by the current app scope,
unregisters the service worker at the app's own scope, and reloads the shell.
When the service worker finishes installing, it caches the shell and the scripts
and styles needed to start it offline. That startup snapshot stays together
until the browser installs the next build. The installed snapshot can also
serve the shell when the server is temporarily failing. Assets already cached
by the active service worker remain available if a deployment removes their URLs.
The app can also refresh its installed shell once per host build after reconnect.

**Settings → App** offers **Keep this device’s screen on**, off by default and
saved for the current browser installation across PCs. Where the Screen Wake
Lock API is available, it requests a lock only while paired and visible, releases
it on disconnect or hiding, and requests it again on return. The device can
decline or release a lock; the app does not continuously retry. Gyro mouse
retains its own automatic lock and stops when the page is hidden.

**Keep pairing and settings** asks the browser to protect existing website
storage from automatic eviction. The app checks protection once on startup and
requests it automatically once on iOS Safari when needed, or in other browsers
when the Permissions API reports persistent-storage permission as already granted.
Prompt, denied, and unknown permission states use the explicit action. It also
remains available after an unsuccessful startup check or automatic request. Safari's
narrow browser check preserves its silent request where permission querying is
unavailable. The section shows enabled, declined, unavailable, or failed results.
Protection is browser-controlled, is not a backup, and does not prevent manual
deletion. Transfer cleanup, Forget PC, and app cache refresh retain their
existing behavior.

Home screen guidance offers the browser's native install prompt when available.
An App settings information dialog gives Safari and other-browser instructions,
including **Open as Web App** where shown. The guidance is hidden when running
installed. Information icons also explain screen wake lock and storage protection;
their dialogs use the shared close and OK actions.

An optional custom accent overrides the mobile theme's accent. The host
Preferences page owns the global device default. An authenticated device can
save its own override or return to the PC default. The PWA caches the effective
accent for startup and adjusts its contrast against the selected theme's
surfaces. Success, warning, danger, and focus colors stay independent.

### Pairing and connection states

QR open/photo scanning, HTTPS live camera scanning, device-name confirmation,
saved-PC reconnect, and manual origin/address/port/link entry are supported.
Live scanning starts only after the user requests it, prefers the rear camera,
decodes transient frames locally, and returns to photo capture when camera
access is declined, cancelled, unavailable, or interrupted. HTTP keeps photo
capture as the QR option. The UI distinguishes needs
pairing, connecting, paired, rejected, unavailable/retrying, and disconnected.
It explains unreadable/non-Voltura QR codes, expired codes, revoked devices,
invalid reconnect proof, unreachable hosts, and input acknowledgement failures.
Diagnostics copies redact tokens, private keys, challenges, and proofs.

### Diagnostics

- **Diagnostics** is a standalone Support destination in the mobile settings
  drawer. It always shows the web app (Development, Stable, or PC-hosted),
  web-client version, browser, display mode, and
  connection state; a connected PC can add a freshly generated host and computer
  snapshot when the device has **View diagnostics** access.
  The web-app label comes from the loaded JavaScript build's base path, independently
  of the saved PC address or connection method, and is included in copied diagnostics.
- The Voltura Air group shows the effective **Sound quality** from authenticated
  host status when the connected host supports it. This does not add the value
  to the exact diagnostics response or trigger background diagnostics work.
- My device allows View diagnostics, Remote controls blocks it, and Custom stores
  an explicit Allow or Block value. The host checks the effective permission
  before collecting any computer information and returns no partial snapshot when
  access is blocked.
- One snapshot is requested when the page opens and one more only when the user
  selects Refresh. There is no polling, scheduled refresh, history, or proactive
  diagnostics push. A pending mobile request expires after 15 seconds so Refresh
  becomes available again if the reply is lost. The host and mobile views include
  whether enhanced HTTPS capabilities are enabled. Copy actions use only visible `Label: value` rows and report the
  result through the existing temporary toast; the device response excludes
  local paths, Windows usernames, other device names, raw host or WebSocket URLs,
  credentials, tokens, and logs.

### Trackpad

- One-finger movement; tap, long-press, and two-finger right click; physical
  left/right buttons; held-button drag; two-axis scroll; optional **Pinch zoom**.
  When Pinch zoom is enabled, a compact Trackpad switch chooses explicit
  **Scroll** or **Zoom** behavior so one gesture cannot be mistaken for the other.
- The main Trackpad and Presentation's embedded Trackpad offer **Touch** and
  **Gyro** movement. Gyro mouse uses motion sensors in a phone or tablet while
  the user holds the trackpad surface or either mouse button. A surface tap
  clicks, and a double-tap uses the PC's configured double-click behavior. It
  keeps the pointer still during short taps so normal hand movement does not
  break double-click recognition, then begins pointer movement when the surface
  is held. While Gyro is selected, a two-finger drag temporarily takes over the
  surface for the same two-axis PC scrolling as Touch mode. It sends ordinary
  pointer movement, so Presentation's separately controlled laser cursor moves
  naturally without any sensor-specific host behavior. Custom Screen trackpads
  can also provide the same Touch/Gyro selector. Screen View trackpads remain
  touch-only.
- Gyro mouse requires enhanced device features over HTTPS (always present for
  Relay and available through Secure Direct). Motion permission is requested
  from the user's Gyro action and is never remembered as an active mode. Gyro
  stops on release and is disabled when its Trackpad closes, the page becomes
  hidden, or the connection changes. Unsupported, denied, insecure, and
  no-sensor-data states remain visible with recovery guidance. The menu keeps Gyro mouse visible but disabled on insecure connections. Trackpad offers Retry only after a permission denial or when no sensor data arrives.
- Pointer speed, smoothing, acceleration, scroll acceleration/direction,
  gyro sensitivity, haptics, handedness, large buttons, and volume controls.
- Full-screen trackpad and an optional host-enabled gesture debug surface.
- Touch ownership suppresses page scrolling, callouts, and accidental selection
  on the control surface.

### Keyboard

- Live typing or buffered multiline send, mobile text/numeric keyboard choice,
  IME composition, and repeatable editing/navigation keys.
- Buffered keyboard Send and Dictation Send require a paired connection and
  preserve unsent drafts while disconnected or when they exceed the 4,096 UTF-16
  code unit limit. Live keyboard repeats stop on connection loss.
- Optional F1–F12, arrow, control/shortcut, and sleep rows. Sleep requires host
  permission, a local setting, and confirmation.
- Visible shortcuts include select/cut/copy/paste, undo/redo, and forward/reverse
  app switching.

### Remote

- Standard, YouTube, and Kodi mappings cover media, seek, navigation, volume,
  mute, fullscreen, app switching, task view, desktop/window, browser-tab/page,
  and mode-specific actions.
- The quick mode selector shows Standard, YouTube, and Kodi beneath Remote. The
  configured mapping is highlighted, can be changed directly, and is used when
  the main Remote option is selected.
- The default navigation ring includes repeatable directions and a center
  mini-trackpad; an alternative D-pad with OK is available.
- Kodi keeps Up one level, Menu/player controls, Info, subtitle toggle, audio track,
  and window fullscreen beside the navigation control on one screen. The
  navigation control contracts only when those 44-pixel action rails need the
  room. Kodi uses its foreground-app default keyboard mapping, including custom
  keymaps when the user has changed them.
- **Power & session** provides Keep awake, Lock, Blackout, screen saver, display
  off, sign out, restart, and shutdown according to host capability/permission.
  Disruptive actions require an uninterrupted 1.6-second confirmation hold.
  If a request cannot be sent, the sheet stays open and shows the error.
- The Fn panel puts Kodi rewind, fast-forward, subtitle-track, previous/next
  item or chapter, player-details, and aspect-ratio controls first when Kodi is
  selected. It then retains the Windows/browser helpers, validated HTTP/HTTPS
  addresses. Host-approved application buttons remain available in Standard
  and YouTube but are omitted in Kodi so its navigation stays on screen.
  Pending/result feedback stays with the action; URL drafts survive failure.
- Compact layouts move secondary Windows/browser actions behind Fn. Remote
  settings control mappings, helper visibility, and allowed application
  shortcuts.

### Custom screens

- Assigned screens appear in a **Custom screens** Menu group. Opening one uses
  the main workspace and hides the top and bottom mode-button rows. The quick
  mode selector remains available and selecting a standard mode exits the
  custom screen. The saved layout may show or omit its Back/title row; the main
  app header remains available.
- Mobile renders the responsive or active orientation layout against its real
  viewport, retains minimum touch targets, and scrolls when the content cannot
  fit. Optional regular-panel headers, required collapsible-panel headers,
  bundled icons, labels, button rows, regular/collapsible trackpad panels, and
  navigation rings
  inherit the normal theme and control-depth treatment. Button placement
  preserves intrinsic compact/standard/wide widths and applies the saved flex
  distribution. Navigation rings provide repeatable directions on the regular gridded
  trackpad surface under the existing remote-input availability state. Standalone
  volume sliders reuse the normal mute, slider,
  current-value, and permission behavior. Content rows take their
  required height; fill rows divide the remaining workspace by fill weight.
  A collapsible panel starts in its host-saved default state and can then be
  folded or unfolded locally. A trackpad's optional fullscreen control overlays
  the workspace and Restore returns it to the same responsive row and size.
- The PC resolves every opaque button ID at invocation time. Missing approved
  applications and denied permissions leave the control in place but disabled
  with a reason. A stale revision cannot execute; mobile refetches the screen.
  A missing definition reply expires after 15 seconds with reopen guidance;
  unconfirmed button actions stop showing pending after 30 seconds and advise
  checking the PC before retrying. Disconnect releases pending request owners.
- Laser pointer buttons use Presentation-control permission, not Remote input.
  The host remains authoritative for their pressed color and single-device
  ownership. Buttons resolving to the same concrete color appear pressed
  together; leaving the screen sends an idempotent owner-only off request.
- Repeatable arrows, seek, and volume controls use the standard 400 ms initial
  delay and 55 ms cadence and stop on release, cancellation, lost capture,
  visibility loss, unmount, or disconnect.

### Presentation

- The fourth mode controls PowerPoint, Google Slides, or PDF/browser
  presentations. PowerPoint control enumerates open presentations and a
  host-derived, deduplicated list of still-existing PowerPoint files linked by
  saved reports. The mobile chooser receives opaque IDs, titles, and filenames,
  never local paths. Back retains an allowed open or saved selection without
  starting it. A retained saved file can be started from the main controls, and
  **Open and present** remains the chooser shortcut; either explicit start
  starts PowerPoint when necessary, opens that exact host-validated path,
  starts its slideshow, and begins the authoritative session. Starting from any
  authorized phone takes control: the same deck continues its existing session,
  while a different deck saves the previous session automatically before
  starting. Ordinary discovery and control commands never launch a file or fall
  back to global input.
- A sole open PowerPoint presentation is selected automatically. Multiple open
  presentations require an opaque runtime selection. Direct automation supports
  Start from beginning/current, Next, Previous, First, Last, numbered slide,
  End, black/white screen, and explicit automatic-playback pause/resume. While
  already presenting, Start from beginning returns to slide 1 and Start from
  current foregrounds the existing slideshow.
  When the selected presentation is Ready, Voltura Air reports the current editor
  slide when PowerPoint exposes it. Start and numbered navigation start its
  slideshow; Previous and Next start from that known editor slide and then
  navigate once. They remain unavailable rather than guessing when the editor
  slide cannot be read. The same black/white controls use Voltura Air's
  full-display overlay. While Presenting, black/white use PowerPoint's native
  slideshow states. Each slideshow command resolves and brings the selected
  slideshow window to the foreground before it operates.
  Explicitly entering PowerPoint Presentation mode also foregrounds the selected
  open presentation or running show; reconnects, app refreshes, and pointer
  cleanup do not.
- Presentation discovery and saved-file launch live in a dedicated chooser.
  The controller retains only the selected name, slide/state summary, and
  Change action. The chooser remains available during a session and explains
  that starting another deck saves the current session automatically.
- Google Slides and PDF/browser retain their reviewed shortcut controls and
  local timer/report path. Browser-local presenting, slide, and break durations
  use a monotonic clock, so changing the device clock does not alter elapsed
  time. Report dates retain wall-clock timestamps. If saving fails, the timer
  stays frozen for a retry. If you continue presenting, confirmation of the
  earlier save cannot clear the new timing.
- The laser is Voltura Air's custom cursor, not PowerPoint's native laser.
  PowerPoint's arrow visibility is adjusted on a best-effort basis and restored
  to automatic on disable or mandatory cleanup; a native pointer-option failure
  does not disable Voltura Air's cursor. Explicitly starting a presentation
  disables any existing laser as part of the takeover. Presentation mode always
  uses the current default Presentation color. A Custom screen can temporarily request Red, Green, or Blue without
  changing Preferences; its size still follows the global laser size, Default
  follows later preference changes, and an explicit color remains explicit.
- A PowerPoint session starts when mobile starts the slideshow or explicitly
  chooses **Start tracking**. The host owns monotonic timing, manual breaks,
  current/total slide state, and a bounded ordered visit timeline. Black, white,
  and paused slideshow states do not create breaks.
- Any authorized phone may manage breaks and Save/Discard during active or
  paused tracking. Explicitly starting
  the same presentation transfers control while preserving the report; starting
  another presentation saves the prior report automatically. Slideshow exit
  pauses tracking and offers Continue presentation as the primary action, with
  Save/Discard secondary. When PowerPoint is in edit mode, the paused session reconciles
  its current position to PowerPoint's current editor slide while preserving
  the completed visit history. Continue starts from that slide and resumes the
  existing report, visits, and elapsed time; time with the slideshow
  closed is excluded. A different presentation never inherits the paused
  session. The trusted local Presentations page may also save or discard it,
  and the atomic local draft survives disconnect or host restart. Existing
  per-slide totals are derived from the visit timeline.
- Starting a manual break shows a Voltura Air blackout on every display with a
  live break duration and resume guidance. Any local or remote input may dismiss
  the blackout for safety; the host then reminds the presenter that timing
  remains on break until **Resume presentation** is pressed. Resume removes any
  remaining overlay, returns the slideshow to focus, and, if necessary, reopens
  the exact tracked file and restores the last slide before reporting failure.
- The Windows archive filters by title, type, device, and date; shows totals,
  timelines, and detail; and supports rename, file/URL links, deletion, HTML,
  XLSX, PDF, formula-safe CSV, text export, and email drafts. Reports saved
  from authoritative PowerPoint sessions use the selected presentation's
  PowerPoint name and retain its host-only canonical file link.
- Saved reports stay in the signed-in user's local application data.
  A bounded manifest is the sole archive inventory: at most 1,000 report entries
  name content-addressed files and record their length and SHA-256. Store mutations
  are serialized and journaled across artifact and atomic-manifest replacement;
  recovery touches only recorded paths. Unknown files are never imported, shown,
  or deleted, and an unrecognized recovery state leaves the archive unavailable.
  The effective profile-managed Presentation permission gates control,
  session tracking, saved-file launch, and report saves.

### Files

- **Files** is a lazy-loaded, touch-first view of files that remain on the Windows PC or its mapped drives. It is an optional fourth-mode choice and a Menu tool; Presentation remains the default fourth mode. A saved Files choice falls back to Presentation on an older host, then to Dictation when Presentation is also unavailable.
- Below 640 CSS pixels Files shows the left panel; at 640 pixels or wider it shows two equal, independently scrollable panels. Each panel has a drive selector, its own location, selection, sort, and scroll state. The visible active panel receives the shared toolbar and Windows-known-folder menu. Hiding the right panel dismisses its open Rename and Delete confirmations. Valid panel locations are restored per paired device, initially preferring Downloads and Documents.
- Folders sort before files. `..` is first when a parent exists. Name, Size, Type, and Modified are host-sorted across the complete directory; ordinary hidden-only or system-only items, read-only, archive, and reparse-point attributes remain visible. **Hide protected operating system files and folders (recommended)** is enabled globally by default with a per-device Use global/Hide/Show override. The host excludes items carrying both Windows Hidden and System attributes before counts, sorting, pagination, selection, or operations; disabling the effective setting exposes them with their attributes.
- Directory responses contain at most 100 entries and an opaque continuation. Near-end scrolling loads and appends the next page; a failed page preserves loaded rows and shows Retry. Rows are virtualized. Select all represents the complete current directory revision with explicit exclusions, including entries not loaded when Select all was pressed.
- Mobile session, folder, page, Properties, and file-opening acknowledgements have a 15-second wait. Expired replies cannot replace the current view or start a late mirror; unconfirmed opening shows guidance to check the connection and the PC before retrying.
- A transfer start that receives no reply within 30 seconds is canceled so the file transfer can be retried.
- In Cloud Relay, folder commands stay on the encrypted control connection.
  File bytes and screenshots use a separate reliable WebRTC data channel.
  On the official service, compatible devices automatically try a direct
  transfer alongside TURN when permitted.
  If a screenshot would reach the projected monthly cutoff, Air removes TURN
  from the offer or declines the screenshot if only TURN is available. The
  selected path does not change file permissions, integrity checks or cleanup.
- Folder taps navigate; file taps select; checkboxes explicitly multi-select files or folders. A long press on a file, folder, or the current location opens Properties. Names use up to two lines before truncating, and the `..` navigation row carries no file metadata. Navigation is atomic: an unavailable or Windows-protected destination leaves the current panel and connection unchanged and reports the local folder error. File operations distinguish a missing or unavailable item from Windows denying the PC account permission to change it. In one-panel layouts Cut and Copy target the Windows clipboard. In two-panel layouts the primary Copy and Move actions target the other panel's current folder, while a secondary Clipboard menu retains Windows Cut and Copy. Paste, Properties, Delete, Rename, View, Open, Select all, and Unselect all remain directly available.
- Cut, Copy, and Paste use the real Windows Shell file clipboard and interoperate with Explorer. **Open** delegates to the Windows default application and stays in Files; opening a folder launches Explorer. **View** is available for files when both effective Browse/open and PC Screen authorization permit it: the host first confirms the Shell open, then mobile enters the independently authorized encrypted PC Screen mirror. A failed Shell open or unavailable/denied Screen permission leaves Files active with guidance. With one display the mirror starts automatically; multiple displays retain the Screen chooser. Back returns to Files. Delete is confirmed on mobile and uses only the Recycle Bin; the host rejects the whole request before queueing when any item cannot be recycled.
- Copy, Move, Paste, Rename, and Delete return a host job immediately. One mutation runs host-wide while the rest queue within a bounded, fully inspectable operation window. Direct Copy/Move binds both rendered panel revisions before queueing, so later navigation cannot redirect an operation. Jobs expose preparing, running, pause/resume/cancel, conflict attention with Replace/Skip/Cancel and apply-to-all, byte/item progress, rate, ETA, completion/failure, and restart interruption. Every completed, failed, or canceled tracked operation refreshes each panel that may already have changed; refreshed revisions reset their selections, while a failed Copy can preserve the unchanged source selection. Jobs continue across mobile mode changes and reconnects and are visible and controllable only to their originating paired device. The newest completed, failed, canceled, and interrupted history remains available and can be removed individually or cleared together; dismissing history never discards the host's private recovery responsibility. Partial-copy and replacement paths are created only after their recovery records are durably saved. Same-volume moves use a rename even for confirmed replacements. Copy-based moves check the committed bytes against the locked source before deleting a file and remove only empty source folders. Restart recovery removes journaled partial destinations and restores an interrupted replacement's original destination, keeping any new occupant under a separate name. Once a folder replacement is durably committed, only cleanup of the retired backup is retried. Interrupted work does not automatically resume.
- A compact **Transfer** menu handles one file at a time. **Save to this device** stays visible and explains when saving needs a secure connection or the browser lacks writable storage. It is enabled for exactly one explicitly selected PC file when the browser can write OPFS; after transfer it exposes a fresh **Save to Files / Share** action, with browser download fallback and explicit discard. Canceling the native share sheet leaves that action ready to retry while Files remains open; a completed native share frees the transfer slot. Browser downloads of files, screenshots and recordings keep Save and Discard available in the active workspace. Check Downloads before discarding the temporary copy. **Choose file from this device** remains available without OPFS and uploads into the active PC folder. If the destination folder, paired identity, or upload permission changes while the native picker is open, choose the file again for the new context. **Take photo** requests the rear camera through the browser's native capture flow and uploads the returned original image through the same path; browsers without direct capture may show an image picker instead. Upload completion refreshes the destination and selects the host-confirmed row when it is within the bounded loaded pages. There are no device folders, batches, image processing, synchronization, resume, or transfer history.
- One transfer runs host-wide beside existing screen/webcam peers. Transfers show bounded progress and Cancel; 60 seconds without committed progress cancels them, and retry starts from zero. Downloads use a tab-owned temporary browser directory. The tab removes its files on exit, disconnect, permission loss, discard or successful native sharing. A later initialization can reclaim abandoned lock-protected directories. Uploads use the existing mutation queue and Operation Center, cannot pause/resume, validate available PC volume space and Windows names, and resolve conflicts with Replace, Keep both, or Cancel. Refreshing or navigating the panel after admission does not change the captured upload destination. Browser quota and PC free-space checks reject early when available; actual I/O remains authoritative.
- Files keeps the app header and compact mode selector fixed and hides the large mode rows. File lists own ordinary native touch scrolling, including two-finger scrolling, without feature-specific magnification or transformed layout state.
- Separate **Browse and open files**, **Change files**, and **Transfer files** permissions follow the
  device profile or explicit Custom values. The default-on
  protected-operating-system-item filter remains outside profiles and retains its
  global plus per-device policy model. A supported but denied device keeps Files
  visible with permission guidance. Revocation closes opaque navigation sessions
  and cancels that device's active mutation and transfer work. **My device** allows transfer; **Remote controls** blocks it. A complete pre-transfer Custom matrix migrates with transfer blocked; malformed Custom data remains fail-closed.

### Apps

- When the foreground window has higher privileges than the host, Apps first
  shows and verifies the Windows desktop, then activates the selected window
  and checks that it received focus. Only this path minimizes other windows;
  normal app switches activate the selected window directly. This does not
  require administrator rights.

- **Apps** is a lazy-loaded Menu tool for switching between ordinary top-level application windows on the signed-in Windows session and current virtual desktop. Its global quick mode selector remains available, and the Apps header provides a direct Trackpad shortcut beside Refresh. It presents a circular, orientation-responsive horizontal carousel with the same decelerating flick momentum as Terminal scrolling; touching a coasting deck stops it immediately. Tapping the centered card restores a minimized window, maximizes a suitable normal window, and asks Windows to focus it. Swipe up or the explicit Close button posts the application's normal close request, so unsaved-work prompts remain on the PC. A final **Open app** card expands into a vertically scrollable panel of existing host-approved application-launch shortcuts and closes back to the same deck position; the shortcuts retain their separate permission.
- The host applies Windows' generic visible root-owner/last-active-popup and extended-style rules, then filters cloaked, other-session, other-desktop, and untitled windows before returning at most 48 bounded summaries. Voltura Air itself is included only when the separate host-application control setting permits that device. The browser receives a fresh connection-scoped revision and random opaque window IDs; the same verified native identity retains its opaque ID across title changes, while recycled or changed identities do not. Native handles, process IDs, executable paths, icons, commands, and arguments never cross the wire. Every action revalidates the current native window against that revision and current policy. Higher-integrity windows that Windows will not let Voltura Air lifetime-tag remain visible and may be focused, but fail closed for preview and close instead of being omitted or risking a recycled-window action.
- Opening Apps performs one list request. Once the list arrives, the deck waits up to 180 ms for the initial preview, then displays the cards while images load. **Open app** is the initial card when no windows are open. Missing list replies expire after 15 seconds with Refresh guidance. Unconfirmed activate/close actions expire after 30 seconds with guidance to check the PC and refresh before retrying. Refresh, activate, close, a confirmed stale action, a successful launcher action, and returning to Apps after the browser was backgrounded each cause one explicit refresh. A confirmed stale card disappears locally without an error toast. There is no polling, timer-driven capture, background discovery, or work while the tool is closed. The selected title is preserved when possible and the active window is otherwise centered.
- Static card previews require both **Control open applications** and the independently resolved **View PC screen** permission. Apps uses one short-lived WebRTC data channel to request the centered window first, followed by its immediate neighbors. After each image, the host checks for a newer selection before capturing another window. **Refresh** renews eligible previews as their cards come into view. Each card keeps its image during refresh only for the same verified window and cross-fades to the replacement when ready. For minimized windows, Air requests the last thumbnail Windows has available without restoring the window. It may show older content. If no usable image is available, the card shows **Preview unavailable**. Previews are bounded in size and memory and are revoked on replacement, close, disconnect, permission loss, or failure. Direct, Secure Direct, and Relay reuse the existing ICE/TURN and bounded TLS bridge primitives without sharing Screen, Phone webcam, or Files lifecycle owners.
- In Cloud Relay, the window list and actions stay on the encrypted command
  connection. Only the preview images use the separate data channel.
  Compatible devices on the official service automatically try a direct
  path alongside permitted TURN routes. Additional routes
  can arrive while the preview connects. If the estimated preview would
  reach the quota, Air excludes TURN or declines the preview when a direct
  path is unavailable. The app switcher still works without previews.
- **My device** and **Remote controls** allow **Control open applications**. Custom exposes an explicit Allow/Block value; older complete Custom matrices migrate with it blocked. **View PC screen** separately gates previews, Application launch separately gates the final launcher card, and host-window control separately gates the Voltura Air window.

### Terminal

- **Terminal** is a lazy-loaded power-user tool and optional fourth mode. It opens one hidden Windows PowerShell session on the PC through Windows ConPTY; it does not mirror or attach to a visible console. PowerShell starts with `-NoLogo`, loads the normal user profile, and begins in the signed-in user's profile directory.
- The shell runs with Voltura Air's normal unelevated Windows token. It is not sandboxed or command-restricted. Commands can read or change anything that account can access and may open GUI applications on the PC. UAC prompts remain on the physical PC.
- One Terminal session is active host-wide. Only its paired-device owner can type, resize, stop, or resume it. A PC tray indicator names that device and exposes Stop; the start notification and lifecycle records never include commands, output, working directories, or environment values.
- Input and output use a dedicated reliable ordered encrypted WebRTC DataChannel. Records are at most 16 KiB, queued input is capped at 256 KiB, retained unacknowledged output and WebRTC buffered output are each capped at 1 MiB, and one paste gesture is capped at 64 KiB. Backpressure reaches the ConPTY pipes without delaying ordinary commands. One-finger vertical swipes scroll xterm's in-memory scrollback without sending terminal input.
- Navigating within the PWA keeps Terminal active. A transient WebRTC `disconnected` state is allowed to recover without replacing the control or Terminal peer; terminal `failed` or `closed` states enter the reconnect lifecycle. An unexpected connection loss retains the process for 15 minutes and only the same authenticated device may resume from its acknowledged output offset. Reload does not persist terminal contents; starting after reload replaces the detached session. Relay transport renews independently without restarting PowerShell.
- Mobile start, resume, and media setup waits expire after 15 seconds. Late or duplicate replies and offers cannot replace the current connection; an already-confirmed shell remains available to Stop after a setup timeout.
- In Cloud Relay, Terminal start, stop and resume requests stay on the
  encrypted control connection. On the official service, compatible
  devices automatically try a direct path for the separate input and
  output channel, with TURN available in parallel
  when permitted. A confirmed direct channel can keep running while unused
  TURN credentials expire. Renewal preserves the shell and acknowledged offset.
  The hosted app defers refresh while Terminal is active, including when you
  switch to another tool.
- Stop, permission or pairing revocation, device removal, reconnect expiry, natural shell exit, host shutdown, and lifecycle failures close a kill-on-close Windows Job Object so PowerShell and its complete child-process tree terminate. **My device** allows Terminal, **Remote controls** blocks it, and Custom exposes Allow/Block; older complete Custom matrices migrate with Terminal blocked.

### AI Assistant

- **AI Assistant** has a permanent screen in the Windows host and is a
  lazy-loaded Menu tool for a paired device using exactly the **My device**
  profile. The host navigation remains visible when Codex is missing and shows
  a concise install, sign-in, or repair state with Retry. The mobile tool appears
  when the Codex command-line component and bundled Voltura Air knowledge are
  available; it has no Developer tools toggle or separate permission. Remote
  controls, Custom, unpaired, and stale-host-identity devices cannot open it.
  Availability is re-evaluated on demand without background polling.
- The mobile tool bounds open, question-acceptance, and new-conversation acknowledgement waits to 30 seconds and offers reconnect guidance if the PC does not confirm. This does not limit the time allowed to produce an answer. Closing or disconnecting the tool invalidates pending replies; reconnect opens a fresh live attachment.
- The Windows host starts a hidden `codex app-server --stdio` child using the
  signed-in user's existing Codex installation, configuration, account, and
  authentication. The phone never connects to an app-server port. Voltura Air
  discovers configured MCP integrations without sending a model turn, restarts
  Codex with each integration disabled, and verifies the effective disabled
  configuration before accepting a question. Codex apps, plugins, browser and
  computer use, hooks, multi-agent work, web search, shell and command
  execution, and network access for tools are disabled.
- The Assistant owns one persistent local Codex thread named **Voltura Air
  Assistant** and loads a bundled skill plus maintained Voltura Air
  documentation. Its only runtime tools search and read that bundled knowledge
  and search likely document filenames under the signed-in user's local profile;
  the file search returns paths, sizes, and modification times, not file contents.
  It cannot change files or settings, control applications or processes, execute
  Voltura Air actions, or use the network as a tool. This is a powerful read-only
  boundary rather than data isolation: names and paths may still be sensitive,
  and the conversation is stored by Codex on the PC.
- The Windows host or one paired device exclusively owns the live Assistant
  session; opening another surface never steals or interrupts it. Device
  questions and answers use the existing authenticated command connection with
  signed open, ask, and reset operations. Text stays within bounded messages,
  long answers are split into ordered chunks, and prompts, responses, paths,
  environment values, and Codex credentials never enter Voltura Air logs or
  telemetry.
- The host and mobile views present a short introduction, example questions, a
  typed composer, Markdown answers, and rotating progress phrases only while
  Codex reports the turn as working. The mobile view additionally offers browser
  speech recognition when available. Markdown image and remote-media syntax is
  inert and ordinary links require an explicit click. Leaving the screen stops
  its private app-server process but does not delete the persistent conversation.
  **New conversation** renames the previous thread locally and creates a fresh
  named Assistant thread.

### Dictation and text transfer

- Buffered Keyboard, Dictation and **Send text to PC** retain their drafts in
  memory when you change tools or reconnect to the same PC. Switching PCs or
  changing the controller identity clears them. An unsent draft defers an
  automatic hosted-app refresh. Reloading or closing the page loses the draft.
- Dictation uses browser speech recognition when available. Each new final
  result is sent through the normal Windows text path and remains visible in
  the editable field. If sending fails, delivery pauses so you can check the
  draft before resuming. Devices without browser speech recognition can use
  their keyboard's dictation in the field instead.
- Dictation and the Assistant share a continuous speech session after the first
  explicit microphone start. **Pause** stops text delivery, not microphone capture.
  Leaving either screen or hiding the app also pauses delivery. Replacing the
  paired connection pauses delivery from Dictation. Resuming requires another
  explicit Listen/microphone press. Results observed while paused are
  discarded, including subsequent final revisions, rather than replayed into the
  next screen. The browser may continue processing audio while paused and can
  independently end capture. The controls disclose this behavior.
- After listening begins, if no final text reaches the active speech input for 15
  seconds, a conditional message suggests fully closing and reopening the
  installed app or web browser. It does not treat silence as proof of failure or
  automatically restart capture. A native start that produces no audio or result
  callback for 15 seconds is instead canceled and cleared so another explicit
  microphone press can retry without closing the app.
- **Send text to PC** handles up to 4,096 characters. Destinations include the
  focused app, clipboard only, configured fresh document/app targets, a new
  text draft, or an email draft. Windows focus determines the target; delivery
  to the protected host UI is refused. On a supporting HTTPS controller,
  explicit **Paste from this device's clipboard** reads plain text from the device clipboard and
  inserts it at the current selection without changing the configured PC
  destination. Denial, failure, empty text, or an oversized result preserves
  the current draft.
- Multiline input preserves line breaks. **Send text + Enter** adds Enter only
  after complete delivery and is unavailable for clipboard-only delivery.
  Sending 2,000+ characters requires confirmation.
- Pending, success, timeout, and delivery failure are explicit. Drafts remain
  after failure or when clear-after-send is off. A successful response clears
  only the unchanged submitted draft, even if another tool is open.
- Up to 20 browser-local snippets of 4,096 characters have unique
  case-insensitive names and can be loaded, reordered, renamed, updated, or
  deleted. Loading never sends automatically.
- **Get text from PC** requests at most 4,096 clipboard characters only after
  explicit activation and requires the effective device permission. **Get PC
  clipboard text into this box** updates the visible field; copy selected text,
  select, cut, clear, and local snippets operate on that field. On a supporting
  HTTPS controller, **Get PC clipboard text into this device's clipboard**
  requests fresh Windows clipboard text on every press and writes it directly
  to the current phone, tablet, or computer clipboard without changing the
  visible field. Both actions remain independently reusable, and failed reads
  or copies keep existing visible text. Editing the field, loading a snippet or
  losing access prevents a pending read from replacing the text. Replacing the
  authenticated connection clears the visible text and pending requests.
  Voltura Air never monitors or synchronizes either clipboard.
- Managed destinations never expose executable paths, process/window IDs,
  matching rules, or clipboard content to mobile. When an explicitly configured
  executable is unavailable, Windows delivery falls back to the clipboard and
  keeps the selected destination. Generated drafts expire after 24 hours unless
  **Keep generated draft files** is enabled.

### Navigation and split layout

Trackpad, Keyboard, and Remote are fixed primary modes. The configurable fourth
mode is Presentation, Files, Terminal, Dictation, Send text, or Get text and defaults to
Presentation. An unavailable Files or Terminal choice falls back to Presentation, then
Dictation; an unavailable Presentation choice falls back to Dictation.
Menu lets users filter available Tools by name or task and star favorites to show them first.
On Standard Local, Phone webcam stays searchable and disabled when the host reports the feature. Both Phone webcam and Gyro mouse show a secure connection requirement when applicable. In Menu and Files, narrow rows use a tappable info icon to reveal the explanation. Enhanced Direct and Cloud Relay provide secure connections.
Search resets when the menu closes. Favorites are local to the browser and do not change the fourth mode or grant permissions.
All tools remain directly available from Menu. Explicitly choosing an available fallback keeps that choice when a previously
unavailable tool returns. The compact mode menu focuses the active mode and
supports arrows, Home/End, Escape, and Tab dismissal.

Wide landscape can show keyboard and trackpad side by side with selectable pane
order, a scrollable keyboard, fixed trackpad, optional header, and
host/per-device mode-button visibility. Volume is hidden in split mode.
