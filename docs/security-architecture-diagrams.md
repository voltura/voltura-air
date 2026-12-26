# Security architecture diagrams

Mermaid diagrams of security-sensitive flows. `docs/architecture.md` owns
subsystem boundaries; `docs/protocol.md` owns the wire contract.

## Runtime data flow

```mermaid
flowchart LR
  Client["PWA / browser client\nuntrusted UI and private-key storage"] -->|"Standard Local HTTP app shell"| HostWeb["Windows host ASP.NET\nDirect: 0.0.0.0:selected port\nRelay or isolated: 127.0.0.1"]
  Client -->|"Relay or Secure Direct\nHTTPS app shell"| Hosted["voltura.se hosted PWA"]
  Client -->|"Standard Local /ws or\nRelay virtual WebSocket"| Session["WebSocketSessionHandler\nOrigin check, authentication,\nmessage validation"]
  Client -->|"HTTPS /s + bounded WSS signaling"| SecureRoom["SecureDirectRoomObject\none offer/answer; no command relay"]
  SecureRoom -->|"authenticated route envelopes"| SecureHost["SecureDirectHostConnection\npending signaling ownership"]
  Client -->|"private direct WebRTC\nDTLS DataChannel"| SecureSocket["SecureDirectWebSocket\nLAN validation + bounded text"]
  SecureSocket --> Session
  Client -->|"WebRTC H.264 + Opus + data channel\nDTLS-SRTP / DTLS"| ScreenStream["ScreenViewCoordinator\none viewer, bounded peer"]
  ScreenStream --> Capture["DXGI GPU frames + cursor\nWASAPI system output\nH.264 + Opus, one selected display"]
  Session -->|"validated signed webcam\nstart and answer"| WebcamStream["PhoneWebcamCoordinator\none producer, bounded peer"]
  Client -->|"DTLS-SRTP H.264\n+ explicit optional Opus"| WebcamStream
  WebcamStream --> VirtualCamera["authenticated local frame pipe\nVoltura Air Webcam"]
  WebcamStream -->|"explicit audio only"| Cable["verified local VB-CABLE endpoint\nbounded decode and output"]
  Session --> Pairing["PairingManager\nshort-lived QR tokens\npaired-device records"]
  Pairing --> Store[("pairing.json\nreconnect public keys\naccess profile + Custom matrix")]
  Session --> Policy["HostStatusPayloadFactory\nresolved device permissions"]
  Session --> Handlers["Focused command handlers\ninput, text, clipboard,\nlaunch, URL, power, awake"]
  Session --> CustomHandler["CustomScreenCommandHandler\nassignment + revision + permission"]
  Session --> FileHandler["FileManagerCommandHandler\nbrowse/change permission + opaque references"]
  Session --> Transfer["FileTransferCoordinator\ntransfer permission + signed WebRTC setup"]
  Client <-->|"DTLS one-file records\n+ cumulative ACKs"| Transfer
  Session --> AppsHandler["AppsCommandHandler\nControl open applications + opaque revision"]
  Session --> AppsPreview["Apps preview session\nView PC screen + signed WebRTC"]
  Client <-->|"DTLS bounded JPEG records"| AppsPreview
  Session --> Terminal["TerminalCoordinator\nTerminal permission + signed ownership"]
  Client <-->|"DTLS terminal records\n+ output ACKs"| Terminal
  Terminal --> ConPTY["ConPTY + kill-on-close Job\nWindows PowerShell as signed-in user"]
  Session --> Assistant["AiAssistantCoordinator\nMy device + pinned identity\none-device ownership"]
  Assistant --> AppServer["hidden Codex app-server stdio\nshell, network, apps and MCP disabled"]
  AppServer --> ReadTools["host-owned read tools\nbundled docs + user-document metadata"]
  Transfer --> FileService
  FileHandler --> FileService["FileManagerService\nrevision validation + one mutation queue"]
  FileService --> FileSystem["Windows Shell, file system,\nRecycle Bin, mapped drives"]
  CustomHandler --> CustomStore[("custom-screens.json\nhost-only actions + assignments")]
  CustomHandler --> Handlers
  AppsHandler --> Windows
  AppsPreview --> Windows
  LocalPreview["Read-only WPF WebView2 window"] -->|"loopback-only saved preview GET"| Preview["Saved preview endpoint\nvisual definition only"]
  Preview --> CustomStore
  Handlers --> Windows["Windows user session\nSendInput, clipboard, window actions,\nprocess launch, power APIs"]

  Internet["Internet-origin website"] -. "browser WebSocket attempt\nOrigin is untrusted input" .-> Session
  Lan["LAN attacker"] -. "can reach listener if network allows" .-> HostWeb
  Local["Local user / same-user malware"] -. "can read user profile unless OS account is trusted" .-> Store
```

