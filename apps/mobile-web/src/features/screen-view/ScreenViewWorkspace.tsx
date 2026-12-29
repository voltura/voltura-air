import { expectHostRelay } from "../../foundation/webrtc/hostRelayCandidate";
import {
  credentialDeadline as mediaCredentialDeadline,
  guardTurnExpiry,
  iceConfiguration,
  offerPolicy,
  selectedMediaPath,
  type CloudPolicy,
  type MediaPath,
} from "../../foundation/webrtc/cloudMedia";
import { mediaAnswer } from "../../foundation/webrtc/relayIceCandidates";
import { mediaDiagnostics } from "../../foundation/diagnostics/mediaDiagnostics";
import {
  networkPressure,
  observeScreenPictures,
  prepareReplacementPicture,
} from "./screenDelivery";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent,
} from "react";
import {
  ChevronLeft,
  ClipboardPaste,
  Copy,
  CornerDownLeft,
  Eye,
  EyeOff,
  Camera,
  Circle,
  Keyboard,
  Maximize2,
  Minimize2,
  MonitorUp,
  Mouse,
  MousePointer2,
  Play,
  Square,
  Share2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { ConnectionState } from "../../foundation/connection/connectionTypes";
import type { PcProfile } from "../../foundation/connection/pcProfiles";
import { signClientPayload } from "../../foundation/connection/pairingCredentials";
import { createLocalId } from "../../foundation/identity/localId";
import type { TrackpadSettings, TwoFingerMode } from "../../foundation/input/gestures";
import { usePointerInput } from "../../foundation/input/usePointerInput";
import {
  maxPointerDelta,
  type AudioStateMessage,
  type ClientMessage,
  type ScreenViewCapability,
  type ScreenViewSource,
  type ScreenViewStartResultMessage,
} from "../../foundation/protocol/messages";
import { AnchoredHint } from "../../ui/guidance";
import { subscribeScreenViewResults } from "../../foundation/connection/screenViewResultBus";
import { hashScreenSdp, verifyHostScreenSignature } from "./screenViewCrypto";
import {
  hasOnlyRelayCandidates,
  IceGatheringTimeoutError,
  isRelayCandidate,
  waitForIceGathering,
} from "../../foundation/webrtc/iceGathering";
import { runWebRtcSetupStep } from "../../foundation/webrtc/peerSetup";
import {
  parseScreenPlaintextRecord,
  rememberPendingScreenMedia,
  type PendingScreenMedia,
  type ScreenAudioAvailabilityRecord,
  type ScreenCursorRecord,
} from "./screenViewRecords";
import { screenKeyboardMessage } from "./screenKeyboardInput";
import {
  identityScreenViewTransform,
  normalizedScreenPoint,
  screenCursorImagePosition,
  touchPairGeometry,
  updateScreenViewPinch,
  type NormalizedScreenPoint,
  type ScreenViewPinchStart,
  type ScreenViewTransform,
} from "./screenViewTransform";
import { useScreenViewFullscreen } from "./useScreenViewFullscreen";
import { supportsDeviceFileStorage } from "../../foundation/file-transfer/fileTransferDeviceStorage";
import { useFileTransfer } from "../../foundation/file-transfer/useFileTransfer";
import {
  preferLowDelayVideo,
  screenViewQualityFromStats,
  startScreenViewQualityMonitor,
  type ScreenViewQualitySample,
} from "./screenViewQuality";
import { hasExpectedScreenMedia } from "./screenViewSdp";
import {
  canTrickleScreenViewRelayAnswer,
  hasScreenViewRelayIceBundle,
  sendScreenViewRelayCandidates,
} from "./screenViewRelayIce";
import { ScreenViewRecordingPanel } from "./ScreenViewRecordingPanel";
import { useScreenViewRecording } from "./useScreenViewRecording";
import { screenViewRecordingMaximumDurationMs } from "./screenViewRecording";
import { ScreenViewVolumeControls } from "./ScreenViewVolumeControls";
import { ScreenViewKeyboard } from "./ScreenViewKeyboard";
import "./screen-view.css";

interface Props {
  audioState?: AudioStateMessage | null;
  supportsVolumeControl?: boolean;
  activePc: PcProfile;
  browserPreviewState?: "inactive" | "active" | "permission-blocked";
  capability: ScreenViewCapability;
  clientId: string;
  connectionEpoch?: number;
  onBack: () => void;
  onOpenKeyboard: () => void;
  onTransferNotice?: (message: string, tone: "success" | "error" | "neutral") => void;
  send: (message: ClientMessage) => boolean | void;
  state: ConnectionState;
  trackpadSettings: TrackpadSettings;
}

interface PendingOffer {
  operationId: string;
  turnOnly?: boolean;
  displayId: string;
  requestedAt: number;
  renewalOf?: string;
}
interface PendingSource {
  operationId: string;
  displayId: string;
  previousDisplayId: string;
}
interface RelayRecovery {
  operationId: string;
  displayId: string;
  attemptedEpoch: number | null;
}

const disconnectedRecoveryMs = 8_000;
const diagnostics = mediaDiagnostics("Screen View");
const directStartResponseTimeoutMs = 15_000;
const relayStartResponseTimeoutMs = 25_000;
const peerSetupTimeoutMs = 30_000;
const sourcesResponseTimeoutMs = 10_000;
const stopResponseTimeoutMs = 10_000;
const disconnectedVideoStatus = "Screen video interrupted. Reconnecting for up to 8 seconds...";
const unconfirmedStopMessage =
  "The PC could not confirm that screen capture stopped. Reconnect before trying again.";
const fullscreenKeyboardActions = [
  { label: "Enter on PC", key: "Enter", Icon: CornerDownLeft },
  { label: "Copy on PC", key: "C", modifiers: ["Control"], Icon: Copy },
  { label: "Paste on PC", key: "V", modifiers: ["Control"], Icon: ClipboardPaste },
];

export default function ScreenViewWorkspace({
  activePc,
  audioState = null,
  supportsVolumeControl = false,
  browserPreviewState,
  capability,
  clientId,
  connectionEpoch = 0,
  onBack,
  onOpenKeyboard,
  onTransferNotice,
  send,
  state,
  trackpadSettings,
}: Props) {
  const [sources, setSources] = useState<ScreenViewSource[]>([]);
  const [selected, setSelected] = useState("");
  // Media recovery can run after a display acknowledgment and before React renders it.
  const selectedDisplayRef = useRef("");
  const [sourcePending, setSourcePending] = useState(false);
  const sourceResponseTimerRef = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState(
    browserPreviewState
      ? "Live - Encrypted WebRTC"
      : capability.requiresRepair
        ? "Scan this PC's pairing QR once to trust its screen identity."
        : !capability.enabled
          ? "Screen viewing is unavailable on this PC."
          : !capability.permissionGranted
            ? "Allow this device to view the PC screen in PC permissions."
            : "Choose a display to begin.",
  );
  const [viewing, setViewing] = useState(browserPreviewState !== undefined);
  const [streaming, setStreaming] = useState(browserPreviewState !== undefined);
  const explicitlyStoppedRef = useRef(false);
  const [playerState, setPlayerState] = useState<"normal" | "resuming" | "blocked">("normal");
  const playbackBlocked = playerState === "blocked";
  const livePicture = viewing && playerState === "normal";
  const [qualityText, setQualityText] = useState("");
  const [soundOn, setSoundOn] = useState(false);
  const soundOnRef = useRef(false);
  const soundRequestRef = useRef(0);
  const playbackRequestRef = useRef(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [audioAvailable, setAudioAvailable] = useState(browserPreviewState !== undefined);
  const [audioTrackReady, setAudioTrackReady] = useState(browserPreviewState !== undefined);
  const [audioNotice, setAudioNotice] = useState("");
  const [viewTransform, setViewTransform] = useState<ScreenViewTransform>(
    identityScreenViewTransform,
  );
  const [twoFingerMode, setTwoFingerMode] = useState<TwoFingerMode>("zoom");
  const [directPointerActive, setDirectPointerActive] = useState(browserPreviewState === "active");
  const [directPointerGuidance, setDirectPointerGuidance] = useState(
    browserPreviewState === "active",
  );
  const hasFinePointer = useFineHoverPointer();
  const { workspaceRef, immersive, enterImmersive, exitImmersive } = useScreenViewFullscreen();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLImageElement | null>(null);
  const directPointerSurfaceRef = useRef<HTMLDivElement | null>(null);
  const directPointerButtonRef = useRef<HTMLButtonElement | null>(null);
  const cursorStateRef = useRef<ScreenCursorRecord | null>(null);
  const cursorUrlRef = useRef<string | null>(null);
  const cursorFrameRef = useRef<number | undefined>(undefined);
  const hasVisualFrameRef = useRef(false);
  const decodedRef = useRef<ReturnType<typeof observeScreenPictures> | null>(null);
  const pathRef = useRef<{ policy: CloudPolicy; path: MediaPath; at: number } | null>(null);
  const [mediaPath, setMediaPath] = useState<MediaPath | null>(null);
  const fallbackAfterRef = useRef(0);
  const downgradeRef = useRef<(() => void) | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const peerSetupRef = useRef<AbortController | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const eventsRef = useRef<RTCDataChannel | null>(null);
  const pendingOfferRef = useRef<PendingOffer | null>(null);
  const activeOperationRef = useRef<string | null>(
    browserPreviewState ? "browser-preview-operation" : null,
  );
  const [activeOperation, setActiveOperation] = useState<string | null>(
    browserPreviewState ? "browser-preview-operation" : null,
  );
  const sourcesRequestRef = useRef<string | null>(null);
  const sourcesRequestTimerRef = useRef<number | undefined>(undefined);
  const pendingSourceRef = useRef<PendingSource | null>(null);
  const pendingAnswerRef = useRef<string | null>(null);
  const pendingStopRef = useRef<string | null>(null);
  const blockingStopRef = useRef<string | null>(null);
  const [blockingStop, setBlockingStop] = useState(false);
  const startResponseTimeoutRef = useRef<number | undefined>(undefined);
  const negotiationGenerationRef = useRef(0);
  const credentialRenewalRef = useRef<number | undefined>(undefined);
  const renewalRestartRef = useRef<number | undefined>(undefined);
  const renewalRef = useRef<{
    operationId: string;
    peer: RTCPeerConnection | null;
    setup?: AbortController;
  } | null>(null);
  const [credentialDeadline, setCredentialDeadline] = useState<number | null>(null);
  const recordAfterRenewalRef = useRef(false);
  const [recordAfterRenewal, setRecordAfterRenewal] = useState(false);
  const disconnectedRecoveryRef = useRef<{ deadline: number; timer: number | undefined } | null>(
    null,
  );
  const recoverLostVideoRef = useRef<(() => void) | null>(null);
  const relayRecoveryRef = useRef<RelayRecovery | null>(null);
  // A fresh automatic start still belongs to the viewing request it replaces.
  const fallbackFromOperationRef = useRef<string | null>(null);
  const lastConnectionEpochRef = useRef(connectionEpoch);
  const lastActivePcIdRef = useRef(activePc.id);
  const stopQualityMonitorRef = useRef<(() => void) | null>(null);
  const qualitySampleRef = useRef<ScreenViewQualitySample | null>(null);
  const pointerInput = usePointerInput({
    send,
    sessionKey: connectionEpoch,
    state,
    trackpadSettings,
    twoFingerMode: "scroll",
    inputContext: "screen-view",
  });
  const viewTransformRef = useRef(viewTransform);
  const pinchRef = useRef<
    (ScreenViewPinchStart & { mode: "local" | "remote"; touchIds: number[] }) | null
  >(null);
  const suppressPointerUntilClearRef = useRef(false);
  const directPointerActiveRef = useRef(browserPreviewState === "active");
  const heldDirectButtonsRef = useRef<Set<"left" | "right">>(new Set());
  const lastDirectPointRef = useRef<NormalizedScreenPoint>({ x: 0.5, y: 0.5 });
  const pendingDirectMoveRef = useRef<NormalizedScreenPoint | null>(null);
  const directMoveFrameRef = useRef<number | undefined>(undefined);
  const directGuidanceTimeoutRef = useRef<number | undefined>(undefined);
  const directWheelRemainderRef = useRef({ dx: 0, dy: 0 });
  const showFullscreenKeyboardActions = viewing && immersive && controlsVisible;
  const isZoomed = viewTransform.scale > 1.01;
  const canUseScreenKeyboard =
    state === "paired" && capability.directPointer?.permissionGranted === true;
  const canUseDirectPointer = viewing && hasFinePointer && canUseScreenKeyboard;
  const canSelectDisplay = state === "paired" && capability.canView && (!streaming || viewing);
  const canCaptureScreenshot =
    state === "paired" &&
    capability.canView &&
    capability.permissionGranted &&
    capability.screenshot?.transferPermissionGranted === true;
  const screenshotTransfer = useFileTransfer(
    activePc,
    clientId,
    canCaptureScreenshot,
    send,
    undefined,
    onTransferNotice,
  );
  const recording = useScreenViewRecording(onTransferNotice);
  const supportsScreenshotStorage = supportsDeviceFileStorage();
  const screenshotBusy =
    screenshotTransfer.presentation.active || screenshotTransfer.presentation.readyToSave;

  function traceScreenView(event: string, detail?: string) {
    if (import.meta.env.DEV) {
      globalThis.console?.debug(`[screen_view] ${event}`, detail ?? "");
    }
  }

  function positionCursor() {
    const cursor = cursorStateRef.current;
    const image = cursorRef.current;
    const video = videoRef.current;
    const stage = stageRef.current;
    const surface = directPointerSurfaceRef.current;
    // Read layout before changing either overlay, once per paint.
    const stageWidth = stage?.clientWidth ?? 0;
    const stageHeight = stage?.clientHeight ?? 0;
    if (surface && video && stage && video.videoWidth > 0 && video.videoHeight > 0) {
      const surfaceScale = Math.min(stageWidth / video.videoWidth, stageHeight / video.videoHeight);
      const surfaceWidth = video.videoWidth * surfaceScale;
      const surfaceHeight = video.videoHeight * surfaceScale;
      surface.style.left = `${(stageWidth - surfaceWidth) / 2}px`;
      surface.style.top = `${(stageHeight - surfaceHeight) / 2}px`;
      surface.style.width = `${surfaceWidth}px`;
      surface.style.height = `${surfaceHeight}px`;
    }
    if (
      !hasVisualFrameRef.current ||
      !cursor ||
      !image ||
      !video ||
      !stage ||
      !cursor.visible ||
      !cursorUrlRef.current ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      if (image) {
        image.hidden = true;
      }
      return;
    }
    const scale = Math.min(stageWidth / video.videoWidth, stageHeight / video.videoHeight);
    const renderedWidth = video.videoWidth * scale;
    const renderedHeight = video.videoHeight * scale;
    const renderedLeft = (stageWidth - renderedWidth) / 2;
    const renderedTop = (stageHeight - renderedHeight) / 2;
    const cursorPosition = screenCursorImagePosition(
      cursor.x,
      cursor.y,
      renderedLeft,
      renderedTop,
      scale,
    );
    image.hidden = false;
    image.style.left = `${cursorPosition.left}px`;
    image.style.top = `${cursorPosition.top}px`;
    image.style.width = `${cursor.width * scale}px`;
    image.style.height = `${cursor.height * scale}px`;
  }

  function scheduleCursorPosition() {
    if (cursorFrameRef.current !== undefined) {
      return;
    }
    cursorFrameRef.current = requestAnimationFrame(() => {
      cursorFrameRef.current = undefined;
      positionCursor();
    });
  }

  function applyViewTransform(next: ScreenViewTransform) {
    viewTransformRef.current = next;
    setViewTransform(next);
    scheduleCursorPosition();
  }

  function sendDirectButton(
    button: "left" | "right",
    action: "down" | "up",
    point: NormalizedScreenPoint,
  ) {
    if (!selected) {
      return false;
    }
    flushDirectMove();
    return (
      send({
        type: "screen.pointer.button",
        inputContext: "screen-view",
        displayId: selected,
        ...point,
        button,
        action,
      }) !== false
    );
  }

  function releaseDirectButtons(point = lastDirectPointRef.current) {
    for (const button of heldDirectButtonsRef.current) {
      sendDirectButton(button, "up", point);
    }
    heldDirectButtonsRef.current.clear();
  }

  function disableDirectPointer() {
    directPointerActiveRef.current = false;
    pendingDirectMoveRef.current = null;
    flushDirectMove();
    releaseDirectButtons();
    directWheelRemainderRef.current = { dx: 0, dy: 0 };
    window.clearTimeout(directGuidanceTimeoutRef.current);
    directGuidanceTimeoutRef.current = undefined;
    setDirectPointerGuidance(false);
    setDirectPointerActive(false);
  }

  function enableDirectPointer() {
    if (!canUseDirectPointer) {
      return;
    }
    directPointerActiveRef.current = true;
    setDirectPointerActive(true);
    setDirectPointerGuidance(true);
    stageRef.current?.focus({ preventScroll: true });
    window.clearTimeout(directGuidanceTimeoutRef.current);
    directGuidanceTimeoutRef.current = window.setTimeout(
      () => setDirectPointerGuidance(false),
      4_000,
    );
  }

  function pointFromDirectSurface(clientX: number, clientY: number, clamp = false) {
    const surface = directPointerSurfaceRef.current;
    return surface
      ? normalizedScreenPoint(clientX, clientY, surface.getBoundingClientRect(), clamp)
      : null;
  }

  function sendPendingDirectMove() {
    directMoveFrameRef.current = undefined;
    const point = pendingDirectMoveRef.current;
    pendingDirectMoveRef.current = null;
    if (point && directPointerActiveRef.current && canUseDirectPointer && selected) {
      send({
        type: "screen.pointer.move",
        inputContext: "screen-view",
        displayId: selected,
        ...point,
      });
    }
  }

  function flushDirectMove() {
    if (directMoveFrameRef.current !== undefined) {
      cancelAnimationFrame(directMoveFrameRef.current);
      sendPendingDirectMove();
    }
  }

  function onDirectMouseMove(event: ReactMouseEvent<HTMLDivElement>) {
    if (!directPointerActiveRef.current || !canUseDirectPointer) {
      return;
    }
    const point = pointFromDirectSurface(event.clientX, event.clientY);
    if (!point) {
      releaseDirectButtons(
        pointFromDirectSurface(event.clientX, event.clientY, true) ?? lastDirectPointRef.current,
      );
      return;
    }
    lastDirectPointRef.current = point;
    pendingDirectMoveRef.current = point;
    directMoveFrameRef.current ??= requestAnimationFrame(sendPendingDirectMove);
  }

  function onDirectMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
    const button = directMouseButton(event.button);
    const point = pointFromDirectSurface(event.clientX, event.clientY);
    if (!directPointerActiveRef.current || !canUseDirectPointer || !button || !point) {
      return;
    }
    event.preventDefault();
    stageRef.current?.focus({ preventScroll: true });
    lastDirectPointRef.current = point;
    if (!heldDirectButtonsRef.current.has(button) && sendDirectButton(button, "down", point)) {
      heldDirectButtonsRef.current.add(button);
    }
  }

  function onDirectMouseUp(event: ReactMouseEvent<HTMLDivElement>) {
    const button = directMouseButton(event.button);
    if (!button || !heldDirectButtonsRef.current.has(button)) {
      return;
    }
    event.preventDefault();
    const point =
      pointFromDirectSurface(event.clientX, event.clientY, true) ?? lastDirectPointRef.current;
    lastDirectPointRef.current = point;
    sendDirectButton(button, "up", point);
    heldDirectButtonsRef.current.delete(button);
  }

  function onDirectWheel(event: WheelEvent) {
    if (event.ctrlKey) {
      return;
    }
    const point = pointFromDirectSurface(event.clientX, event.clientY);
    if (!directPointerActiveRef.current || !canUseDirectPointer || !point || !selected) {
      return;
    }
    event.preventDefault();
    lastDirectPointRef.current = point;
    const scale = event.deltaMode === 0 ? 1 / 12 : event.deltaMode === 1 ? 3 : 20;
    const accumulatedX = directWheelRemainderRef.current.dx + event.deltaX * scale;
    const accumulatedY = directWheelRemainderRef.current.dy + event.deltaY * scale;
    const dx = Math.trunc(accumulatedX);
    const dy = Math.trunc(accumulatedY);
    directWheelRemainderRef.current = { dx: accumulatedX - dx, dy: accumulatedY - dy };
    if (dx !== 0 || dy !== 0) {
      flushDirectMove();
      send({
        type: "screen.pointer.wheel",
        inputContext: "screen-view",
        displayId: selected,
        ...point,
        dx: Math.max(-maxPointerDelta, Math.min(maxPointerDelta, dx)),
        dy: Math.max(-maxPointerDelta, Math.min(maxPointerDelta, dy)),
      });
    }
  }

  function onDirectContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    if (!directPointerActiveRef.current || !canUseDirectPointer) {
      return;
    }
    event.preventDefault();
    if (event.button === 2) {
      return;
    }
    const point = pointFromDirectSurface(event.clientX, event.clientY);
    if (!point) {
      return;
    }
    lastDirectPointRef.current = point;
    if (sendDirectButton("right", "down", point)) {
      sendDirectButton("right", "up", point);
    }
  }

  const resetViewTransform = useEffectEvent(() => applyViewTransform(identityScreenViewTransform));
  const disableDirectPointerEffect = useEffectEvent(disableDirectPointer);
  const sendDirectButtonEffect = useEffectEvent(sendDirectButton);
  const onDirectWheelEffect = useEffectEvent(onDirectWheel);

  useEffect(() => {
    const release = () => disableDirectPointerEffect();
    const hidden = () => {
      if (document.visibilityState === "hidden") {
        release();
      }
    };
    window.addEventListener("blur", release);
    window.addEventListener("pagehide", release);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", release);
      window.removeEventListener("pagehide", release);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") {
      return;
    }
    let width = stage.clientWidth;
    let height = stage.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextWidth = stage.clientWidth;
      const nextHeight = stage.clientHeight;
      if (Math.abs(nextWidth - width) > 1 || Math.abs(nextHeight - height) > 1) {
        width = nextWidth;
        height = nextHeight;
        resetViewTransform();
        scheduleCursorPosition();
      }
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!canUseDirectPointer && directMoveFrameRef.current !== undefined) {
      cancelAnimationFrame(directMoveFrameRef.current);
      directMoveFrameRef.current = undefined;
      pendingDirectMoveRef.current = null;
    }
  }, [canUseDirectPointer]);

  useEffect(() => {
    if (canUseDirectPointer) {
      return;
    }
    const frame = requestAnimationFrame(disableDirectPointerEffect);
    return () => cancelAnimationFrame(frame);
  }, [canUseDirectPointer]);

  useEffect(() => {
    if (!canUseDirectPointer || !directPointerActive) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!directPointerActiveRef.current || event.defaultPrevented) {
        return;
      }
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          "button, a[href], input, select, summary, [contenteditable], dialog, [role=dialog], textarea:not(.screen-view-keyboard-input)",
        )
      ) {
        return;
      }
      const message = screenKeyboardMessage(event);
      if (!message) {
        return;
      }
      if (
        event.target instanceof HTMLTextAreaElement &&
        event.target.classList.contains("screen-view-keyboard-input") &&
        (message.type === "keyboard.text" ||
          ((message.key === "Enter" || message.key === "Backspace") && !message.modifiers?.length))
      ) {
        // Let the live input own text edits; capture shortcuts and navigation below.
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      send({ ...message, inputContext: "screen-view" });
    };
    const onMouseUp = (event: MouseEvent) => {
      const button = directMouseButton(event.button);
      if (!button || !heldDirectButtonsRef.current.has(button)) {
        return;
      }
      const point =
        pointFromDirectSurface(event.clientX, event.clientY, true) ?? lastDirectPointRef.current;
      sendDirectButtonEffect(button, "up", point);
      heldDirectButtonsRef.current.delete(button);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mouseup", onMouseUp);
    const surface = directPointerSurfaceRef.current;
    // React delegates wheel events to a passive listener. Consume scrolling on the remote display.
    surface?.addEventListener("wheel", onDirectWheelEffect, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mouseup", onMouseUp);
      surface?.removeEventListener("wheel", onDirectWheelEffect);
    };
  }, [canUseDirectPointer, directPointerActive, selected, send]);

  function onScreenTouchStart(event: TouchEvent<HTMLDivElement>) {
    if (!viewing) {
      event.preventDefault();
      return;
    }
    if (suppressPointerUntilClearRef.current) {
      event.preventDefault();
      return;
    }
    pointerInput.onTouchStart(event);
    if (event.targetTouches.length !== 2 || !stageRef.current) {
      return;
    }
    const bounds = stageRef.current.getBoundingClientRect();
    const geometry = touchPairGeometry(event.targetTouches, bounds.left, bounds.top);
    if (!geometry) {
      return;
    }
    const local = twoFingerMode === "zoom";
    pinchRef.current = {
      ...geometry,
      transform: viewTransformRef.current,
      mode: local ? "local" : "remote",
      touchIds: Array.from(event.targetTouches).map((touch) => touch.identifier),
    };
    if (local) {
      pointerInput.onTouchCancel(event);
    }
  }

  function onScreenTouchMove(event: TouchEvent<HTMLDivElement>) {
    if (!viewing) {
      event.preventDefault();
      return;
    }
    const pinch = pinchRef.current;
    if (
      pinch &&
      event.targetTouches.length >= 2 &&
      (event.targetTouches.length !== 2 ||
        !Array.from(event.targetTouches).every((touch) =>
          pinch.touchIds.includes(touch.identifier),
        ))
    ) {
      event.preventDefault();
      cancelScreenGesture();
      suppressPointerUntilClearRef.current = true;
      return;
    }
    if (!pinch || event.targetTouches.length < 2 || !stageRef.current) {
      if (!suppressPointerUntilClearRef.current) {
        pointerInput.onTouchMove(event);
      } else {
        event.preventDefault();
      }
      return;
    }
    const bounds = stageRef.current.getBoundingClientRect();
    const geometry = touchPairGeometry(event.targetTouches, bounds.left, bounds.top);
    if (!geometry) {
      return;
    }
    if (pinch.mode === "remote") {
      pointerInput.onTouchMove(event);
      return;
    }
    event.preventDefault();
    applyViewTransform(
      updateScreenViewPinch(
        pinch,
        geometry.distance,
        geometry.midpointX,
        geometry.midpointY,
        stageRef.current.clientWidth,
        stageRef.current.clientHeight,
      ),
    );
  }

  function onScreenTouchEnd(event: TouchEvent<HTMLDivElement>) {
    if (!viewing) {
      event.preventDefault();
      cancelScreenGesture();
      return;
    }
    const pinch = pinchRef.current;
    if (pinch?.mode === "local") {
      event.preventDefault();
      pinchRef.current = null;
      suppressPointerUntilClearRef.current = event.targetTouches.length > 0;
      return;
    }
    pinchRef.current = null;
    if (suppressPointerUntilClearRef.current) {
      event.preventDefault();
      suppressPointerUntilClearRef.current = event.targetTouches.length > 0;
      return;
    }
    pointerInput.onTouchEnd(event);
  }

  function onScreenTouchCancel(event: TouchEvent<HTMLDivElement>) {
    event.preventDefault();
    cancelScreenGesture();
  }

  function cancelScreenGesture() {
    pinchRef.current = null;
    suppressPointerUntilClearRef.current = false;
    pointerInput.cancel();
  }

  function updateSelectedDisplay(displayId: string) {
    selectedDisplayRef.current = displayId;
    setSelected(displayId);
  }

  function start(displayId = selectedDisplayRef.current, renewalOf?: string, turnOnly = false) {
    if (
      !displayId ||
      state !== "paired" ||
      !activePc.hostIdentityPublicKey ||
      capability.requiresRepair ||
      !capability.canView ||
      pendingOfferRef.current ||
      blockingStopRef.current ||
      (peerRef.current && !renewalOf) ||
      renewalRef.current
    ) {
      return;
    }
    if (typeof RTCPeerConnection === "undefined") {
      setStatus("This browser does not provide WebRTC screen playback.");
      return;
    }
    const operationId = createLocalId();
    traceScreenView(renewalOf ? "renewal_requested" : "start_requested");
    const transcript = `VolturaAir screen-view:start:v2:${clientId}:${operationId}:${displayId}${renewalOf ? `:renew:${renewalOf}` : ""}${turnOnly ? ":turn-only" : ""}`;
    const signature = signClientPayload(clientId, activePc.id, transcript);
    if (!signature) {
      setStatus("The reconnect key is unavailable. Pair this device again.");
      return;
    }
    explicitlyStoppedRef.current = false;
    if (!renewalOf && !relayRecoveryRef.current) {
      fallbackFromOperationRef.current = null;
    }
    pendingOfferRef.current = {
      ...createPendingOffer(operationId, displayId, renewalOf),
      turnOnly,
    };
    diagnostics.begin(
      relayRecoveryRef.current || fallbackFromOperationRef.current
        ? "retry"
        : renewalOf
          ? "renewal"
          : "start",
    );
    if (renewalOf) {
      renewalRef.current = { operationId, peer: null };
    } else {
      setStreaming(true);
      setStatus("Preparing encrypted WebRTC mirror...");
    }
    const sent = send({
      type: "screen.view.start",
      operationId,
      displayId,
      clientSignature: signature,
      ...(renewalOf ? { renewalOf } : {}),
      ...(turnOnly ? { turnOnly: true as const } : {}),
    });
    if (sent === false) {
      if (renewalOf) {
        failRenewal("The screen renewal request could not be sent. Reconnect and try again.");
      } else {
        closeStream();
        setStatus("The screen request could not be sent. Reconnect and try again.");
      }
      return;
    }
    window.clearTimeout(startResponseTimeoutRef.current);
    startResponseTimeoutRef.current = window.setTimeout(
      () => {
        if (pendingOfferRef.current?.operationId !== operationId) {
          return;
        }
        pendingOfferRef.current = null;
        diagnostics.failed("setup");
        if (renewalOf) {
          failRenewal(
            "The PC did not respond while reconnecting Screen View. Ending the previous session...",
          );
          return;
        }
        cancelHostCapture(
          "The PC did not respond to the screen-view request. Canceling the pending capture...",
        );
      },
      activePc.transportMode === "relay"
        ? relayStartResponseTimeoutMs
        : directStartResponseTimeoutMs,
    );
  }

  function cancelHostCapture(message: string) {
    const operationId = createLocalId();
    pendingStopRef.current = operationId;
    blockingStopRef.current = operationId;
    setBlockingStop(true);
    const sent = send({ type: "screen.view.stop", operationId });
    closeStream();
    setStatus(sent === false ? unconfirmedStopMessage : message);
  }

  function selectSource(displayId: string) {
    if (!canSelectDisplay || pendingSourceRef.current || (pendingOfferRef.current && !viewing)) {
      return;
    }
    disableDirectPointer();
    if (!streaming) {
      updateSelectedDisplay(displayId);
      return;
    }
    const operationId = createLocalId();
    pendingSourceRef.current = {
      operationId,
      displayId,
      previousDisplayId: selectedDisplayRef.current,
    };
    setSourcePending(true);
    window.clearTimeout(sourceResponseTimerRef.current);
    sourceResponseTimerRef.current = window.setTimeout(() => {
      if (pendingSourceRef.current?.operationId !== operationId) {
        return;
      }
      stop();
      setStatus("The PC did not confirm the display switch. Start screen viewing again.");
    }, 10_000);
    setStatus("Switching display...");
    if (send({ type: "screen.view.source.set", operationId, displayId }) === false) {
      window.clearTimeout(sourceResponseTimerRef.current);
      sourceResponseTimerRef.current = undefined;
      pendingSourceRef.current = null;
      setSourcePending(false);
      setStatus("The display change could not be sent. Check the connection and try again.");
    } else {
      screenshotTransfer.cancelActiveScreenCapture();
    }
  }

  function stop() {
    explicitlyStoppedRef.current = true;
    relayRecoveryRef.current = null;
    const operationId = createLocalId();
    pendingStopRef.current = operationId;
    send({ type: "screen.view.stop", operationId });
    closeStream();
    setStatus("Screen viewing stopped.");
  }

  async function playVideo(allowMutedFallback = false) {
    const request = ++playbackRequestRef.current;
    const video = videoRef.current;
    const source = video?.srcObject;
    const peer = peerRef.current;
    if (!video || !source) {
      setPlayerState("normal");
      setStatus("Screen viewing is disconnected. Tap Start to try again.");
      return;
    }
    const isCurrent = () =>
      request === playbackRequestRef.current &&
      videoRef.current === video &&
      video.srcObject === source &&
      peerRef.current === peer &&
      canReportScreenPlayback(peer);
    const startedUnmuted = !video.muted;
    try {
      try {
        await video.play();
      } catch (error) {
        if (
          !allowMutedFallback ||
          !startedUnmuted ||
          !isCurrent() ||
          !(error instanceof DOMException) ||
          error.name !== "NotAllowedError"
        ) {
          throw error;
        }
        if (!video.muted) {
          muteLocalSound();
          setAudioNotice("Tap Sound again to allow PC audio playback.");
        }
        await video.play();
      }
      if (!isCurrent()) {
        return;
      }
      if (video.paused || video.ended) {
        hasVisualFrameRef.current = false;
        setPlayerState("blocked");
        setStatus("Video could not start. Tap Show video to try again.");
        return;
      }
      traceScreenView("playback_started");
      setPlayerState("normal");
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        markVideoReady(video);
      }
    } catch (error) {
      if (!isCurrent()) {
        return;
      }
      traceScreenView("playback_failed", error instanceof Error ? error.name : "unknown");
      hasVisualFrameRef.current = false;
      setPlayerState("blocked");
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        setStatus("Video is ready. Tap Show video to allow playback.");
      } else {
        setStatus("Video could not start. Tap Show video to try again.");
      }
    }
  }

  function muteLocalSound() {
    soundRequestRef.current += 1;
    soundOnRef.current = false;
    if (videoRef.current) {
      videoRef.current.muted = true;
    }
    setSoundOn(false);
  }

  function applyAudioAvailability(record: ScreenAudioAvailabilityRecord) {
    setAudioAvailable(record.available);
    setAudioNotice(record.message);
    if (!record.available) {
      muteLocalSound();
      recording.reportAudioUnavailable();
    }
  }

  async function toggleSound() {
    if (recording.lockSound) {
      setAudioNotice("Sound is fixed until this recording stops.");
      return;
    }
    const video = videoRef.current;
    const request = ++soundRequestRef.current;
    if (!video || !audioAvailable || !audioTrackReady) {
      setAudioNotice("PC sound is unavailable. Video is still available.");
      return;
    }
    if (soundOnRef.current) {
      muteLocalSound();
      return;
    }
    const source = video.srcObject;
    // Keep the automatic retry's deadline until Sound actually starts the
    // player. A denied or hanging audio request must leave Show video usable.
    if (playerState !== "resuming") {
      playbackRequestRef.current += 1;
    }
    const playback = playbackRequestRef.current;
    soundOnRef.current = true;
    setSoundOn(true);
    try {
      video.muted = false;
      await video.play();
      if (
        request !== soundRequestRef.current ||
        videoRef.current !== video ||
        video.srcObject !== source
      ) {
        return;
      }
      if (playback === playbackRequestRef.current && !video.paused && !video.ended) {
        playbackRequestRef.current += 1;
        markVideoReady(video);
      }
      setAudioNotice("");
    } catch {
      if (
        request !== soundRequestRef.current ||
        videoRef.current !== video ||
        video.srcObject !== source
      ) {
        return;
      }
      muteLocalSound();
      setAudioNotice("Tap Sound again to allow PC audio playback.");
    }
  }

  async function acceptStart(message: ScreenViewStartResultMessage) {
    const pending = pendingOfferRef.current;
    if (pending?.operationId !== message.operationId) {
      return;
    }
    pendingOfferRef.current = null;
    window.clearTimeout(startResponseTimeoutRef.current);
    startResponseTimeoutRef.current = undefined;
    const renewing = pending.renewalOf !== undefined;
    const recovering =
      pending.renewalOf !== undefined &&
      relayRecoveryRef.current?.operationId === pending.renewalOf;
    const failStart = (text: string) => {
      diagnostics.failed("setup");
      if (renewing) {
        failRenewal(text);
      } else {
        cancelHostCapture(text);
      }
    };
    if (message.displayId !== pending.displayId) {
      if (message.succeeded) {
        failStart(
          "The PC returned a screen offer for the wrong display. Canceling the PC capture...",
        );
      } else {
        if (renewing) {
          failRenewal(message.message);
          return;
        }
        setStatus("The PC returned a mismatched screen-view response.");
        setStreaming(false);
      }
      return;
    }
    if (
      !message.succeeded ||
      !message.offerSdp ||
      !message.hostSignature ||
      !activePc.hostIdentityPublicKey
    ) {
      if (!message.succeeded) {
        diagnostics.failed(
          message.code === "permission-denied"
            ? "authorization"
            : message.code === "turn-unavailable"
              ? "provider"
              : "setup",
        );
      }
      if (!message.succeeded && recovering && message.code === "renewal-unavailable") {
        const recovery = relayRecoveryRef.current;
        abandonRenewal();
        activeOperationRef.current = null;
        setActiveOperation(null);
        if (recovery) {
          fallbackFromOperationRef.current = recovery.operationId;
          setStatus("The previous screen session ended. Starting a new mirror...");
          renewalRestartRef.current = window.setTimeout(() => start(recovery.displayId), 0);
        }
        return;
      }
      if (message.succeeded) {
        failStart(message.message);
      } else {
        if (renewing) {
          failRenewal(message.message);
          return;
        }
        relayRecoveryRef.current = null;
        setStatus(message.message);
        setStreaming(false);
      }
      return;
    }
    if (!hasExpectedScreenMedia(message.offerSdp, "sendonly")) {
      failStart(
        "The PC did not offer the expected H.264 video and Opus audio connection. Canceling the PC capture...",
      );
      return;
    }
    const offerSdp = message.offerSdp;
    const offerHash = hashScreenSdp(offerSdp);
    const hostTranscript = `VolturaAir screen-view:offer:v2:${clientId}:${message.operationId}:${pending.displayId}:${offerHash}${pending.renewalOf ? `:renew:${pending.renewalOf}` : ""}`;
    if (
      !verifyHostScreenSignature(
        activePc.hostIdentityPublicKey,
        message.hostSignature,
        hostTranscript,
      )
    ) {
      failStart(
        "The PC identity signature was invalid. Canceling the PC capture; no pixels were rendered.",
      );
      return;
    }
    if (!renewing) {
      soundRequestRef.current += 1;
      soundOnRef.current = false;
      relayRecoveryRef.current = null;
      activeOperationRef.current = message.operationId;
      setActiveOperation(message.operationId);
      setSoundOn(false);
      setAudioAvailable(false);
      setAudioTrackReady(false);
      setAudioNotice("");
      if (videoRef.current) {
        videoRef.current.muted = true;
      }
    }

    const relayMode = activePc.transportMode === "relay";
    const policy = offerPolicy(offerSdp);
    const supportsRelayTrickle =
      relayMode && capability.relayTrickle === true && hasScreenViewRelayIceBundle(offerSdp);
    if (
      !policy ||
      (pending.turnOnly && policy !== "relay") ||
      (relayMode && policy !== "direct" && !message.iceServers?.length)
    ) {
      failStart(
        "TURN credentials were unavailable. Canceling the PC capture; commands remain connected.",
      );
      return;
    }
    let stream: MediaStream;
    let peer: RTCPeerConnection;
    try {
      stream = new MediaStream();
      peer = new RTCPeerConnection({
        ...iceConfiguration(relayMode, policy, message.iceServers),
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });
      traceScreenView("peer_created", relayMode ? "relay" : "direct");
    } catch {
      failStart(
        "This browser could not create the encrypted screen connection. Canceling the PC capture...",
      );
      return;
    }
    const negotiationGeneration = renewing
      ? negotiationGenerationRef.current
      : ++negotiationGenerationRef.current;
    const isCurrentNegotiation = () =>
      (peerRef.current === peer || renewalRef.current?.peer === peer) &&
      negotiationGenerationRef.current === negotiationGeneration;
    let relayCandidateCount = 0;
    let lastIceErrorCode: number | null = null;
    const setup = new AbortController();
    const watchDelivery = (video: HTMLVideoElement) => {
      hasVisualFrameRef.current = false;
      // Returning from suspension can leave a perfectly healthy peer attached
      // to a paused player. Retry once per confirmed playback, never on a
      // timer based on frame rate (an unchanged desktop may be completely idle).
      const resume = () => {
        if (
          !hasVisualFrameRef.current ||
          !video.paused ||
          video.ended ||
          document.visibilityState !== "visible" ||
          video.srcObject !== stream ||
          peerRef.current !== peer ||
          peer.connectionState !== "connected" ||
          !isCurrentNegotiation() ||
          !hasLiveTrack(stream, "video")
        ) {
          return;
        }
        hasVisualFrameRef.current = false;
        setPlayerState("resuming");
        setStatus("Resuming screen video...");
        const playback = playVideo(true);
        const request = playbackRequestRef.current;
        const pending = () =>
          request === playbackRequestRef.current &&
          !hasVisualFrameRef.current &&
          video.srcObject === stream &&
          isCurrentNegotiation();
        const interrupt = () => {
          if (peer.connectionState === "disconnected" && pending()) {
            clear();
            playbackRequestRef.current++;
            // The recovered peer may retry its previously visible player.
            hasVisualFrameRef.current = true;
            setPlayerState("normal");
          }
        };
        const timeout = window.setTimeout(() => {
          clear();
          if (!pending() || !canReportScreenPlayback(peer)) {
            return;
          }
          playbackRequestRef.current++;
          setPlayerState("blocked");
          setStatus("Video could not resume. Tap Show video to try again.");
        }, 5_000);
        const clear = () => {
          window.clearTimeout(timeout);
          setup.signal.removeEventListener("abort", clear);
          peer.removeEventListener("connectionstatechange", interrupt);
        };
        setup.signal.addEventListener("abort", clear, { once: true });
        peer.addEventListener("connectionstatechange", interrupt);
        void playback.finally(clear);
      };
      const options = { signal: setup.signal };
      video.addEventListener("pause", resume, options);
      document.addEventListener("visibilitychange", resume, options);
      window.addEventListener("pageshow", resume, options);
      peer.addEventListener("connectionstatechange", resume, options);
      decodedRef.current = observeScreenPictures(
        video,
        stream,
        setup.signal,
        (kind) => {
          if (peerRef.current !== peer || !isCurrentNegotiation()) {
            return;
          }
          const elapsed = performance.now() - pending.requestedAt;
          diagnostics.picture(elapsed);
          traceScreenView("first_frame_rendered", kind + " " + Math.round(elapsed) + " ms");
          markVideoReady(video);
        },
        () => {
          if (peerRef.current === peer && isCurrentNegotiation()) {
            diagnostics.progressing(performance.now() - pending.requestedAt);
          }
        },
      );
    };
    let events: RTCDataChannel | null = null;
    let pendingMedia: PendingScreenMedia = { cursor: null, audio: null };
    if (renewing) {
      renewalRef.current = { operationId: message.operationId, peer, setup };
      startResponseTimeoutRef.current = window.setTimeout(() => {
        if (renewalRef.current?.peer === peer) {
          failRenewal(
            "The screen connection could not be restored. Ending the previous session...",
          );
        }
      }, peerSetupTimeoutMs);
    } else {
      peerRef.current = peer;
      peerSetupRef.current = setup;
      startQualityMonitor(peer, policy);
      startResponseTimeoutRef.current = window.setTimeout(() => {
        if (isCurrentNegotiation()) {
          failStart("The encrypted screen connection timed out. Canceling the PC capture...");
        }
      }, peerSetupTimeoutMs);
    }
    let waitForPicture = renewing && (pending.turnOnly === true || policy !== "relay");
    const promoteRenewal = () => {
      if (
        waitForPicture ||
        renewalRef.current?.peer !== peer ||
        peer.connectionState !== "connected" ||
        !stream.getVideoTracks().some((track) => track.readyState !== "ended" && !track.muted)
      ) {
        return;
      }
      const retired = peerRef.current;
      const retiredSetup = peerSetupRef.current;
      const retiredEvents = eventsRef.current;
      peerRef.current = peer;
      peerSetupRef.current = setup;
      eventsRef.current = events;
      remoteStreamRef.current = stream;
      renewalRef.current = null;
      relayRecoveryRef.current = null;
      clearDisconnectedRecovery();
      window.clearTimeout(startResponseTimeoutRef.current);
      startResponseTimeoutRef.current = undefined;
      if (pendingMedia.audio) {
        applyAudioAvailability(pendingMedia.audio);
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        watchDelivery(videoRef.current);
      }
      retiredEvents?.close();
      retiredSetup?.abort();
      retired?.close();
      startQualityMonitor(peer, policy);
      scheduleCredentialRenewal(message, pending.requestedAt);
      setAudioTrackReady(hasLiveTrack(stream, "audio"));
      if (pendingMedia.cursor) {
        updateCursor(pendingMedia.cursor);
      }
      pendingMedia = { cursor: null, audio: null };
      void playVideo(true);
      if (recordAfterRenewalRef.current) {
        updateRecordingRenewalWait(false);
        void recording.start(stream, videoRef.current?.muted === false);
      }
    };
    peer.addEventListener("icecandidate", (event) => {
      if (!isCurrentNegotiation()) {
        return;
      }
      if (isRelayCandidate(event.candidate)) {
        relayCandidateCount += 1;
      }
      if (event.candidate === null) {
        traceScreenView("ice_end_of_candidates");
      }
    });
    peer.addEventListener("icecandidateerror", (event) => {
      if (!isCurrentNegotiation()) {
        return;
      }
      lastIceErrorCode = event.errorCode;
    });
    peer.addEventListener("track", (event) => {
      if (!isCurrentNegotiation()) {
        return;
      }
      const track = event.track;
      if (
        (track.kind !== "video" && track.kind !== "audio") ||
        track.readyState === "ended" ||
        !videoRef.current
      ) {
        return;
      }
      traceScreenView("remote_track_received", track.kind);
      if (
        stream
          .getTracks()
          .some((existing) => existing.kind === track.kind && existing.readyState !== "ended")
      ) {
        if (track.kind === "video" && peerRef.current === peer) {
          void playVideo();
        }
        return;
      }
      if (!relayMode && track.kind === "video") {
        preferLowDelayVideo(event.receiver);
      }
      stream.addTrack(track);
      if (track.kind === "video") {
        track.addEventListener(
          "ended",
          () => {
            if (!isCurrentNegotiation() || hasLiveTrack(stream, "video")) {
              return;
            }
            if (renewalRef.current?.peer === peer) {
              failRenewal(
                "The screen connection could not be restored. Ending the previous session...",
              );
            } else if (peerRef.current === peer && !renewalRef.current) {
              recoverLostVideoRef.current?.();
            }
          },
          { once: true, signal: setup.signal },
        );
      } else {
        track.addEventListener(
          "ended",
          () => {
            if (!isCurrentNegotiation() || !stream.getTracks().includes(track)) {
              return;
            }
            stream.removeTrack(track);
            if (peerRef.current !== peer) {
              return;
            }
            setAudioTrackReady(false);
            muteLocalSound();
            recording.reportAudioUnavailable();
            setAudioNotice("The PC audio track ended. Video is still available.");
          },
          { once: true, signal: setup.signal },
        );
      }
      if (renewalRef.current?.peer === peer) {
        if (track.kind === "video") {
          track.addEventListener("unmute", promoteRenewal, { once: true, signal: setup.signal });
        }
        promoteRenewal();
        return;
      }
      remoteStreamRef.current = stream;
      if (!hasLiveTrack(stream, "video")) {
        return;
      }
      setAudioTrackReady(hasLiveTrack(stream, "audio"));
      // Reassigning even the same stream reloads the player and aborts pending play().
      if (videoRef.current.srcObject !== stream) {
        videoRef.current.srcObject = stream;
        watchDelivery(videoRef.current);
      }
      if (track.kind === "video") {
        void playVideo();
      } else if (renewing && soundOnRef.current) {
        void playVideo(true);
      }
    });
    peer.addEventListener("datachannel", (event) => {
      if (!isCurrentNegotiation()) {
        event.channel.close();
        return;
      }
      if (event.channel.label !== "screen-events") {
        event.channel.close();
        return;
      }
      const channel = event.channel;
      if (events) {
        channel.close();
        return;
      }
      events = channel;
      if (peerRef.current === peer) {
        eventsRef.current = channel;
      }
      channel.binaryType = "arraybuffer";
      if (waitForPicture) {
        prepareReplacementPicture(peer, stream, channel, setup.signal, () => {
          waitForPicture = false;
          promoteRenewal();
        });
      }
      channel.addEventListener("message", (messageEvent) => {
        if (!isCurrentNegotiation()) {
          return;
        }
        if (eventsRef.current === channel) {
          handleScreenEvent(messageEvent);
        } else if (renewalRef.current?.peer === peer) {
          pendingMedia = rememberPendingScreenMedia(messageEvent.data, pendingMedia);
        }
      });
    });
    peer.addEventListener("connectionstatechange", () => {
      if (!isCurrentNegotiation()) {
        return;
      }
      traceScreenView("connection_state", peer.connectionState);
      if (peerRef.current === peer) {
        if (peer.connectionState === "disconnected") {
          if (pathRef.current) {
            pathRef.current.path = "unknown";
            setMediaPath("unknown");
          }
          diagnostics.stop(performance.now());
          qualitySampleRef.current = null;
          setQualityText("");
          trackDisconnectedPeer(peer);
        } else if (peer.connectionState === "connected") {
          clearDisconnectedRecovery();
          if (renewalRef.current && hasVisualFrameRef.current) {
            setViewing(true);
            setStatus((current) =>
              current === disconnectedVideoStatus ? "Live - Encrypted WebRTC" : current,
            );
          }
        }
      }
      if (renewalRef.current?.peer === peer) {
        promoteRenewal();
        if (peer.connectionState === "failed" || peer.connectionState === "closed") {
          failRenewal(
            "The screen connection could not be restored. Ending the previous session...",
          );
        }
        return;
      }
      if (renewalRef.current) {
        return;
      }
      if (peer.connectionState === "connected") {
        window.clearTimeout(startResponseTimeoutRef.current);
        startResponseTimeoutRef.current = undefined;
        if (hasVisualFrameRef.current) {
          setViewing(true);
          setStatus("Live - Encrypted WebRTC");
        }
      }
      if (peer.connectionState === "failed" || peer.connectionState === "closed") {
        traceScreenView("connection_lost", peer.connectionState);
        if (peerRef.current === peer) {
          recoverLostVideoRef.current?.();
        }
      }
    });

    try {
      await runWebRtcSetupStep(setup.signal, () =>
        peer.setRemoteDescription({ type: "offer", sdp: offerSdp }),
      );
      if (!isCurrentNegotiation()) {
        return;
      }
      const answer = await runWebRtcSetupStep(setup.signal, () => peer.createAnswer());
      if (!isCurrentNegotiation()) {
        return;
      }
      await runWebRtcSetupStep(setup.signal, () => peer.setLocalDescription(answer));
      if (!isCurrentNegotiation()) {
        return;
      }
      traceScreenView("ice_gathering_wait");
      let firstRelayAnswerSdp: string | undefined;
      await waitForIceGathering(
        peer,
        relayMode,
        setup.signal,
        supportsRelayTrickle
          ? () => {
              const local = peer.localDescription?.sdp;
              if (!local) {
                return false;
              }
              const sdp = mediaAnswer(local, policy);
              if (
                (policy === "relay" && !hasOnlyRelayCandidates(sdp)) ||
                !canTrickleScreenViewRelayAnswer(sdp, policy)
              ) {
                return false;
              }
              firstRelayAnswerSdp = sdp;
              return true;
            }
          : undefined,
      );
      if (!isCurrentNegotiation()) {
        return;
      }
      traceScreenView(
        "ice_gathering_ready",
        `${peer.iceGatheringState}, relay candidates: ${relayCandidateCount}`,
      );
      const earlyAnswerSdp =
        peer.iceGatheringState !== "complete" ? firstRelayAnswerSdp : undefined;
      const answerSdp = earlyAnswerSdp ?? mediaAnswer(peer.localDescription?.sdp ?? "", policy);
      if (
        !answerSdp ||
        answerSdp.length > 32 * 1024 ||
        !hasExpectedScreenMedia(answerSdp, "recvonly")
      ) {
        throw new Error("Invalid WebRTC answer.");
      }
      if (relayMode && policy === "relay" && !hasOnlyRelayCandidates(answerSdp)) {
        throw new Error("The WebRTC answer did not contain relay-only candidates.");
      }
      const relayTrickle = earlyAnswerSdp !== undefined;
      const answerHash = hashScreenSdp(answerSdp);
      const answerTranscript = `VolturaAir screen-view:answer:v2:${clientId}:${message.operationId}:${pending.displayId}:${offerHash}:${answerHash}${relayTrickle ? ":trickle" : ""}`;
      const clientSignature = signClientPayload(clientId, activePc.id, answerTranscript);
      if (!clientSignature) {
        throw new Error("The reconnect key is unavailable.");
      }
      pendingAnswerRef.current = message.operationId;
      expectHostRelay(
        policy,
        offerSdp,
        offerHash,
        clientId,
        activePc.hostIdentityPublicKey,
        peer,
        setup.signal,
      );
      const sent = send({
        type: "screen.view.answer",
        operationId: message.operationId,
        answerSdp,
        clientSignature,
        ...(relayTrickle ? { relayTrickle: true } : {}),
      });
      if (sent === false) {
        failStart("The screen answer could not be sent. Canceling the PC capture...");
        return;
      }
      if (relayTrickle) {
        sendScreenViewRelayCandidates(
          peer,
          answerSdp,
          setup.signal,
          (sdpMid, candidate) => {
            if (!isCurrentNegotiation()) {
              return false;
            }
            const candidateHash = hashScreenSdp(`${sdpMid}\n${candidate}`);
            const transcript = `VolturaAir screen-view:ice-candidate:v1:${clientId}:${message.operationId}:${offerHash}:${answerHash}:${candidateHash}`;
            const clientSignature = signClientPayload(clientId, activePc.id, transcript);
            return (
              clientSignature !== null &&
              send({
                type: "screen.view.ice.candidate",
                operationId: message.operationId,
                candidate,
                sdpMid,
                clientSignature,
              }) !== false
            );
          },
          policy,
        );
      }
      if (!renewing) {
        scheduleCredentialRenewal(message, pending.requestedAt);
        setStatus("Starting screen video...");
      }
    } catch (error) {
      if (!isCurrentNegotiation()) {
        return;
      }
      if (error instanceof IceGatheringTimeoutError) {
        failStart(
          `Relay candidate gathering timed out (relay candidates: ${relayCandidateCount}, ICE error: ${lastIceErrorCode ?? "none"}). Canceling the PC capture...`,
        );
      } else {
        failStart(
          "This browser could not negotiate the PC's H.264 and Opus WebRTC stream. Canceling the PC capture...",
        );
      }
    }
  }

  function handleScreenEvent(event: MessageEvent) {
    if (!(event.data instanceof ArrayBuffer)) {
      closeStream();
      setStatus("The screen event channel sent invalid data.");
      return;
    }
    try {
      const record = parseScreenPlaintextRecord(new Uint8Array(event.data));
      if (record.type === "cursor") {
        updateCursor(record);
      } else if (record.type === "status") {
        closeStream();
        setStatus(record.message);
      } else if (record.type === "audio-availability") {
        applyAudioAvailability(record);
      } else {
        throw new Error("Unexpected screen event.");
      }
    } catch {
      closeStream();
      setStatus("The screen event channel sent invalid data.");
    }
  }

  function markVideoReady(video: HTMLVideoElement) {
    const stream = remoteStreamRef.current;
    if (
      video.paused ||
      video.ended ||
      !canReportScreenPlayback(peerRef.current) ||
      !stream ||
      video.srcObject !== stream ||
      !hasLiveTrack(stream, "video")
    ) {
      return;
    }
    hasVisualFrameRef.current = true;
    setViewing(true);
    setPlayerState("normal");
    setStatus("Live - Encrypted WebRTC");
    scheduleCursorPosition();
  }

  function updateCursor(cursor: ScreenCursorRecord) {
    cursorStateRef.current = cursor;
    if (cursor.pngBytes) {
      const { pngBytes, ...position } = cursor;
      cursorStateRef.current = position;
      if (cursorUrlRef.current) {
        URL.revokeObjectURL(cursorUrlRef.current);
      }
      cursorUrlRef.current = URL.createObjectURL(new Blob([pngBytes], { type: "image/png" }));
      if (cursorRef.current) {
        cursorRef.current.src = cursorUrlRef.current;
      }
    }
    scheduleCursorPosition();
  }

  function beginRelayRecovery(message: string) {
    const operationId = activeOperationRef.current;
    if (
      !operationId ||
      activePc.transportMode !== "relay" ||
      !capability.relayRenewal ||
      !capability.canView
    ) {
      return false;
    }
    relayRecoveryRef.current ??= {
      operationId,
      displayId: selectedDisplayRef.current,
      attemptedEpoch: null,
    };
    closeStream(true);
    setStatus(message);
    return true;
  }

  function resumeRelayRecovery() {
    const recovery = relayRecoveryRef.current;
    if (!recovery || state !== "paired" || recovery.attemptedEpoch === connectionEpoch) {
      return;
    }
    recovery.attemptedEpoch = connectionEpoch;
    setStatus("Reconnecting Screen View...");
    start(recovery.displayId, recovery.operationId);
  }

  function clearDisconnectedRecovery() {
    window.clearTimeout(disconnectedRecoveryRef.current?.timer);
    disconnectedRecoveryRef.current = null;
  }

  function trackDisconnectedPeer(peer: RTCPeerConnection) {
    const recovery = (disconnectedRecoveryRef.current ??= {
      deadline: performance.now() + disconnectedRecoveryMs,
      timer: undefined,
    });
    // Let the in-flight handover finish while retaining the original connection's deadline.
    if (renewalRef.current || recovery.timer !== undefined) {
      return;
    }
    const recoverIfStillDisconnected = () => {
      if (disconnectedRecoveryRef.current !== recovery) {
        return;
      }
      recovery.timer = undefined;
      if (
        peerRef.current === peer &&
        peer.connectionState === "disconnected" &&
        !renewalRef.current
      ) {
        recoverLostVideoRef.current?.();
      }
    };
    const remaining = recovery.deadline - performance.now();
    if (remaining <= 0) {
      recoverIfStillDisconnected();
      return;
    }
    traceScreenView("reconnect_started");
    setViewing(false);
    setStatus(disconnectedVideoStatus);
    recovery.timer = window.setTimeout(recoverIfStillDisconnected, remaining);
  }

  function closeStream(preserveRelaySession = false) {
    screenshotTransfer.cancelActiveScreenCapture();
    soundRequestRef.current += 1;
    playbackRequestRef.current += 1;
    if (!preserveRelaySession) {
      soundOnRef.current = false;
    }
    traceScreenView("stream_closed");
    diagnostics.stop(performance.now());
    decodedRef.current = null;
    pathRef.current = null;
    setMediaPath(null);
    abandonRenewal();
    setCredentialDeadline(null);
    recording.stop(
      preserveRelaySession
        ? "Screen viewing was interrupted. Recording is ready."
        : "Screen viewing ended. Recording is ready.",
    );
    if (!preserveRelaySession) {
      relayRecoveryRef.current = null;
      fallbackFromOperationRef.current = null;
      activeOperationRef.current = null;
      setActiveOperation(null);
    }
    negotiationGenerationRef.current += 1;
    disableDirectPointer();
    cancelScreenGesture();
    if (!preserveRelaySession) {
      applyViewTransform(identityScreenViewTransform);
      setTwoFingerMode("scroll");
    }
    window.clearTimeout(credentialRenewalRef.current);
    credentialRenewalRef.current = undefined;
    window.clearTimeout(renewalRestartRef.current);
    renewalRestartRef.current = undefined;
    clearDisconnectedRecovery();
    window.clearTimeout(startResponseTimeoutRef.current);
    startResponseTimeoutRef.current = undefined;
    stopQualityMonitorRef.current?.();
    stopQualityMonitorRef.current = null;
    qualitySampleRef.current = null;
    setQualityText("");
    if (!preserveRelaySession) {
      void exitImmersive();
    }
    pendingOfferRef.current = null;
    pendingSourceRef.current = null;
    setSourcePending(false);
    window.clearTimeout(sourceResponseTimerRef.current);
    sourceResponseTimerRef.current = undefined;
    pendingAnswerRef.current = null;
    eventsRef.current?.close();
    eventsRef.current = null;
    const peer = peerRef.current;
    const setup = peerSetupRef.current;
    peerRef.current = null;
    peerSetupRef.current = null;
    setup?.abort();
    peer?.close();
    remoteStreamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStreaming(preserveRelaySession);
    setViewing(false);
    setPlayerState("normal");
    if (!preserveRelaySession) {
      setSoundOn(false);
    }
    setAudioAvailable(false);
    setAudioTrackReady(false);
    setAudioNotice("");
    hasVisualFrameRef.current = false;
    if (cursorFrameRef.current !== undefined) {
      cancelAnimationFrame(cursorFrameRef.current);
      cursorFrameRef.current = undefined;
    }
    cursorStateRef.current = null;
    if (cursorUrlRef.current) {
      URL.revokeObjectURL(cursorUrlRef.current);
      cursorUrlRef.current = null;
    }
    if (cursorRef.current) {
      cursorRef.current.hidden = true;
      cursorRef.current.removeAttribute("src");
    }
  }

  function startQualityMonitor(peer: RTCPeerConnection, policy: CloudPolicy) {
    pathRef.current = policy === "relay" ? null : { policy, path: "unknown", at: -Infinity };
    setMediaPath(policy === "relay" ? null : "unknown");
    let poorSamples = 0;
    stopQualityMonitorRef.current?.();
    stopQualityMonitorRef.current = null;
    qualitySampleRef.current = null;
    setQualityText("");
    if (typeof peer.getStats !== "function") {
      return;
    }
    stopQualityMonitorRef.current = startScreenViewQualityMonitor(
      peer,
      (report) => {
        if (peerRef.current !== peer) {
          return;
        }
        const path = selectedMediaPath(report);
        const now = performance.now();
        diagnostics.sample(path, now);
        if (policy !== "relay") {
          pathRef.current = { policy, path, at: now };
          setMediaPath(path);
        }
        const result = screenViewQualityFromStats(
          report,
          videoRef.current,
          qualitySampleRef.current,
          now,
          remoteStreamRef.current?.getVideoTracks()[0]?.id,
        );
        if (!result || peerRef.current !== peer) {
          return;
        }
        const video = videoRef.current;
        if (video && result.sample.framesDecoded) {
          decodedRef.current?.(
            result.sample.framesDecoded,
            video.videoWidth || (result.feedback?.width ?? 0),
            video.videoHeight || (result.feedback?.height ?? 0),
          );
        }
        poorSamples =
          path === "direct" &&
          policy === "parallel" &&
          networkPressure(qualitySampleRef.current, result.sample)
            ? poorSamples + 1
            : 0;
        if (poorSamples >= 3 && now >= fallbackAfterRef.current) {
          poorSamples = 0;
          downgradeRef.current?.();
        }
        qualitySampleRef.current = result.sample;
        setQualityText(result.text);
        const operationId = activeOperationRef.current;
        if (operationId && capability.receiverQualityFeedback && result.feedback) {
          send({ type: "screen.view.quality", operationId, ...result.feedback });
        }
      },
      () => capability.receiverQualityFeedback === true && !qualitySampleRef.current?.framesDecoded,
      () => {
        if (peerRef.current !== peer) {
          return;
        }
        poorSamples = 0;
        qualitySampleRef.current = null;
        setQualityText("");
        if (pathRef.current) {
          pathRef.current.path = "unknown";
          setMediaPath("unknown");
        }
      },
    );
  }

  function updateRecordingRenewalWait(waiting: boolean) {
    recordAfterRenewalRef.current = waiting;
    setRecordAfterRenewal(waiting);
  }

  function abandonRenewal() {
    const renewal = renewalRef.current;
    renewalRef.current = null;
    updateRecordingRenewalWait(false);
    if (!renewal) {
      return;
    }
    renewal.setup?.abort();
    renewal.peer?.close();
    if (pendingOfferRef.current?.operationId === renewal.operationId) {
      pendingOfferRef.current = null;
    }
    if (pendingAnswerRef.current === renewal.operationId) {
      pendingAnswerRef.current = null;
    }
    window.clearTimeout(startResponseTimeoutRef.current);
    startResponseTimeoutRef.current = undefined;
  }

  function failRenewal(message: string) {
    const recovery = relayRecoveryRef.current;
    if (recovery && activeOperationRef.current === recovery.operationId) {
      cancelHostCapture(message);
      return;
    }
    const recordingWasWaiting = recordAfterRenewalRef.current;
    abandonRenewal();
    const currentPeer = peerRef.current;
    const stream = remoteStreamRef.current;
    if (
      currentPeer &&
      (currentPeer.connectionState === "closed" ||
        currentPeer.connectionState === "failed" ||
        (stream && !hasLiveTrack(stream, "video")))
    ) {
      recoverLostVideoRef.current?.();
      return;
    }
    if (currentPeer?.connectionState === "disconnected") {
      trackDisconnectedPeer(currentPeer);
      return;
    }
    if (recordingWasWaiting) {
      setStatus("The connection could not renew for recording. Try recording again.");
    }
  }

  const restartExpiredConnection = useEffectEvent((turnOnly = false) => {
    send({ type: "screen.view.stop", operationId: createLocalId() });
    closeStream();
    setStatus("Renewing secure relay credentials...");
    renewalRestartRef.current = window.setTimeout(
      () => start(selectedDisplayRef.current, undefined, turnOnly),
      250,
    );
  });

  function confirmedDirect() {
    const sample = pathRef.current;
    return (
      peerRef.current?.connectionState === "connected" &&
      sample?.path === "direct" &&
      performance.now() - sample.at < 5_000
    );
  }

  const renewCredentials = useEffectEvent(() => {
    if (activeOperationRef.current && capability.relayRenewal) {
      const current = pathRef.current;
      start(
        selectedDisplayRef.current,
        activeOperationRef.current,
        current?.policy === "parallel" && current.path === "relay",
      );
    } else {
      restartExpiredConnection();
    }
  });

  function scheduleCredentialRenewal(message: ScreenViewStartResultMessage, requestedAt: number) {
    setCredentialDeadline(
      mediaCredentialDeadline(requestedAt, message.turnExpiresAt, message.relayUsageCheckedAt),
    );
  }

  useEffect(() => {
    if (activePc.transportMode !== "relay" || credentialDeadline === null) {
      return;
    }
    const remaining = credentialDeadline - performance.now();
    const peer = peerRef.current;
    const guard = new AbortController();
    if (peer && pathRef.current?.policy === "parallel") {
      guardTurnExpiry(peer, credentialDeadline, guard.signal, () => {
        if (peerRef.current === peer && !explicitlyStoppedRef.current) {
          restartExpiredConnection(true);
        }
      });
    }
    const renewWhenNeeded = () => {
      if (performance.now() >= credentialDeadline) {
        return;
      }
      if (confirmedDirect()) {
        credentialRenewalRef.current = window.setTimeout(renewWhenNeeded, 2_000);
      } else {
        renewCredentials();
      }
    };
    const renewalTimer = window.setTimeout(renewWhenNeeded, Math.max(0, remaining - 60_000));
    // Keep the existing bounded recovery if preparation fails; never use expired TURN credentials.
    const expiryTimer = window.setTimeout(
      () => {
        if (!confirmedDirect()) {
          restartExpiredConnection();
        }
      },
      Math.max(0, remaining - 5_000),
    );
    credentialRenewalRef.current = renewalTimer;
    renewalRestartRef.current = expiryTimer;
    return () => {
      guard.abort();
      window.clearTimeout(renewalTimer);
      window.clearTimeout(credentialRenewalRef.current);
      window.clearTimeout(expiryTimer);
    };
  }, [activePc.transportMode, credentialDeadline]);

  function canReportDisplayListStatus() {
    return (
      !explicitlyStoppedRef.current &&
      !pendingOfferRef.current &&
      !peerRef.current &&
      !relayRecoveryRef.current
    );
  }

  const onControlResult = useEffectEvent(
    (message: Parameters<Parameters<typeof subscribeScreenViewResults>[0]>[0]) => {
      if (message.type === "screen.view.sources.result") {
        if (message.operationId !== sourcesRequestRef.current) {
          return;
        }
        sourcesRequestRef.current = null;
        window.clearTimeout(sourcesRequestTimerRef.current);
        if (!message.succeeded) {
          if (canReportDisplayListStatus()) {
            setStatus(message.message);
          }
          return;
        }
        if (new Set(message.sources.map((source) => source.id)).size !== message.sources.length) {
          if (canReportDisplayListStatus()) {
            setStatus("The PC returned an invalid display list.");
          }
          return;
        }
        setSources(message.sources);
        const preferredSource =
          message.sources.find((source) => source.isPrimary) ?? message.sources[0];
        const currentDisplayId = selectedDisplayRef.current;
        if (!message.sources.some((source) => source.id === currentDisplayId)) {
          updateSelectedDisplay(preferredSource?.id ?? "");
        }
        if (browserPreviewState) {
          setStatus("Live - Encrypted WebRTC");
          return;
        }
        if (!canReportDisplayListStatus()) {
          return;
        }
        if (message.sources.length === 0) {
          setStatus("No displays are available to mirror.");
        } else if (message.sources.length === 1) {
          start(message.sources[0]!.id);
        } else {
          setStatus("Choose the display you want to mirror.");
        }
      } else if (message.type === "screen.view.start.result") {
        void acceptStart(message);
      } else if (message.type === "screen.view.answer.result") {
        if (pendingAnswerRef.current !== message.operationId) {
          return;
        }
        pendingAnswerRef.current = null;
        if (!message.succeeded) {
          if (renewalRef.current?.operationId === message.operationId) {
            failRenewal(
              "The screen connection could not be restored. Ending the previous session...",
            );
            return;
          }
          closeStream();
          setStatus(message.message);
        }
      } else if (message.type === "screen.view.source.result") {
        const pending = pendingSourceRef.current;
        if (
          pending?.operationId !== message.operationId ||
          pending?.displayId !== message.displayId
        ) {
          return;
        }
        pendingSourceRef.current = null;
        setSourcePending(false);
        window.clearTimeout(sourceResponseTimerRef.current);
        sourceResponseTimerRef.current = undefined;
        updateSelectedDisplay(message.succeeded ? pending.displayId : pending.previousDisplayId);
        setStatus(message.message);
      } else if (message.type === "screen.view.stop.result") {
        if (pendingStopRef.current === message.operationId) {
          const wasBlocking = blockingStopRef.current === message.operationId;
          if (message.succeeded) {
            pendingStopRef.current = null;
            if (wasBlocking) {
              blockingStopRef.current = null;
              setBlockingStop(false);
              setStatus("The pending screen capture was stopped. Tap Start to try again.");
            }
          } else if (wasBlocking) {
            setStatus(unconfirmedStopMessage);
          }
        }
      } else if (message.type === "screen.view.ended") {
        const currentOperationId = activeOperationRef.current;
        const matchesFallback = fallbackFromOperationRef.current === message.operationId;
        if (currentOperationId !== message.operationId && !matchesFallback) {
          return;
        }
        if (message.reason === "host-stopped") {
          explicitlyStoppedRef.current = true;
        }
        pendingStopRef.current = null;
        blockingStopRef.current = null;
        setBlockingStop(false);
        if (
          matchesFallback &&
          currentOperationId !== message.operationId &&
          (currentOperationId !== null || pendingOfferRef.current)
        ) {
          stop();
        } else {
          closeStream();
        }
        setStatus(message.message);
      }
    },
  );
  const stopLocalStream = useEffectEvent(closeStream);
  const beginRelayRecoveryForConnection = useEffectEvent((message: string) =>
    beginRelayRecovery(message),
  );
  const resumeRelayRecoveryForConnection = useEffectEvent(resumeRelayRecovery);
  const recoverLostVideo = useEffectEvent(() => {
    diagnostics.failed("transport");
    if (beginRelayRecovery("Screen video connection was lost. Reconnecting...")) {
      resumeRelayRecovery();
    } else {
      closeStream();
      setStatus("Screen video connection was lost. Tap Start to reconnect.");
    }
  });
  useEffect(() => {
    recoverLostVideoRef.current = () => recoverLostVideo();
    return () => {
      recoverLostVideoRef.current = null;
    };
  }, []);

  useEffect(() => {
    downgradeRef.current = () => {
      if (
        !capability.relayRenewal ||
        !activeOperationRef.current ||
        renewalRef.current ||
        recording.presentation.phase === "recording" ||
        !confirmedDirect()
      ) {
        return;
      }
      fallbackAfterRef.current = performance.now() + 60_000;
      start(selectedDisplayRef.current, activeOperationRef.current, true);
    };
    return () => {
      downgradeRef.current = null;
    };
  });

  useEffect(() => {
    if (!audioNotice) {
      return;
    }
    const timeout = window.setTimeout(() => setAudioNotice(""), 8_000);
    return () => window.clearTimeout(timeout);
  }, [audioNotice]);

  useEffect(() => {
    if (!blockingStop) {
      return;
    }
    const operationId = blockingStopRef.current;
    const timeout = window.setTimeout(() => {
      if (blockingStopRef.current === operationId) {
        setStatus(unconfirmedStopMessage);
      }
    }, stopResponseTimeoutMs);
    return () => window.clearTimeout(timeout);
  }, [blockingStop]);

  const requestSources = useEffectEvent(() => {
    const operationId = createLocalId();
    sourcesRequestRef.current = operationId;
    const sent = send({ type: "screen.view.sources.get", operationId });
    if (sent === false) {
      queueMicrotask(() => {
        if (sourcesRequestRef.current === operationId) {
          sourcesRequestRef.current = null;
          if (canReportDisplayListStatus()) {
            setStatus("The display list request could not be sent. Reconnect and try again.");
          }
        }
      });
    } else if (!browserPreviewState && sourcesRequestRef.current === operationId) {
      sourcesRequestTimerRef.current = window.setTimeout(() => {
        if (sourcesRequestRef.current === operationId) {
          sourcesRequestRef.current = null;
          if (canReportDisplayListStatus()) {
            setStatus("The PC did not return a display list. Reopen Screen View to try again.");
          }
        }
      }, sourcesResponseTimeoutMs);
    }
  });

  useEffect(() => {
    const unsubscribe = subscribeScreenViewResults(onControlResult);
    if (state === "paired" && capability.canView) {
      requestSources();
    }
    return () => {
      sourcesRequestRef.current = null;
      window.clearTimeout(sourcesRequestTimerRef.current);
      pendingStopRef.current = null;
      blockingStopRef.current = null;
      setBlockingStop(false);
      unsubscribe();
    };
  }, [activePc.id, browserPreviewState, capability.canView, connectionEpoch, send, state]);

  useEffect(() => {
    if (browserPreviewState) {
      return;
    }
    const pcChanged = lastActivePcIdRef.current !== activePc.id;
    const epochChanged = lastConnectionEpochRef.current !== connectionEpoch;
    lastActivePcIdRef.current = activePc.id;
    lastConnectionEpochRef.current = connectionEpoch;

    if (pcChanged || !capability.canView) {
      stopLocalStream();
      return;
    }
    if (state !== "paired") {
      if (
        activePc.transportMode === "relay" &&
        capability.relayRenewal &&
        activeOperationRef.current
      ) {
        beginRelayRecoveryForConnection(
          "PC connection changed. Waiting to reconnect Screen View...",
        );
      } else {
        stopLocalStream();
      }
      return;
    }
    if (
      epochChanged &&
      activePc.transportMode === "relay" &&
      capability.relayRenewal &&
      activeOperationRef.current &&
      !relayRecoveryRef.current
    ) {
      beginRelayRecoveryForConnection("PC connection changed. Reconnecting Screen View...");
    } else if (epochChanged && (activePc.transportMode !== "relay" || !capability.relayRenewal)) {
      stopLocalStream();
      return;
    }
    resumeRelayRecoveryForConnection();
  }, [
    activePc.id,
    activePc.transportMode,
    browserPreviewState,
    capability.canView,
    capability.relayRenewal,
    connectionEpoch,
    state,
  ]);

  useEffect(
    () => () => {
      window.clearTimeout(sourceResponseTimerRef.current);
      sourceResponseTimerRef.current = undefined;
      pendingSourceRef.current = null;
      if (browserPreviewState) {
        return;
      }
      send({ type: "screen.view.stop", operationId: createLocalId() });
      stopLocalStream();
    },
    [browserPreviewState, send],
  );

  return (
    <section
      ref={workspaceRef}
      className={`screen-view-workspace${immersive ? " is-immersive" : ""}`}
    >
      <header className="screen-view-header">
        <button
          type="button"
          className="screen-view-icon-button"
          onClick={() => {
            if (recording.busy) {
              void recording.discard();
            }
            onBack();
          }}
          aria-label="Back"
        >
          <ChevronLeft />
        </button>
        <div>
          <span className="screen-view-eyebrow">SCREEN</span>
          <strong>Live mirror</strong>
        </div>
        <span className={`screen-view-live-pill${livePicture ? " active" : ""}`}>
          {livePicture ? "LIVE" : streaming ? "WAITING" : "READY"}
        </span>
      </header>
      <div
        ref={stageRef}
        className="screen-view-stage"
        tabIndex={-1}
        onTouchStart={onScreenTouchStart}
        onTouchMove={onScreenTouchMove}
        onTouchEnd={onScreenTouchEnd}
        onTouchCancel={onScreenTouchCancel}
      >
        {(viewing || immersive) && (
          <div className="screen-view-top-actions">
            <button
              type="button"
              className="screen-view-visibility-toggle"
              hidden={!viewing}
              aria-label={controlsVisible ? "Hide controls" : "Show controls"}
              title={controlsVisible ? "Hide controls" : "Show controls"}
              aria-pressed={!controlsVisible}
              onClick={() => setControlsVisible((visible) => !visible)}
              onTouchStart={stopScreenGesture}
              onTouchMove={stopScreenGesture}
              onTouchEnd={stopScreenGesture}
              onTouchCancel={stopScreenGesture}
            >
              {controlsVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </button>
            <ScreenViewVolumeControls
              audioState={audioState}
              enabled={viewing && supportsVolumeControl && state === "paired"}
              visible={viewing && controlsVisible && soundOn && supportsVolumeControl}
              send={send}
            />
            <button
              type="button"
              className="screen-view-sound-action"
              hidden={!viewing || !controlsVisible}
              onTouchStart={stopScreenGesture}
              onTouchMove={stopScreenGesture}
              onTouchEnd={stopScreenGesture}
              onTouchCancel={stopScreenGesture}
              disabled={!audioAvailable || !audioTrackReady || recording.lockSound}
              onClick={() => void toggleSound()}
              aria-label={soundOn ? "Mute PC sound" : "Play PC sound"}
              aria-pressed={soundOn}
              title={
                recording.lockSound
                  ? "Sound is fixed until this recording stops"
                  : !audioAvailable || !audioTrackReady
                    ? "PC sound is unavailable"
                    : soundOn
                      ? "Mute PC sound"
                      : "Play PC sound"
              }
            >
              {soundOn ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
            </button>
            {viewing && capability.screenshot && activeOperation && (
              <button
                type="button"
                className="screen-view-camera-action"
                hidden={!controlsVisible}
                onTouchStart={stopScreenGesture}
                onTouchMove={stopScreenGesture}
                onTouchEnd={stopScreenGesture}
                onTouchCancel={stopScreenGesture}
                disabled={
                  screenshotBusy ||
                  recording.busy ||
                  recordAfterRenewal ||
                  sourcePending ||
                  !selected ||
                  !supportsScreenshotStorage ||
                  !canCaptureScreenshot
                }
                onClick={() => {
                  const screenOperationId = activeOperationRef.current;
                  if (
                    screenOperationId &&
                    selected &&
                    !pendingSourceRef.current &&
                    !recordAfterRenewalRef.current
                  ) {
                    screenshotTransfer.startScreenCapture({
                      screenOperationId,
                      displayId: selected,
                    });
                  }
                }}
                aria-label="Capture PC screenshot"
                title={
                  !capability.screenshot.transferPermissionGranted
                    ? "Allow Transfer files for this device on the PC"
                    : !canCaptureScreenshot
                      ? "Wait for Screen View to reconnect"
                      : !supportsScreenshotStorage
                        ? "This browser cannot stage a screenshot for Save or Share"
                        : screenshotBusy
                          ? "Save or discard the current screenshot first"
                          : recording.busy || recordAfterRenewal
                            ? "Finish or discard the current recording first"
                            : sourcePending || !selected
                              ? "Wait for the PC display to be confirmed"
                              : "Capture this PC display"
                }
              >
                <Camera aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              hidden={!viewing || !controlsVisible}
              className={`screen-view-record-action${recording.presentation.phase === "recording" ? " active" : ""}`}
              onTouchStart={stopScreenGesture}
              onTouchMove={stopScreenGesture}
              onTouchEnd={stopScreenGesture}
              onTouchCancel={stopScreenGesture}
              disabled={
                recording.presentation.phase !== "recording" &&
                (screenshotBusy || recording.busy || recordAfterRenewal)
              }
              aria-disabled={!recording.supported}
              aria-label={
                recording.presentation.phase === "recording"
                  ? "Stop screen recording"
                  : "Start screen recording"
              }
              aria-pressed={recording.presentation.phase === "recording"}
              title={
                recording.presentation.phase === "recording"
                  ? "Stop recording"
                  : recording.unsupportedReason ||
                    (recordAfterRenewal
                      ? "Preparing screen recording"
                      : screenshotBusy
                        ? "Finish or discard the screenshot first"
                        : recording.busy
                          ? "Save or discard the current recording first"
                          : soundOn
                            ? "Record PC video with sound"
                            : "Record PC video")
              }
              onClick={() => {
                if (!recording.supported) {
                  setStatus(recording.unsupportedReason);
                  return;
                }
                if (recording.presentation.phase === "recording") {
                  recording.stop();
                  return;
                }
                if (
                  capability.relayRenewal &&
                  activePc.transportMode === "relay" &&
                  !confirmedDirect() &&
                  pathRef.current?.policy !== "direct" &&
                  (credentialDeadline === null ||
                    credentialDeadline - performance.now() <
                      screenViewRecordingMaximumDurationMs + 120_000)
                ) {
                  updateRecordingRenewalWait(true);
                  setStatus("Preparing screen recording...");
                  start(selected, activeOperationRef.current ?? undefined);
                  if (!renewalRef.current) {
                    updateRecordingRenewalWait(false);
                  }
                } else {
                  void recording.start(remoteStreamRef.current, soundOn);
                }
              }}
            >
              {recording.presentation.phase === "recording" ? (
                <Square aria-hidden="true" />
              ) : (
                <Circle aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="screen-view-fullscreen-toggle"
              onTouchStart={stopScreenGesture}
              onTouchMove={stopScreenGesture}
              onTouchEnd={stopScreenGesture}
              onTouchCancel={stopScreenGesture}
              onClick={() => {
                if (immersive) {
                  void exitImmersive();
                } else {
                  void enterImmersive();
                }
              }}
              aria-label={immersive ? "Exit full screen" : "View PC screen full screen"}
              title={immersive ? "Exit full screen" : "View full screen"}
            >
              {immersive ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            </button>
          </div>
        )}
        {immersive && viewing && audioNotice && !audioAvailable && (
          <p className="screen-view-audio-overlay" role="status">
            {audioNotice}
          </p>
        )}
        <div
          className={`screen-view-content${isZoomed ? " zoomed" : ""}`}
          style={
            isZoomed
              ? {
                  transform: `translate3d(${viewTransform.x}px, ${viewTransform.y}px, 0) scale(${viewTransform.scale})`,
                }
              : undefined
          }
        >
          <video
            ref={videoRef}
            className="screen-view-video"
            aria-label="Mirrored PC display video"
            autoPlay
            muted={!soundOn}
            playsInline
            onResize={scheduleCursorPosition}
            onLoadedData={(event) => markVideoReady(event.currentTarget)}
            onPlaying={(event) => markVideoReady(event.currentTarget)}
          >
            <track kind="captions" label="Live PC audio has no captions" />
          </video>
          <img ref={cursorRef} className="screen-view-cursor" alt="" hidden />
          <div
            ref={directPointerSurfaceRef}
            className={`screen-view-direct-pointer${directPointerActive ? " active" : ""}`}
            onMouseMove={onDirectMouseMove}
            onMouseDown={onDirectMouseDown}
            onMouseUp={onDirectMouseUp}
            onMouseLeave={(event) =>
              releaseDirectButtons(
                pointFromDirectSurface(event.clientX, event.clientY, true) ??
                  lastDirectPointRef.current,
              )
            }
            onContextMenu={onDirectContextMenu}
            aria-hidden="true"
          />
          {!viewing && !playbackBlocked && (
            <div className="screen-view-placeholder">
              <MonitorUp />
              <strong>Your PC display appears here</strong>
              <span>Video and PC sound. Touch gestures remain relative.</span>
            </div>
          )}
        </div>
        {playbackBlocked && (
          <button
            type="button"
            className="screen-view-playback-button"
            onTouchStart={stopScreenGesture}
            onTouchMove={stopScreenGesture}
            onTouchEnd={stopScreenGesture}
            onTouchCancel={stopScreenGesture}
            onClick={() => {
              void playVideo();
            }}
          >
            <Play aria-hidden="true" /> Show video
          </button>
        )}
        <div className="screen-view-bottom-overlays">
          {(screenshotTransfer.presentation.active ||
            screenshotTransfer.presentation.readyToSave) && (
            <div
              className="screen-view-screenshot-transfer"
              role="status"
              onTouchStart={stopScreenGesture}
              onTouchMove={stopScreenGesture}
              onTouchEnd={stopScreenGesture}
              onTouchCancel={stopScreenGesture}
            >
              <div>
                <strong>{screenshotTransfer.presentation.fileName}</strong>
                <span>{screenshotTransfer.presentation.message}</span>
              </div>
              {screenshotTransfer.presentation.active && (
                <progress max={1} value={screenshotTransfer.presentation.progress} />
              )}
              {screenshotTransfer.presentation.readyToSave ? (
                <div className="screen-view-screenshot-ready-actions">
                  <button type="button" onClick={() => void screenshotTransfer.saveReadyFile()}>
                    <Share2 aria-hidden="true" /> Save / Share
                  </button>
                  <button
                    type="button"
                    className="screen-view-screenshot-icon-action"
                    aria-label="Discard screenshot"
                    title="Discard"
                    onClick={() => void screenshotTransfer.discardReadyFile()}
                  >
                    <X aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="screen-view-screenshot-icon-action"
                  aria-label="Cancel screenshot transfer"
                  onClick={screenshotTransfer.cancel}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <ScreenViewRecordingPanel
            presentation={recording.presentation}
            onDiscard={() => void recording.discard()}
            onSave={() => void recording.saveReadyFile()}
          />
          <div className="screen-view-bottom-actions">
            {viewing && (
              <div className="screen-view-overlay-actions">
                <button
                  type="button"
                  className="screen-view-two-finger-mode"
                  hidden={!controlsVisible}
                  onTouchStart={stopScreenGesture}
                  onTouchMove={stopScreenGesture}
                  onTouchEnd={stopScreenGesture}
                  onTouchCancel={stopScreenGesture}
                  onClick={() => {
                    setTwoFingerMode(twoFingerMode === "zoom" ? "scroll" : "zoom");
                  }}
                  aria-label={`Two-finger mode: ${twoFingerMode === "scroll" ? "Scroll" : "Zoom"}. Switch to ${twoFingerMode === "scroll" ? "Zoom" : "Scroll"}`}
                >
                  {twoFingerMode === "scroll" ? "Scroll" : "Zoom"}
                </button>
                {controlsVisible && (
                  <ScreenViewKeyboard
                    key={`${selected}:${connectionEpoch}:${state}:${capability.directPointer?.permissionGranted}`}
                    enabled={canUseScreenKeyboard}
                    send={send}
                  />
                )}
                {capability.directPointer && hasFinePointer && (
                  <button
                    ref={directPointerButtonRef}
                    type="button"
                    className={`screen-view-mouse-mode${directPointerActive ? " active" : ""}`}
                    aria-label="Mouse and keyboard control"
                    aria-pressed={directPointerActive}
                    aria-disabled={!capability.directPointer.permissionGranted}
                    title={
                      capability.directPointer.permissionGranted
                        ? "Control the mirrored PC with this mouse and keyboard"
                        : "Allow Pointer and keyboard for this device on the PC"
                    }
                    onClick={() => {
                      if (!capability.directPointer?.permissionGranted) {
                        setStatus("Allow Pointer and keyboard for this device in PC permissions.");
                        return;
                      }
                      if (directPointerActiveRef.current) {
                        disableDirectPointer();
                      } else {
                        enableDirectPointer();
                      }
                    }}
                  >
                    <Mouse aria-hidden="true" />
                    <Keyboard aria-hidden="true" />
                  </button>
                )}
                <AnchoredHint
                  anchorRef={directPointerButtonRef}
                  open={directPointerGuidance}
                  preferredPlacement="above-start"
                >
                  Mouse and keyboard control the PC. Select this button to stop.
                </AnchoredHint>
              </div>
            )}
            {(showFullscreenKeyboardActions || isZoomed) && (
              <div className="screen-view-bottom-right-actions">
                {showFullscreenKeyboardActions && (
                  <div
                    className="screen-view-keyboard-shortcuts"
                    role="group"
                    aria-label="PC keyboard shortcuts"
                    onTouchStart={stopScreenGesture}
                    onTouchMove={stopScreenGesture}
                    onTouchEnd={stopScreenGesture}
                    onTouchCancel={stopScreenGesture}
                  >
                    {fullscreenKeyboardActions.map(({ label, key, modifiers, Icon }) => (
                      <button
                        key={key}
                        type="button"
                        disabled={!canUseScreenKeyboard}
                        aria-label={label}
                        title={
                          canUseScreenKeyboard
                            ? label
                            : state === "paired"
                              ? "Allow Pointer and keyboard for this device on the PC"
                              : "Reconnect to the PC to send keys"
                        }
                        onClick={() =>
                          send({
                            type: "keyboard.special",
                            key,
                            ...(modifiers ? { modifiers } : {}),
                            inputContext: "screen-view",
                          })
                        }
                      >
                        <Icon aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
                {isZoomed && (
                  <button
                    type="button"
                    className="screen-view-zoom-reset"
                    onTouchStart={stopScreenGesture}
                    onTouchMove={stopScreenGesture}
                    onTouchEnd={stopScreenGesture}
                    onTouchCancel={stopScreenGesture}
                    onClick={() => {
                      applyViewTransform(identityScreenViewTransform);
                    }}
                    aria-label="Reset screen zoom"
                  >
                    {viewTransform.scale.toFixed(1)}×
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="screen-view-controls">
        {sources.length > 1 && (
          <label>
            Display
            <select
              value={selected}
              disabled={sourcePending || !canSelectDisplay}
              onChange={(event) => selectSource(event.target.value)}
            >
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.label} - {source.width}x{source.height}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="screen-view-status-block">
          <p role="status">{status}</p>
          {mediaPath !== null && (
            <p className="screen-view-quality">
              Cloud control ·{" "}
              {mediaPath === "relay"
                ? "TURN video"
                : mediaPath === "direct"
                  ? "Direct video"
                  : "Checking video route"}
            </p>
          )}
          {audioNotice && <p className="screen-view-audio-notice">{audioNotice}</p>}
          {qualityText && (
            <p className="screen-view-quality" aria-hidden="true">
              {qualityText}
            </p>
          )}
        </div>
        <div className="screen-view-actions">
          <button
            type="button"
            disabled={!viewing}
            onClick={() =>
              send({
                type: "pointer.button",
                inputContext: "screen-view",
                button: "left",
                action: "click",
              })
            }
          >
            <MousePointer2 /> Click
          </button>
          <button type="button" disabled={!viewing} onClick={onOpenKeyboard}>
            <Keyboard /> Keys
          </button>
          {streaming ? (
            <button type="button" className="danger" onClick={stop}>
              <Square /> Stop
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={
                state !== "paired" ||
                !selected ||
                !capability.canView ||
                capability.requiresRepair ||
                blockingStop
              }
              onClick={() => start()}
            >
              <MonitorUp /> Start
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function createPendingOffer(
  operationId: string,
  displayId: string,
  renewalOf?: string,
): PendingOffer {
  return {
    operationId,
    displayId,
    requestedAt: performance.now(),
    ...(renewalOf ? { renewalOf } : {}),
  };
}

function hasLiveTrack(stream: MediaStream, kind: "video" | "audio") {
  return stream.getTracks().some((track) => track.kind === kind && track.readyState !== "ended");
}

function canReportScreenPlayback(peer: RTCPeerConnection | null) {
  return (
    peer !== null &&
    peer.connectionState !== "disconnected" &&
    peer.connectionState !== "failed" &&
    peer.connectionState !== "closed"
  );
}

function stopScreenGesture(event: TouchEvent<HTMLElement>) {
  event.stopPropagation();
}

function directMouseButton(button: number): "left" | "right" | null {
  return button === 0 ? "left" : button === 2 ? "right" : null;
}

function useFineHoverPointer() {
  const query = "(any-pointer: fine) and (any-hover: hover)";
  const [matches, setMatches] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return matches;
}
