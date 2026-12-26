import type { RemoteModeId } from "../settings/remoteSettings";

export interface PairHelloMessage {
  type: "pair.hello";
  clientId: string;
  deviceName: string;
  platform?: string;
  browser?: string;
  displayMode?: "browser" | "installed" | "unknown";
  pairTokenId?: string | undefined;
  clientNonce?: string | undefined;
  reconnectPublicKey?: string | undefined;
}

export interface PairBootstrapProofMessage {
  type: "pair.bootstrap.proof";
  clientId: string;
  proof: string;
}

export interface PairProofMessage {
  type: "pair.proof";
  clientId: string;
  signature: string;
}

export interface PairDisconnectMessage {
  type: "pair.disconnect";
}

export interface DeviceRenameMessage {
  type: "device.rename";
  deviceName: string;
}

export interface HealthPingMessage {
  type: "health.ping";
}

export interface StatusGetMessage {
  type: "status.get";
}

export interface PointerSpeedSetMessage {
  type: "pointer.speed.set";
  pointerSpeed: number;
}

export interface AppearanceModeButtonsSetMessage {
  type: "appearance.mode-buttons.set";
  showModeButtons: boolean;
}

export interface AppearanceControlDepthSetMessage {
  type: "appearance.control-depth.set";
  controlDepth: boolean;
}

export interface AppearanceAccentColorSetMessage {
  type: "appearance.accent-color.set";
  accentColor: string | null;
}

export type ScreenViewSoundQuality = "high" | "standard" | "low";

export interface ScreenViewSoundQualitySetMessage {
  type: "screen.view.sound-quality.set";
  soundQuality: ScreenViewSoundQuality | null;
}

export interface CustomPointerSetMessage {
  type: "custom.pointer.set";
  enabled: boolean;
}

export interface AudioGetMessage {
  type: "audio.get";
}

export interface ServerCapabilities {
  cloudMedia?: "parallel-v1" | "relay-v1" | null;
  enhancedCapabilities?: { enabled: boolean };
  remoteInput?: boolean;
  awake?: AwakeCapability;
  gestureDebug?: boolean;
  inputAck?: boolean;
  inputContextV1?: boolean;
  clipboardRead?: boolean;
  diagnostics?: DiagnosticsCapability;
  presentation?: PresentationCapability;
  power?: PowerCapabilities;
  remoteLaunch?: boolean;
  urlOpen?: UrlOpenCapability;
  sleep?: boolean;
  textTransfer?: boolean;
  volume?: boolean;
  customScreens?: CustomScreensCapability | null;
  screenView?: ScreenViewCapability | null;
  phoneWebcam?: PhoneWebcamCapability | null;
  fileManager?: FileManagerCapability | null;
  apps?: AppsCapability | null;
  terminal?: TerminalCapability | null;
  aiAssistant?: AiAssistantCapability | null;
}

export interface AppsCapability {
  enabled: boolean;
  permissionGranted: boolean;
  canUse: boolean;
  previewAvailable: boolean;
}

export interface AppsWindowSummary {
  windowId: string;
  title: string;
  applicationName: string;
  active: boolean;
  minimized: boolean;
  maximizeSupported: boolean;
  previewSupported: boolean;
}

export interface AppsListMessage {
  type: "apps.list";
  operationId: string;
}

export interface AppsWindowActionMessage {
  type: "apps.activate" | "apps.close";
  operationId: string;
  revision: string;
  windowId: string;
}

export interface AppsPreviewAnswerMessage {
  type: "apps.preview.answer";
  operationId: string;
  offerOperationId: string;
  previewId: string;
  answerSdp: string;
  clientSignature: string;
  relayTrickle?: true;
}

export interface AppsPreviewIceMessage {
  type: "apps.preview.ice";
  offerOperationId: string;
  operationId: string;
  previewId: string;
  candidate: string;
  sdpMid: string;
  clientSignature: string;
}

export interface AppsPreviewStopMessage {
  type: "apps.preview.stop";
  operationId: string;
  previewId: string;
}

export interface AppsListResultMessage {
  type: "apps.list.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  revision?: string | null;
  windows: AppsWindowSummary[];
}

export interface AppsWindowActionResultMessage {
  type: "apps.activate.result" | "apps.close.result";
  operationId: string;
  windowId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}

export interface AppsPreviewOfferMessage {
  type: "apps.preview.offer";
  operationId: string;
  previewId: string;
  offerSdp: string;
  hostSignature: string;
  iceServers?: RTCIceServer[] | null;
  turnExpiresAt?: string | null;
}