## Pairing and reconnect flow

```mermaid
sequenceDiagram
  participant Host as Windows host
  participant QR as QR/link
  participant Client as PWA client
  participant Store as Pairing store

  Host->>QR: Create one short-lived pairToken
  QR->>Client: Standard /pair link or hosted /a or /s link
  Note over QR: No host identity or second identifier
  Client->>Client: Generate reconnect key + nonce; hash token ID
    Client->>Host: pair.hello(clientId, pairTokenId, clientNonce, reconnectPublicKey)
    Host->>Client: pair.bootstrap.challenge(serverNonce, host public identity, host HMAC proof)
  Client->>Client: Verify fingerprint + host proof using QR token
    Client->>Host: pair.bootstrap.proof(client HMAC proof)
  Host->>Host: Verify proof; consume current/overlap token
  Host->>Store: Store reconnect public key + pinned host fingerprint
  Host->>Client: pair.accepted(host public identity; no credential)
  Note over Client: Keep reconnect private key and pinned host public identity

  Client->>Host: pair.hello(clientId, deviceName)
  Host->>Store: Load registered public key
  Host->>Client: pair.challenge(clientId, challenge)
  Client->>Client: Sign session challenge with private key
  Client->>Host: pair.proof(clientId, signature)
  Host->>Host: Consume challenge, then verify signature
  Host->>Client: pair.accepted (no credential)

  Host-->>Client: Revocation closes active control sessions
```

## Screen-stream authentication

```mermaid
sequenceDiagram
  participant Client as Paired PWA
  participant Control as Authenticated control session
  participant Peer as WebRTC screen peer
  participant DXGI as Desktop Duplication

  Client->>Control: signed screen.view.start(display)
  Control->>Client: bounded offer SDP + pinned PC identity signature
  Client->>Client: Verify exact offer hash and PC signature
  Client->>Control: bounded answer SDP + reconnect-key signature
  Control->>Peer: Apply authenticated answer
  Peer->>Peer: Gather permitted ICE routes and establish DTLS
  Note over Peer: Official Cloud tries direct and permitted TURN routes in parallel. Direct discovery can reveal network addresses. Force TURN disables it.
  Peer->>DXGI: Begin selected-display duplication
  DXGI-->>Peer: GPU frame + cursor metadata
  Peer-->>Client: DTLS-SRTP H.264 video
  Peer-->>Client: DTLS cursor/status data channel
  Client-->>Peer: RTCP NACK, PLI, and bitrate feedback
  Control-->>Peer: permission/revocation/Stop closes and releases capture
```

## Authorization decision path

```mermaid
flowchart TD
  Frame["Authenticated control frame\nuntrusted JSON"] --> Validate["ClientMessageValidator\nknown type, bounded fields"]
  Validate --> Dispatch["WebSocketSessionHandler\nsingle dispatch point"]

  Dispatch --> Input["pointer.* / keyboard.*"]
  Input --> RemoteInput{"AllowRemoteInput\nhost + per-device"}
  RemoteInput -- "false" --> InputDenied["input.error\nVAIR-INPUT-DENIED"]
  RemoteInput -- "true" --> SendInput["InputCommandHandler\nInputDispatcher\nSendInput"]

  Dispatch --> Text["text.send"]
  Text --> TextPerm{"AllowRemoteInput"}
  TextPerm -- "false" --> TextDenied["text.send.result\nVAIR-TEXT-DENIED"]
  TextPerm -- "true" --> TextSink["TextDestinationService"]

  Dispatch --> Custom["custom.screen.get / invoke"]
  Custom --> CustomGate{"Assignment + exact revision\n+ action permission"}
  CustomGate -- "false" --> CustomDenied["Recoverable custom-screen result\nno action executed"]
  CustomGate -- "true" --> OpaqueAction["Resolve opaque button host-side\nprotected input or approved app service"]

  Dispatch --> Files["file.*"]
  Files --> FilePerm{"Browse/open permission\n+ Change files for mutations\n+ Transfer files for transfer"}
  FilePerm -- "false" --> FileDenied["Recoverable denied result\nno path resolved"]
  FilePerm -- "true" --> FileRevision{"Opaque session + current\ndirectory revision valid"}
  FileRevision -- "false" --> FileStale["stale-panel\nno partial action"]
  FileRevision -- "true" --> FileAction["Windows Shell/file-system action\nunder signed-in user authority"]

  Dispatch --> AppsRequest["apps.list / activate / close / preview"]
  AppsRequest --> AppsGate{"Control open applications\n+ current opaque revision/ID\n+ View PC screen for preview"}
  AppsGate -- "false" --> AppsDenied["Bounded denied/stale result\nno native action or capture"]
  AppsGate -- "true" --> AppsAction["Revalidate native identity\nfocus, normal close, or bounded preview"]

  Dispatch --> TerminalRequest["terminal.start / attach / answer / stop"]
  TerminalRequest --> TerminalPerm{"AllowTerminal + pinned identity\n+ same-device ownership"}
  TerminalPerm -- "false" --> TerminalDenied["Bounded denied/busy result\nno shell access"]
  TerminalPerm -- "true" --> TerminalChannel["Signed WebRTC negotiation\nDTLS DataChannel + ConPTY Job"]

  Dispatch --> AssistantRequest["ai.assistant.open / ask / reset / close"]
  AssistantRequest --> AssistantGate{"Exactly My device + pinned identity\n+ signed operation + ownership"}
  AssistantGate -- "false" --> AssistantDenied["Bounded denied/busy result\nno Codex process started"]
  AssistantGate -- "true" --> AssistantTools["Hidden stdio app-server\nthree host-owned read-only tools"]

  Dispatch --> Privileged["launch / URL / clipboard / power / awake / presentation / audio"]
  Privileged --> SpecificPerm{"Specific resolved device permission"}
  SpecificPerm -- "false" --> RecoverableDeny["Recoverable denied result"]
  SpecificPerm -- "true" --> WindowsAction["Focused Windows API or allowlisted process action"]
```

Assistant Markdown blocks raw HTML and renders image syntax as inert text, so a
model-authored response cannot trigger an automatic remote-media request from
the paired device. Ordinary links require an explicit user click.

## Release and artifact-production flow

```mermaid
flowchart LR
  Gate["Development validation complete\nnpm run build, then npm test"] --> Source["Clean main checkout\nrelease notes prepared"]
  Source --> Local["npm run release:draft\nor npm run release:full\nmaintainer Windows PC"]
  Local --> Prepare["One release lock\nhash-journaled source preparation"]
  Prepare --> Guard["Resolve new version\nor matching resumable draft"]
  Guard --> Package["package-win.ps1\nmobile build\n.NET publish\nNSIS installers"]
  Package --> Artifacts["ZIP + installers\nartifacts/publish"]
  Artifacts --> Mode{"Release command"}
  Mode -->|"release:draft"| Draft["Audited GitHub draft"]
  Mode -->|"release:full"| Public["Published GitHub Latest release"]

  Pin["Private service repo\npins exact public commit"] --> Draft
  Draft --> Hosted["Private dry run + Relay deploy/health\nprepared site upload"]
  Hosted --> Public

  GitHub["GitHub CLI and release API"] -. "publication trust" .-> Mode
  Tooling["NSIS / build tooling"] -. "release-time tool trust" .-> Package
  Maintainer["Maintainer"] --> Local
```

## Signed automatic-update boundary

```mermaid
flowchart LR
  GitHub[GitHub Release assets] --> Manifest[raw manifest plus signature]
  Manifest --> Verify[pinned RSA public key]
  Verify --> Pending[owned pending installer]
  Pending --> Explicit[explicit install and restart]
```

## Windows installer promotion boundary

```mermaid
flowchart LR
  Payload["Complete embedded payload\nSHA-256 manifest"] --> Stage["Unique sibling staging\nextract + verify"]
  Stage --> Stop["Stop only installed-path\nVolturaAir.Host.exe"]
  Stop --> Journal["Installer journal outside\ninstallation directory"]
  Journal --> Promote["Current to owned backup\nstaging to current"]
  Promote --> Health["Bounded isolated\nhost health check"]
  Health -->|"pass"| Register["Shortcuts and uninstall metadata\nthen delete backup"]
  Health -->|"fail"| Restore["Verify and restore backup"]

  Uninstall["Uninstall"] --> Webcam["Remove fixed protected\nPhone Webcam component"]
  Webcam --> Removal["Register recovery copy\njournal + rename to owned removal"]
  Removal --> Cleanup["Delete exact owned removal\nthen user registrations"]
```