export interface AppsPreviewAnswerResultMessage {
  type: "apps.preview.answer.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}

export interface AppsPreviewEndedMessage {
  type: "apps.preview.ended";
  previewId: string;
  reason: string;
  message: string;
}

export type AppsServerMessage =
  | AppsListResultMessage
  | AppsWindowActionResultMessage
  | AppsPreviewOfferMessage
  | AppsPreviewAnswerResultMessage
  | AppsPreviewEndedMessage;

export interface AiAssistantCapability {
  enabled: boolean;
  available: boolean;
  permissionGranted: boolean;
  canUse: boolean;
  requiresRepair: boolean;
  active: boolean;
  ownedByClient: boolean;
  working: boolean;
  failureCode?: string | null;
}

export interface AiAssistantOpenMessage {
  type: "ai.assistant.open";
  operationId: string;
  clientSignature: string;
}
export interface AiAssistantAskMessage {
  type: "ai.assistant.ask";
  operationId: string;
  question: string;
  clientSignature: string;
}
export interface AiAssistantResetMessage {
  type: "ai.assistant.reset";
  operationId: string;
  clientSignature: string;
}
export interface AiAssistantCloseMessage {
  type: "ai.assistant.close";
  operationId: string;
}
export interface AiAssistantResultMessage {
  type:
    | "ai.assistant.open.result"
    | "ai.assistant.ask.result"
    | "ai.assistant.reset.result"
    | "ai.assistant.close.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}
export interface AiAssistantMessageEvent {
  type: "ai.assistant.message";
  sequence: number;
  messageId: string;
  chunkIndex: number;
  finalChunk: boolean;
  sender: "user" | "assistant";
  text: string;
}
export interface AiAssistantStateEvent {
  type: "ai.assistant.state";
  state: "ready" | "working" | "failed";
  message?: string | null;
}
export interface AiAssistantSnapshotEvent {
  type: "ai.assistant.snapshot.start" | "ai.assistant.snapshot.complete";
  messageCount?: number;
}
export interface AiAssistantClosedEvent {
  type: "ai.assistant.closed";
  reason: string;
}
export type AiAssistantServerMessage =
  | AiAssistantResultMessage
  | AiAssistantMessageEvent
  | AiAssistantStateEvent
  | AiAssistantSnapshotEvent
  | AiAssistantClosedEvent;

export interface TerminalCapability {
  enabled: boolean;
  permissionGranted: boolean;
  canUse: boolean;
  requiresRepair: boolean;
  active: boolean;
  ownedByClient: boolean;
  terminalId?: string | null;
  shell: "windows-powershell";
  reconnectGraceSeconds: number;
}

export interface TerminalStartMessage {
  type: "terminal.start";
  operationId: string;
  columns: number;
  rows: number;
  clientSignature: string;
}
export interface TerminalAttachMessage {
  type: "terminal.attach";
  operationId: string;
  terminalId: string;
  acknowledgedOffset: number;
  columns: number;
  rows: number;
  clientSignature: string;
}
export interface TerminalAnswerMessage {
  type: "terminal.answer";
  operationId: string;
  offerOperationId: string;
  terminalId: string;
  answerSdp: string;
  clientSignature: string;
}
export interface TerminalStopMessage {
  type: "terminal.stop";
  operationId: string;
  terminalId: string;
}
export interface TerminalResultMessage {
  type: "terminal.start.result" | "terminal.attach.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  terminalId?: string | null;
}
export interface TerminalActionResultMessage {
  type: "terminal.answer.result" | "terminal.stop.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}
export interface TerminalOfferMessage {
  type: "terminal.offer";
  operationId: string;
  terminalId: string;
  columns: number;
  rows: number;
  acknowledgedOffset: number;
  offerSdp: string;
  hostSignature: string;
  iceServers?: RTCIceServer[] | null;
  turnExpiresAt?: string | null;
  relayUsageCheckedAt?: string | null;
}
export interface TerminalEndedMessage {
  type: "terminal.ended";
  terminalId: string;
  reason: string;
}
export interface TerminalStatusMessage {
  type: "terminal.status";
  terminalId: string;
  state: "connecting" | "active" | "detached";
  acknowledgedOffset: number;
}
export type TerminalServerMessage =
  | TerminalResultMessage
  | TerminalActionResultMessage
  | TerminalOfferMessage
  | TerminalStatusMessage
  | TerminalEndedMessage;

export interface DiagnosticsCapability {
  canView: boolean;
}

export interface ComputerDiagnosticsSnapshot {
  windows: string;
  system: string;
  processor: string;
  logicalProcessors: string;
  primaryDisplay: string;
  installedMemory: string;
  availableMemory: string;
  systemDisk: string;
  systemUptime: string;
}

export interface MobileDiagnosticAdvisory {
  name: string;
  summary: string;
  details: string;
  code: string;
}

export interface MobileHostDiagnosticsSnapshot {
  generatedAt: string;
  hostVersion: string;
  connectionMethod: string;
  enhancedCapabilities: string;
  relayStatus: string;
  relayEndpointType: string;
  relayFailureCode: string;
  pairingState: string;
  windowsLockPolicy: string;
  applicationLogging: string;
  applicationLogRetention: string;
  pairedDeviceCount: number;
  connectedDeviceCount: number;
  pcName: string;
  selectedAdapter: string;
  selectedIp: string;
  selectedPort: number;
  advisories: MobileDiagnosticAdvisory[];
  computer: ComputerDiagnosticsSnapshot;
}

export interface DiagnosticsGetMessage {
  type: "diagnostics.get";
  operationId: string;
}

export interface DiagnosticsGetResultMessage {
  type: "diagnostics.get.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  snapshot?: MobileHostDiagnosticsSnapshot;
}

export type InputContext =
  | "trackpad"
  | "keyboard"
  | "dictation"
  | "media-controls"
  | "presentation"
  | "custom-screens"
  | "screen-view"
  | "gyro-mouse";

export interface FileManagerCapability {
  canBrowse: boolean;
  canModify: boolean;
  canTransfer?: boolean;
  hidesProtectedSystemItems: boolean;
  maxPageSize: number;
}

export interface FileManagerEntry {
  id: string;
  name: string;
  kind: "file" | "folder";
  extension: string;
  size?: number | null;
  modifiedUtc: string;
  attributes: string[];
}

export interface FileManagerPanelPage {
  panel: "left" | "right";
  revision: string;
  displayPath: string;
  parentId?: string | null;
  driveId?: string | null;
  sortBy: "name" | "size" | "type" | "modified";
  descending: boolean;
  totalCount: number;
  entries: FileManagerEntry[];
  continuation?: string | null;
}

export interface FileManagerSession {
  sessionId: string;
  drives: {
    id: string;
    label: string;
    driveType: string;
    freeBytes?: number | null;
    totalBytes?: number | null;
  }[];
  shortcuts: { id: string; label: string }[];
  left: FileManagerPanelPage;
  right: FileManagerPanelPage;
}

export interface FileManagerProperties {
  entryId: string;
  name: string;
  fullPath: string;
  kind: "file" | "folder";
  extension: string;
  size?: number | null;
  createdUtc: string;
  modifiedUtc: string;
  accessedUtc: string;
  attributes: string[];
}

export type FileJobState =
  | "queued"
  | "preparing"
  | "running"
  | "paused"
  | "needs-attention"
  | "canceling"
  | "completed"
  | "failed"
  | "canceled"
  | "interrupted";
export interface FileJobSnapshot {
  jobId: string;
  operation: "copy" | "move" | "paste" | "delete" | "rename" | "upload";
  state: FileJobState;
  queuePosition: number;
  itemsCompleted: number;
  itemsTotal: number;
  bytesCompleted: number;
  bytesTotal: number;
  bytesPerSecond?: number | null;
  etaSeconds?: number | null;
  currentName?: string | null;
  message?: string | null;
  conflictName?: string | null;
  canPause: boolean;
  canResume: boolean;
  canCancel: boolean;
}

export interface FileSelectionMessageFields {
  selectionAll: boolean;
  entryIds: string[];
  excludedEntryIds: string[];
}

export interface FileSessionOpenMessage {
  type: "file.session.open";
  operationId: string;
}
export interface FilePageGetMessage {
  type: "file.page.get";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  continuation: string;
}
export interface FileNavigateMessage {
  type: "file.navigate";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  targetId: string;
}
export interface FileRefreshMessage {
  type: "file.refresh";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
}
export interface FileSortMessage {
  type: "file.sort";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  sortBy: "name" | "size" | "type" | "modified";
  descending: boolean;
}
export interface FilePropertiesGetMessage {
  type: "file.properties.get";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  entryId: string;
}
export interface FileClipboardSetMessage extends FileSelectionMessageFields {
  type: "file.clipboard.set";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  effect: "copy" | "move";
}
export interface FileOpenMessage {
  type: "file.open";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  entryId: string;
}
export interface FileJobsGetMessage {
  type: "file.jobs.get";
  operationId: string;
}
export interface FileJobCreateMessage extends FileSelectionMessageFields {
  type: "file.job.create";
  operationId: string;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  operation: "copy" | "move" | "paste" | "rename" | "delete";
  destinationPanel?: "left" | "right";
  destinationRevision?: string;
  newName?: string;
}
export interface FileJobControlMessage {
  type: "file.job.control";
  operationId: string;
  jobId: string;
  action: "pause" | "resume" | "cancel" | "dismiss";
}
export interface FileJobReorderMessage {
  type: "file.job.reorder";
  operationId: string;
  jobId: string;
  direction: "up" | "down";
}
export interface FileConflictResolveMessage {
  type: "file.job.conflict.resolve";
  operationId: string;
  jobId: string;
  resolution: "replace" | "skip" | "keep-both" | "cancel";
  applyToAll: boolean;
}
export type FileTransferDirection = "download" | "upload";
export interface FileEntryTransferStartMessage {
  type: "file.transfer.start";
  operationId: string;
  direction: FileTransferDirection;
  sessionId: string;
  panel: "left" | "right";
  revision: string;
  entryId?: string;
  fileName?: string;
  declaredSize?: number;
  clientSignature: string;
}
export interface ScreenCaptureTransferStartMessage {
  type: "file.transfer.start";
  operationId: string;
  direction: "download";
  source: "screen-capture";
  screenOperationId: string;
  displayId: string;
  clientSignature: string;
}
export type FileTransferStartMessage =
  | FileEntryTransferStartMessage
  | ScreenCaptureTransferStartMessage;
export interface FileTransferAnswerMessage {
  type: "file.transfer.answer";
  operationId: string;
  transferId: string;
  answerSdp: string;
  clientSignature: string;
}
export interface FileTransferCancelMessage {
  type: "file.transfer.cancel";
  operationId: string;
  transferId?: string;
  requestId?: string;
}

export interface FileSessionOpenResultMessage {
  type: "file.session.open.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  session?: FileManagerSession | null;
}
interface FilePanelResultMessageBase<
  T extends
    | "file.page.get.result"
    | "file.navigate.result"
    | "file.refresh.result"
    | "file.sort.result",
> {
  type: T;
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  page?: FileManagerPanelPage | null;
}
export type FilePanelResultMessage =
  | FilePanelResultMessageBase<"file.page.get.result">
  | FilePanelResultMessageBase<"file.navigate.result">
  | FilePanelResultMessageBase<"file.refresh.result">
  | FilePanelResultMessageBase<"file.sort.result">;
export interface FilePropertiesResultMessage {
  type: "file.properties.get.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  properties?: FileManagerProperties | null;
}
interface FileActionResultMessageBase<
  T extends
    | "file.clipboard.set.result"
    | "file.open.result"
    | "file.job.control.result"
    | "file.job.reorder.result"
    | "file.job.conflict.resolve.result",
> {
  type: T;
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}
export type FileActionResultMessage =
  | FileActionResultMessageBase<"file.clipboard.set.result">
  | FileActionResultMessageBase<"file.open.result">
  | FileActionResultMessageBase<"file.job.control.result">
  | FileActionResultMessageBase<"file.job.reorder.result">
  | FileActionResultMessageBase<"file.job.conflict.resolve.result">;
export interface FileJobCreateResultMessage {
  type: "file.job.create.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  job?: FileJobSnapshot | null;
}
export interface FileJobsStatusMessage {
  type: "file.jobs.status";
  operationId?: string;
  jobs: FileJobSnapshot[];
}
export interface FileTransferStartResultMessage {
  type: "file.transfer.start.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
  transferId?: string | null;
  job?: FileJobSnapshot | null;
}
export interface FileTransferOfferMessage {
  type: "file.transfer.offer";
  transferId: string;
  direction: FileTransferDirection;
  fileName: string;
  declaredSize: number;
  offerSdp: string;
  hostSignature: string;
  iceServers?: RTCIceServer[] | null;
  turnExpiresAt?: string | null;
  relayUsageBytes?: number | null;
  relayUsageCheckedAt?: string | null;
}
export interface FileTransferAnswerResultMessage {
  type: "file.transfer.answer.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}
export interface FileTransferCancelResultMessage {
  type: "file.transfer.cancel.result";
  operationId: string;
  succeeded: boolean;
  code?: string | null;
  message: string;
}
export interface FileTransferStatusMessage {
  type: "file.transfer.status";
  transferId: string;
  direction: FileTransferDirection;
  state: "queued" | "connecting" | "transferring";
  bytesCompleted: number;
  bytesTotal: number;
}
export interface FileTransferResultMessage {
  type: "file.transfer.result";
  transferId: string;
  direction: FileTransferDirection;
  succeeded: boolean;
  code?: string | null;
  message: string;
  fileName: string;
  declaredSize: number;
  jobId?: string | null;
}
export type FileTransferServerMessage =
  | FileTransferStartResultMessage
  | FileTransferOfferMessage
  | FileTransferAnswerResultMessage
  | FileTransferCancelResultMessage
  | FileTransferStatusMessage
  | FileTransferResultMessage;
export type FileManagerServerMessage =
  | FileSessionOpenResultMessage
  | FilePanelResultMessage
  | FilePropertiesResultMessage
  | FileActionResultMessage
  | FileJobCreateResultMessage
  | FileJobsStatusMessage
  | FileTransferServerMessage;

export interface ScreenViewCapability {
  enabled: boolean;
  permissionGranted: boolean;
  canView: boolean;
  requiresRepair: boolean;
  encrypted: true;
  /** Frozen compatibility markers. Adaptive stream limits come from WebRTC negotiation. */
  maxWidth: number;
  maxHeight: number;
  maxFramesPerSecond: number;
  receiverQualityFeedback?: true;
  relayRenewal?: true;
  relayTrickle?: true;
  systemAudio: {
    codec: "opus";
    sampleRate: 48000;
    channels: 2;
  };
  screenshot?: {
    transferPermissionGranted: boolean;
    format: "image/png";
    maxPixels: number;
    maxBytes: number;
  };
  directPointer?: {
    permissionGranted: boolean;
  };
}

export interface PhoneWebcamCapability {
  enabled: boolean;
  permissionGranted: boolean;
  canUse: boolean;
  requiresRepair: boolean;
  microphoneAvailable: boolean;
  decodeReceipts?: true;
  maxWidth: number;
  maxHeight: number;
  maxFramesPerSecond: number;
}

export interface PhoneWebcamStartMessage {
  type: "phone.webcam.start";
  operationId: string;
  captureWidth: number;
  captureHeight: number;
  captureFps: number;
  useMicrophone: boolean;
  decodeReceipts?: true;
  clientSignature: string;
}

export interface PhoneWebcamAnswerMessage {
  type: "phone.webcam.answer";
  operationId: string;
  answerSdp: string;
  clientSignature: string;
}

export interface PhoneWebcamStopMessage {
  type: "phone.webcam.stop";
  operationId: string;
}

export interface PhoneWebcamStartResultMessage {
  type: "phone.webcam.start.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  offerSdp?: string | null;
  hostSignature?: string | null;
  iceServers?: RTCIceServer[] | null;
  turnExpiresAt?: string | null;
  relayUsageBytes?: number | null;
  relayUsageCheckedAt?: string | null;
  relayQuality?: string | null;
  maximumBitrate?: number | null;
}

export interface PhoneWebcamAnswerResultMessage {
  type: "phone.webcam.answer.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface PhoneWebcamStopResultMessage {
  type: "phone.webcam.stop.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface PhoneWebcamReceivedMessage {
  type: "phone.webcam.received";
  operationId: string;
  width: number;
  height: number;
  fps?: number;
  stalled: boolean;
}

export interface PhoneWebcamEndedMessage {
  type: "phone.webcam.ended";
  operationId: string;
  reason:
    | "stopped"
    | "connection-lost"
    | "transport-lost"
    | "decoder-failed"
    | "audio-failed"
    | "permission-revoked"
    | "pairing-revoked"
    | "host-stopped"
    | "offer-expired";
  message: string;
}

export type PhoneWebcamServerMessage =
  | PhoneWebcamStartResultMessage
  | PhoneWebcamAnswerResultMessage
  | PhoneWebcamStopResultMessage
  | PhoneWebcamReceivedMessage
  | PhoneWebcamEndedMessage;

export interface ScreenViewSource {
  id: string;
  label: string;
  width: number;
  height: number;
  isPrimary: boolean;
}

export interface ScreenViewSourcesGetMessage {
  type: "screen.view.sources.get";
  operationId: string;
}
export interface ScreenViewStartMessage {
  turnOnly?: true;
  type: "screen.view.start";
  operationId: string;
  displayId: string;
  clientSignature: string;
  renewalOf?: string;
}
export interface ScreenViewAnswerMessage {
  type: "screen.view.answer";
  operationId: string;
  answerSdp: string;
  clientSignature: string;
  relayTrickle?: true;
}
export interface ScreenViewIceCandidateMessage {
  type: "screen.view.ice.candidate";
  operationId: string;
  candidate: string;
  sdpMid: string;
  clientSignature: string;
}
export interface ScreenViewQualityMessage {
  type: "screen.view.quality";
  operationId: string;
  width: number;
  height: number;
  framesPerSecond: number;
  framesDecoded: number;
  framesDropped: number;
  freezeCount: number;
  packetsLost: number;
}
export interface ScreenViewStopMessage {
  type: "screen.view.stop";
  operationId: string;
}
export interface ScreenViewSourceSetMessage {
  type: "screen.view.source.set";
  operationId: string;
  displayId: string;
}
export interface ScreenViewSourcesResultMessage {
  type: "screen.view.sources.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  sources: ScreenViewSource[];
}
export interface ScreenViewStartResultMessage {
  type: "screen.view.start.result";
  operationId: string;
  displayId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  offerSdp?: string | null;
  hostSignature?: string | null;
  iceServers?: RTCIceServer[] | null;
  turnExpiresAt?: string | null;
  relayUsageBytes?: number | null;
  relayUsageCheckedAt?: string | null;
  relayScreenQuality?: string | null;
}
export interface ScreenViewAnswerResultMessage {
  type: "screen.view.answer.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}
export interface ScreenViewStopResultMessage {
  type: "screen.view.stop.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}
export interface ScreenViewEndedMessage {
  type: "screen.view.ended";
  operationId: string;
  reason: "host-stopped" | "permission-revoked";
  message: string;
}
export interface ScreenViewSourceResultMessage {
  type: "screen.view.source.result";
  operationId: string;
  displayId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface CustomScreenSummary {
  id: string;
  name: string;
  revision: string;
}

export interface CustomScreensCapability {
  catalogRevision: string;
  screens: CustomScreenSummary[];
}

export interface CustomScreenLayoutOverride {
  order: number;
  visible: boolean;
  widthColumns?: number | null;
  size?: "compact" | "standard" | "wide" | "fill" | null;
  row?: number | null;
}

export interface CustomScreenButtonDefinition {
  id: string;
  name: string;
  label: string;
  icon: string;
  presentation: "iconLabel" | "icon" | "label";
  size: "compact" | "standard" | "wide" | "fill";
  repeat: boolean;
  row?: number;
  portrait?: CustomScreenLayoutOverride | null;
  landscape?: CustomScreenLayoutOverride | null;
  enabled: boolean;
  unavailableReason?: string | null;
  confirmation?: "confirm" | "hold" | null;
  confirmationMessage?: string | null;
  laserPointerColor?: LaserPointerColor | null;
}

export interface CustomScreenSectionDefinition {
  id: string;
  name: string;
  showHeader: boolean;
  widthColumns: number;
  heightMode: "content" | "fill";
  fillWeight: number;
  rowLimit: number;
  buttonAlignment: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
  kind: "buttons" | "trackpad" | "volume" | "navigationRing" | "dpad";
  collapsible: boolean;
  initiallyExpanded: boolean;
  trackpadLeftClick: boolean;
  trackpadRightClick: boolean;
  trackpadButtonSide: "left" | "right";
  trackpadFullscreenControl: boolean;
  trackpadGyroControl: boolean;
  trackpadEnabled: boolean;
  trackpadUnavailableReason?: string | null;
  volumeEnabled: boolean;
  volumeUnavailableReason?: string | null;
  portrait?: CustomScreenLayoutOverride | null;
  landscape?: CustomScreenLayoutOverride | null;
  buttons: CustomScreenButtonDefinition[];
}

export interface CustomScreenDefinition {
  id: string;
  name: string;
  revision: string;
  orientationLayoutsEnabled: boolean;
  showNavigationHeader: boolean;
  sections: CustomScreenSectionDefinition[];
}

export interface DeviceViewportSetMessage {
  type: "device.viewport.set";
  width: number;
  height: number;
  orientation: "portrait" | "landscape";
}

export interface CustomScreenGetMessage {
  type: "custom.screen.get";
  operationId: string;
  screenId: string;
}

export interface CustomScreenGetResultMessage {
  type: "custom.screen.get.result";
  operationId: string;
  succeeded: boolean;
  screen?: CustomScreenDefinition;
  code?: string;
  message?: string;
}

export interface CustomScreenInvokeMessage {
  type: "custom.screen.invoke";
  operationId: string;
  screenId: string;
  screenRevision: string;
  buttonId: string;
  enabled?: boolean;
}

export interface CustomScreenInvokeResultMessage {
  type: "custom.screen.invoke.result";
  operationId: string;
  screenId: string;
  buttonId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface PresentationCapability {
  canControl: boolean;
  canSaveReports: boolean;
  laserPointerActive: boolean;
  laserPointerColor?: PresentationLaserColor | null;
  laserPointerDefaultColor?: PresentationLaserColor;
  powerPoint?: PowerPointCapability | null;
}

export type LaserPointerColor = "default" | "red" | "green" | "blue";
export type PresentationLaserColor = Exclude<LaserPointerColor, "default">;

export interface PowerPointPresentation {
  runtimePresentationId: string;
  name: string;
  state: "ready" | "presenting";
  slideCount: number;
  currentSlideIndex?: number | null;
  currentShowPosition?: number | null;
  slideShowState: "ready" | "running" | "paused" | "black" | "white";
}

export interface PowerPointCapability {
  state: "ready" | "busy" | "unavailable";
  foregroundActivationSupported?: boolean | undefined;
  presentations: PowerPointPresentation[];
  availablePresentations?: AvailablePowerPointPresentation[] | undefined;
  session?: PowerPointSession | undefined;
}

export interface AvailablePowerPointPresentation {
  presentationId: string;
  title: string;
  fileName: string;
}

export interface PowerPointSession {
  state: "inactive" | "tracking" | "pending-review";
  runtimePresentationId?: string | null;
  presentationName?: string | null;
  ownerDeviceName?: string | null;
  isOwner: boolean;
  startedAt?: string | null;
  elapsedSeconds: number;
  breakActive: boolean;
  breakElapsedSeconds: number;
  currentSlideIndex?: number | null;
  slideCount: number;
  slideShowState: PowerPointPresentation["slideShowState"];
}

export interface UrlOpenCapability {
  canOpen: boolean;
}

export interface TextTransferTarget {
  mode: "focused" | "configured" | "clipboard";
  displayName: string;
  available: boolean;
}

export interface AwakeCapability {
  canControl: boolean;
  active: boolean;
  mode: "off" | "indefinite" | "timed" | "expiration";
  expiresAt?: string | undefined;
}

export interface PowerCapabilities {
  lock: boolean;
  lockAvailability?: "notExplicitlyDisabled" | "disabledByPolicy" | "unavailable" | undefined;
  blackoutDisplay: boolean;
  displayOff: boolean;
  screenSaver: boolean;
  screenSaverAvailable: boolean;
  signOut: boolean;
  restart: boolean;
  shutdown: boolean;
}

export interface HostStatusMetadata {
  appLaunchActions?: AppLaunchActionSummary[] | undefined;
  defaultRemoteMode?: RemoteModeId | undefined;
  developerMode?: boolean | undefined;
  developerSessionId?: string | undefined;
  hostVersion?: string | undefined;
  webClientBuildId?: string | undefined;
  pcName?: string | undefined;
  pointerSpeed?: number | undefined;
  showModeButtons?: boolean | undefined;
  controlDepth?: boolean | undefined;
  accentColor?: string | null | undefined;
  accentColorOverridden?: boolean | undefined;
  screenSoundQuality?: ScreenViewSoundQuality | undefined;
  screenSoundQualityOverridden?: boolean | undefined;
  customPointerEnabled?: boolean | undefined;
  inputBlockedByElevation?: boolean | undefined;
  selectedAdapterName?: string | undefined;
  selectedIp?: string | undefined;
  selectedPort?: number | undefined;
  textTransferTarget?: TextTransferTarget | undefined;
  webSocketUrl?: string | undefined;
}

export interface PairAcceptedMessage {
  type: "pair.accepted";
  clientId: string;
  pcName: string;
  paired: true;
  capabilities?: ServerCapabilities;
  host?: HostStatusMetadata;
  hostIdentity?: { publicKey: string; fingerprint: string } | undefined;
}

export interface PairDisconnectAcceptedMessage {
  type: "pair.disconnect.accepted";
}

export interface PairChallengeMessage {
  type: "pair.challenge";
  clientId: string;
  challenge: string;
}

export interface PairBootstrapChallengeMessage {
  type: "pair.bootstrap.challenge";
  clientId: string;
  clientNonce: string;
  serverNonce: string;
  hostIdentity: { publicKey: string; fingerprint: string };
  proof: string;
}

export type PairRejectionReason =
  | "pair-first"
  | "invalid-token"
  | "expired-token"
  | "stale-token"
  | "device-revoked"
  | "invalid-proof"
  | "protocol-version-mismatch"
  | "rate-limited"
  | "invalid-message"
  | (string & {});

export interface PairRejectedMessage {
  type: "pair.rejected";
  reason: PairRejectionReason;
}

export interface StatusMessage {
  type: "status";
  connected: boolean;
  message?: string;
  pcName?: string;
  capabilities?: ServerCapabilities;
  host?: HostStatusMetadata;
}

export interface HealthPongMessage {
  type: "health.pong";
}

export interface InputAckMessage {
  type: "input.ack";
  seq?: number;
}

export interface InputErrorMessage {
  type: "input.error";
  seq?: number;
  code?: string;
  message: string;
}

export const maxPointerDelta = 5000;

export interface PointerMoveMessage {
  type: "pointer.move";
  inputContext?: InputContext;
  seq?: number;
  dx: number;
  dy: number;
}

export interface PointerButtonMessage {
  type: "pointer.button";
  inputContext?: InputContext;
  seq?: number;
  button: "left" | "right";
  action: "down" | "up" | "click";
}

export interface PointerWheelMessage {
  type: "pointer.wheel";
  inputContext?: InputContext;
  seq?: number;
  dx: number;
  dy: number;
}

export interface ScreenPointerMoveMessage {
  type: "screen.pointer.move";
  inputContext?: InputContext;
  seq?: number;
  displayId: string;
  x: number;
  y: number;
}

export interface ScreenPointerButtonMessage {
  type: "screen.pointer.button";
  inputContext?: InputContext;
  seq?: number;
  displayId: string;
  x: number;
  y: number;
  button: "left" | "right";
  action: "down" | "up";
}

export interface ScreenPointerWheelMessage {
  type: "screen.pointer.wheel";
  inputContext?: InputContext;
  seq?: number;
  displayId: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface PointerZoomMessage {
  type: "pointer.zoom";
  inputContext?: InputContext;
  seq?: number;
  direction: "in" | "out";
}

export const maxKeyboardTextLength = 4096;
export const maxTextTransferLength = 4096;
export const maxUrlOpenLength = 2048;

export interface KeyboardTextMessage {
  type: "keyboard.text";
  inputContext?: InputContext;
  seq?: number;
  text: string;
}

export interface KeyboardSpecialMessage {
  type: "keyboard.special";
  inputContext?: InputContext;
  seq?: number;
  key: string;
  modifiers?: string[] | undefined;
}

export interface SystemSleepMessage {
  type: "system.sleep";
}

export type PresentationTarget = "powerpoint" | "google-slides" | "pdf";

export type PresentationAction =
  | "next"
  | "previous"
  | "start"
  | "start-current"
  | "first"
  | "last"
  | "goto"
  | "end"
  | "black"
  | "white"
  | "pause"
  | "pointer"
  | "activate";

export interface PresentationCommandOptions {
  enabled?: boolean | undefined;
  runtimePresentationId?: string | undefined;
  slideNumber?: number | undefined;
}

export interface PresentationCommandMessage {
  type: "presentation.command";
  operationId: string;
  target: PresentationTarget;
  action: PresentationAction;
  enabled?: boolean | undefined;
  runtimePresentationId?: string | undefined;
  slideNumber?: number | undefined;
}

export interface PresentationCommandResultMessage {
  type: "presentation.command.result";
  operationId: string;
  target: PresentationTarget;
  action: PresentationAction;
  succeeded: boolean;
  code?: string;
  message: string;
  laserPointerActive: boolean;
  runtimePresentationId?: string | null | undefined;
  presentation?: PowerPointPresentation | null | undefined;
}

export interface PowerPointRefreshMessage {
  type: "presentation.powerpoint.refresh";
  operationId: string;
}

export interface PowerPointRefreshResultMessage {
  type: "presentation.powerpoint.refresh.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  state: PowerPointCapability["state"];
  presentations: PowerPointPresentation[];
}

export interface PowerPointLaunchMessage {
  type: "presentation.powerpoint.launch";
  operationId: string;
  presentationId: string;
}

export interface PowerPointLaunchResultMessage {
  type: "presentation.powerpoint.launch.result";
  operationId: string;
  presentationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  runtimePresentationId?: string | null | undefined;
  presentation?: PowerPointPresentation | null | undefined;
}

export type PresentationSessionAction = "start" | "break" | "save" | "discard";

export interface PresentationSessionMessage {
  type: "presentation.session";
  operationId: string;
  action: PresentationSessionAction;
  enabled?: boolean | undefined;
  runtimePresentationId?: string | undefined;
}

export interface PresentationSessionResultMessage {
  type: "presentation.session.result";
  operationId: string;
  action: PresentationSessionAction;
  succeeded: boolean;
  code?: string;
  message: string;
}

export type AppLaunchActionKind = "browser" | "spotify" | "vlc" | "powerpoint" | "custom";

export interface AppLaunchActionSummary {
  id: string;
  label: string;
  kind: AppLaunchActionKind;
}

export type SystemPowerAction =
  | "lock"
  | "blackoutDisplay"
  | "displayOff"
  | "screenSaver"
  | "signOut"
  | "restart"
  | "shutdown";

export interface SystemPowerMessage {
  type: "system.power";
  operationId: string;
  action: SystemPowerAction;
}

export interface PresentationReportBreak {
  breakNumber: number;
  presentationElapsedSeconds: number;
  breakDurationSeconds: number;
  startedAt: string;
  endedAt: string;
  sessionSlideMinimum?: number;
  sessionSlideMaximum?: number;
  slideNumberAtStart?: number;
  slideNumberAtEnd?: number;
}

export interface PresentationReportSlide {
  slideNumber: number;
  durationSeconds?: number;
}

export interface PresentationReportSavePayload {
  reportId: string;
  target: PresentationTarget;
  startedAt: string;
  endedAt: string;
  utcOffsetMinutes: number;
  plannedDurationSeconds: number;
  presentationDurationSeconds: number;
  endedDuringBreak: boolean;
  breaks: PresentationReportBreak[];
  slides: PresentationReportSlide[];
}

export interface PresentationReportSaveMessage extends PresentationReportSavePayload {
  type: "presentation.report.save";
  operationId: string;
}

export interface PresentationReportSaveResultMessage {
  type: "presentation.report.save.result";
  operationId: string;
  reportId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface SystemPowerResultMessage {
  type: "system.power.result";
  operationId: string;
  action: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface AwakeSetMessage {
  type: "awake.set";
  operationId: string;
  enabled: boolean;
}

export interface AwakeResultMessage {
  type: "awake.result";
  operationId: string;
  enabled: boolean;
  succeeded: boolean;
  code?: string;
  message: string;
}

export type RemoteLaunchAction = "openYoutube" | "startOrActivateKodi";

export interface RemoteLaunchMessage {
  type: "remote.launch";
  action: RemoteLaunchAction;
}

export interface AppLaunchMessage {
  type: "app.launch";
  operationId: string;
  actionId: string;
}

export interface AppLaunchResultMessage {
  type: "app.launch.result";
  operationId: string;
  actionId: string;
  succeeded: boolean;
  code?: string;
  message: string;
}

export interface UrlOpenMessage {
  type: "url.open";
  operationId: string;
  url: string;
}

export interface UrlOpenResultMessage {
  type: "url.open.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  normalizedUrl?: string;
}

export interface TextSendMessage {
  type: "text.send";
  operationId: string;
  text: string;
  sendEnter: boolean;
}

export interface TextSendResultMessage {
  type: "text.send.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  deliveryKind?: "typed" | "pasted" | "clipboard";
}

export interface ClipboardGetMessage {
  type: "clipboard.get";
  operationId: string;
}

export interface ClipboardGetResultMessage {
  type: "clipboard.get.result";
  operationId: string;
  succeeded: boolean;
  code?: string;
  message: string;
  text?: string;
}

export interface AudioMuteToggleMessage {
  type: "audio.mute.toggle";
  inputContext?: InputContext;
}

export interface AudioVolumeSetMessage {
  type: "audio.volume.set";
  inputContext?: InputContext;
  volume: number;
}

export interface AudioStateMessage {
  type: "audio.state";
  volume: number;
  muted: boolean;
}

export type ClientMessage =
  | { type: "cloud.media.negotiate"; policy: "parallel-v1" | "relay-v1" }
  | PairHelloMessage
  | PairProofMessage
  | PairBootstrapProofMessage
  | PairDisconnectMessage
  | DeviceRenameMessage
  | HealthPingMessage
  | StatusGetMessage
  | PointerSpeedSetMessage
  | AppearanceModeButtonsSetMessage
  | AppearanceControlDepthSetMessage
  | AppearanceAccentColorSetMessage
  | ScreenViewSoundQualitySetMessage
  | CustomPointerSetMessage
  | DeviceViewportSetMessage
  | CustomScreenGetMessage
  | CustomScreenInvokeMessage
  | AudioGetMessage
  | PointerMoveMessage
  | PointerButtonMessage
  | PointerWheelMessage
  | ScreenPointerMoveMessage
  | ScreenPointerButtonMessage
  | ScreenPointerWheelMessage
  | PointerZoomMessage
  | KeyboardTextMessage
  | KeyboardSpecialMessage
  | PresentationCommandMessage
  | PowerPointRefreshMessage
  | PowerPointLaunchMessage
  | PresentationSessionMessage
  | PresentationReportSaveMessage
  | SystemSleepMessage
  | SystemPowerMessage
  | AwakeSetMessage
  | RemoteLaunchMessage
  | AppLaunchMessage
  | UrlOpenMessage
  | TextSendMessage
  | ClipboardGetMessage
  | DiagnosticsGetMessage
  | AudioMuteToggleMessage
  | AudioVolumeSetMessage
  | ScreenViewSourcesGetMessage
  | ScreenViewStartMessage
  | ScreenViewAnswerMessage
  | ScreenViewIceCandidateMessage
  | ScreenViewQualityMessage
  | ScreenViewSourceSetMessage
  | ScreenViewStopMessage
  | PhoneWebcamStartMessage
  | PhoneWebcamAnswerMessage
  | PhoneWebcamStopMessage
  | FileSessionOpenMessage
  | FilePageGetMessage
  | FileNavigateMessage
  | FileRefreshMessage
  | FileSortMessage
  | FilePropertiesGetMessage
  | FileClipboardSetMessage
  | FileOpenMessage
  | FileJobsGetMessage
  | FileJobCreateMessage
  | FileJobControlMessage
  | FileJobReorderMessage
  | FileConflictResolveMessage
  | FileTransferStartMessage
  | FileTransferAnswerMessage
  | FileTransferCancelMessage
  | AppsListMessage
  | AppsWindowActionMessage
  | AppsPreviewAnswerMessage
  | AppsPreviewIceMessage
  | AppsPreviewStopMessage
  | TerminalStartMessage
  | TerminalAttachMessage
  | TerminalAnswerMessage
  | TerminalStopMessage
  | AiAssistantOpenMessage
  | AiAssistantAskMessage
  | AiAssistantResetMessage
  | AiAssistantCloseMessage;

export type ServerMessage =
  | PairAcceptedMessage
  | PairDisconnectAcceptedMessage
  | PairChallengeMessage
  | PairBootstrapChallengeMessage
  | PairRejectedMessage
  | StatusMessage
  | HealthPongMessage
  | InputAckMessage
  | InputErrorMessage
  | PresentationCommandResultMessage
  | PowerPointRefreshResultMessage
  | PowerPointLaunchResultMessage
  | PresentationSessionResultMessage
  | PresentationReportSaveResultMessage
  | SystemPowerResultMessage
  | AwakeResultMessage
  | AppLaunchResultMessage
  | UrlOpenResultMessage
  | TextSendResultMessage
  | ClipboardGetResultMessage
  | DiagnosticsGetResultMessage
  | AudioStateMessage
  | CustomScreenGetResultMessage
  | CustomScreenInvokeResultMessage
  | ScreenViewSourcesResultMessage
  | ScreenViewStartResultMessage
  | ScreenViewAnswerResultMessage
  | ScreenViewSourceResultMessage
  | ScreenViewStopResultMessage
  | ScreenViewEndedMessage
  | PhoneWebcamServerMessage
  | FileManagerServerMessage;
