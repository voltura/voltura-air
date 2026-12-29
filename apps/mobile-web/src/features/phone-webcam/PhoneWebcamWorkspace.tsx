import { expectHostRelay } from "../../foundation/webrtc/hostRelayCandidate";
import { mediaDiagnostics } from "../../foundation/diagnostics/mediaDiagnostics";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Camera,
  CameraOff,
  Grid3X3,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
} from "lucide-react";
import type { PcProfile } from "../../foundation/connection/pcProfiles";
import { signClientPayload } from "../../foundation/connection/pairingCredentials";
import { subscribePhoneWebcamResults } from "../../foundation/connection/phoneWebcamResultBus";
import type { ConnectionState } from "../../foundation/connection/connectionTypes";
import type {
  ClientMessage,
  PhoneWebcamCapability,
  PhoneWebcamServerMessage,
} from "../../foundation/protocol/messages";
import { createLocalId } from "../../foundation/identity/localId";
import {
  hashSessionDescription,
  verifyHostSessionSignature,
} from "../../foundation/webrtc/sessionCrypto";
import {
  hasOnlyRelayCandidates,
  mediaSnapshotReady,
  IceGatheringTimeoutError,
  waitForIceGathering,
} from "../../foundation/webrtc/iceGathering";
import { runWebRtcSetupStep } from "../../foundation/webrtc/peerSetup";
import { readOutboundVideoReport, validStat } from "./outboundVideoStats";
import {
  credentialDeadline,
  guardTurnExpiry,
  iceConfiguration,
  offerPolicy,
  selectedMediaPath,
  type MediaPath,
} from "../../foundation/webrtc/cloudMedia";
import { mediaAnswer } from "../../foundation/webrtc/relayIceCandidates";
import { createMediaStatsReader, statsResponseTimeoutMs } from "../../foundation/webrtc/mediaStats";
import { getMediaDevices } from "../../foundation/platform/clientEnvironment";
import { selectedCameraSettings, verifyCameraFrames, watchCameraPreview } from "./cameraFrames";
import { PreviewGrid } from "./PreviewGrid";
import { useWebcamFeedback } from "./useWebcamFeedback";
import { cameraConstraints, type CameraLimit, type VideoQuality } from "./webcamQuality";
import "./phone-webcam.css";

interface PhoneWebcamWorkspaceProps {
  activePc: PcProfile;
  capability: PhoneWebcamCapability;
  capabilityConfirmed?: boolean;
  clientId: string;
  connectionEpoch: number;
  onBack: () => void;
  send: (message: ClientMessage) => boolean | void;
  state: ConnectionState;
}

interface CameraChoice {
  deviceId: string;
  label: string;
}
interface PendingStart {
  operationId: string;
  requestedAt: number;
  stream: MediaStream;
  useMicrophone: boolean;
}
interface PendingReplacement {
  updatingSender: boolean;
  stop: () => void;
}
interface OutboundVideoSample {
  bytes: number;
  framesEncoded?: number;
  keyFramesEncoded?: number;
  sampledAt?: number;
  observedAt: number;
}
type CameraChangeReason = "selection" | "orientation" | "stalled" | CameraLimit;
type Phase = "idle" | "preview" | "connecting" | "streaming" | "interrupted" | "recovering";

const preferredWidth = 1920;
const preferredFps = 30;
const stalledStatsSampleLimit = 3;
const stalledRecoveryCooldownMs = 10_000;
const startResponseTimeoutMs = 25_000;
const relayStartResponseTimeoutMs = 35_000;
const peerSetupTimeoutMs = 20_000;
const disconnectedRecoveryMs = 8_000;
const cameraCaptureTimeoutMs = 10_000;
const senderUpdateTimeoutMs = 5_000;
const recoveryDelaysMs = [250, 1000, 2500, 5000];
const recoveryOperationHistoryLimit = 16;
const cameraPauseNoticeMs = 2_000;
const chooseCameraStatus = "Choose a camera, then start webcam.";
const previewStatus = "Private preview. Only you can see this.";
const noCameraStatus = "No camera is available.";
const pcMicrophoneStopped = "The PC microphone output stopped. Restoring video…";
const recoverableEndReasons = new Set([
  "connection-lost",
  "transport-lost",
  "decoder-failed",
  "offer-expired",
]);
const recoveryVetoReasons = new Set(["host-stopped", "permission-revoked", "pairing-revoked"]);
const recoverableStartCodes = new Set([
  "busy",
  "offer-expired",
  "turn-unavailable",
  "webrtc-unavailable",
]);

function isEndedTrack(track: MediaStreamTrack) {
  return track.readyState === "ended";
}

function readCameraChoices(devices: MediaDeviceInfo[]): CameraChoice[] {
  const choices = new Map<string, CameraChoice>();
  for (const device of devices) {
    if (device.kind === "videoinput" && device.deviceId && !choices.has(device.deviceId)) {
      choices.set(device.deviceId, {
        deviceId: device.deviceId,
        label: device.label || `Camera ${choices.size + 1}`,
      });
    }
  }
  return Array.from(choices.values());
}

function preferredCameraId(choices: CameraChoice[]) {
  return (
    choices.find((choice) => /front/i.test(choice.label))?.deviceId ?? choices[0]?.deviceId ?? ""
  );
}

function sameCameraChoices(current: CameraChoice[], next: CameraChoice[]) {
  return (
    current.length === next.length &&
    current.every(
      (choice, index) =>
        next[index]?.deviceId === choice.deviceId && next[index].label === choice.label,
    )
  );
}

function captureValue(actual: number | undefined, fallback: number, limit: number) {
  return actual !== undefined && Number.isFinite(actual) && actual > 0
    ? Math.min(limit, Math.max(1, Math.round(actual)))
    : fallback;
}

function readCaptureQuality(settings: MediaTrackSettings): VideoQuality {
  const { width, height, frameRate } = settings;
  return {
    ...(validStat(width, 1) && validStat(height, 1) ? { width, height } : {}),
    ...(validStat(frameRate) ? { fps: frameRate } : {}),
  };
}

async function configureCameraSender(
  sender: RTCRtpSender,
  maxBitrate: number,
  signal: AbortSignal,
) {
  const apply = (preferResolution: boolean) =>
    runWebRtcSetupStep(signal, () => {
      const parameters = sender.getParameters();
      const encoding = parameters.encodings[0];
      if (!encoding) {
        throw new Error("Missing sender encoding.");
      }
      encoding.maxBitrate = maxBitrate;
      encoding.maxFramerate = preferredFps;
      if (preferResolution) {
        parameters.degradationPreference = "maintain-resolution";
      }
      return sender.setParameters(parameters);
    });

  try {
    await apply(true);
  } catch (error) {
    if (
      signal.aborted ||
      !(
        error instanceof TypeError ||
        (error instanceof DOMException &&
          (error.name === "NotSupportedError" || error.name === "InvalidModificationError"))
      )
    ) {
      throw error;
    }
    // A new transaction must retain the caps even if the optional preference is unsupported.
    await apply(false);
  }
}

function openCameraCapture(signal: AbortSignal, constraints: MediaStreamConstraints) {
  return runWebRtcSetupStep(
    signal,
    () => navigator.mediaDevices.getUserMedia(constraints),
    (stream) => stream.getTracks().forEach((track) => track.stop()),
  );
}

async function startFromPreview(
  stream: MediaStream,
  deviceId: string,
  includeMicrophone: boolean,
  signal: AbortSignal,
  limit: CameraLimit,
) {
  const video = stream.getVideoTracks()[0];
  if (!video || video.muted || isEndedTrack(video)) {
    throw new Error("The preview stopped.");
  }
  let audio: MediaStream | undefined;
  let useMicrophone = false;
  if (includeMicrophone) {
    try {
      audio = await openCameraCapture(signal, { audio: true, video: false });
      signal.throwIfAborted();
      const microphone = audio.getAudioTracks()[0];
      if (!microphone || isEndedTrack(microphone)) {
        throw new Error("No live microphone.");
      }
      stream.addTrack(microphone);
      useMicrophone = true;
    } catch (error) {
      audio?.getTracks().forEach((track) => track.stop());
      if (signal.aborted) {
        throw error;
      }
    }
  }
  if (video.muted || isEndedTrack(video)) {
    throw new Error("The preview stopped.");
  }
  return {
    stream,
    settings: selectedCameraSettings(video, deviceId, limit),
    useMicrophone,
    microphoneFallback: includeMicrophone && !useMicrophone,
  };
}

function scheduleCameraDeadline(capture: AbortController) {
  return window.setTimeout(() => {
    capture.abort(new DOMException("The camera did not become available.", "TimeoutError"));
  }, cameraCaptureTimeoutMs);
}

export default function PhoneWebcamWorkspace({
  activePc,
  capability,
  capabilityConfirmed = true,
  clientId,
  connectionEpoch,
  onBack,
  send,
  state,
}: PhoneWebcamWorkspaceProps) {
  const supportedTransport =
    activePc.transportMode === "secure-direct" || activePc.transportMode === "relay";
  const [cameras, setCameras] = useState<CameraChoice[]>([]);
  const [cameraPreferenceId, setSelectedCameraId] = useState("");
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [permissionLoading, setPermissionLoading] = useState(false);
  const [useMicrophone, setUseMicrophone] = useState(false);
  const [microphonePermissionGranted, setMicrophonePermissionGranted] = useState(false);
  if (
    (!capability.canUse || state === "needs-pairing" || state === "rejected") &&
    (useMicrophone || microphonePermissionGranted)
  ) {
    setUseMicrophone(false);
    setMicrophonePermissionGranted(false);
  }
  const [microphonePermissionLoading, setMicrophonePermissionLoading] = useState(false);
  const [microphoneActive, setMicrophoneActive] = useState(false);
  const [microphoneMuted, setMicrophoneMuted] = useState(false);
  const [microphonePaused, setMicrophonePaused] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const preferredCameraAvailable = cameras.some(({ deviceId }) => deviceId === cameraPreferenceId);
  const selectedCameraId =
    phase === "idle" && !preferredCameraAvailable ? preferredCameraId(cameras) : cameraPreferenceId;
  const [isCameraViewExpanded, setIsCameraViewExpanded] = useState(false);
  const [cameraPaused, setCameraPaused] = useState(false);
  const [status, setStatus] = useState("");
  const [mediaPath, setMediaPath] = useState<MediaPath | null>(null);
  const directSampleRef = useRef(-Infinity);
  const mixedPeerRef = useRef<RTCPeerConnection | null>(null);
  const [cap720, setCap720] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const privatePreviewRef = useRef(false);
  const [previewReady, setPreviewReady] = useState(false);
  const {
    capture: captureQuality,
    setCapture,
    encoded,
    updateEncoded,
    received,
    clearReceived,
    noteReceived,
    setMeasurementsVisible,
    progress,
    resetAuto,
    auto,
  } = useWebcamFeedback();
  const videoRef = useRef<HTMLVideoElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const focusedExpandedActionRef = useRef<HTMLButtonElement | null>(null);
  const previewRetryRef = useRef<number | undefined>(undefined);
  const permissionLoadingRef = useRef(false);
  const permissionGenerationRef = useRef(0);
  const permissionCaptureRef = useRef<AbortController | null>(null);
  const permissionStreamRef = useRef<MediaStream | null>(null);
  const refreshCameraChoicesRef = useRef<(() => void) | null>(null);
  const cameraRefreshRef = useRef<AbortController | null>(null);
  const microphoneRequestGenerationRef = useRef(0);
  const microphoneCaptureRef = useRef<AbortController | null>(null);
  const microphoneAvailableRef = useRef(capability.microphoneAvailable);
  const streamRef = useRef<MediaStream | null>(null);
  const activeCameraIdRef = useRef<string | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const peerSetupRef = useRef<AbortController | null>(null);
  const senderRef = useRef<RTCRtpSender | null>(null);
  const pendingRef = useRef<PendingStart | null>(null);
  const replacementRef = useRef<PendingReplacement | null>(null);
  const replacementGenerationRef = useRef(0);
  const acquiringReplacementGenerationRef = useRef<number | null>(null);
  const replacementCaptureRef = useRef<AbortController | null>(null);
  const activeVideoLossRef = useRef<"ended" | "released" | null>(null);
  const releaseVideoWatchRef = useRef<(() => void) | null>(null);
  const audioWatchRef = useRef<AbortController | null>(null);
  const senderUpdateTailRef = useRef<Promise<void>>(Promise.resolve());
  const acquiringGenerationRef = useRef<number | null>(null);
  const initialCaptureRef = useRef<AbortController | null>(null);
  const operationIdRef = useRef<string | null>(null);
  const receiptsRequestedRef = useRef(false);
  const recoveringOperationIdsRef = useRef(new Set<string>());
  const resumeRef = useRef(false);
  const releasePausedTrackRef = useRef<(() => void) | null>(null);
  const recoveryAttemptRef = useRef(0);
  const foregroundRecoveryRef = useRef<"pending" | "attempted" | null>(null);
  const pageHiddenRef = useRef(false);
  const microphoneMutedRef = useRef(false);
  const recoverVideoOnlyRef = useRef(false);
  const lastConnectionRef = useRef({
    pcId: activePc.id,
    hostKey: activePc.hostIdentityPublicKey,
    epoch: connectionEpoch,
    transportMode: activePc.transportMode,
  });
  const startRef = useRef<(mode: "recover" | "renew") => void>(() => undefined);
  const scheduleResumeRef = useRef<() => void>(() => undefined);
  const renewalTimerRef = useRef<number | undefined>(undefined);
  const statsTimerRef = useRef<number | undefined>(undefined);
  const restartTimerRef = useRef<number | undefined>(undefined);
  const orientationTimerRef = useRef<number | undefined>(undefined);
  const startResponseTimerRef = useRef<number | undefined>(undefined);
  const disconnectedTimerRef = useRef<number | undefined>(undefined);
  const lastStatsRef = useRef<OutboundVideoSample | null>(null);
  const stalledStatsSamplesRef = useRef(0);
  const stalledRecoveryAfterRef = useRef(0);
  const attemptedStallRefreshRef = useRef(false);
  const statsGenerationRef = useRef(0);
  const generationRef = useRef(0);
  const releaseRef = useRef<
    (
      notifyHost: boolean,
      message: string,
      recovering?: boolean,
      pausedTrack?: MediaStreamTrack,
    ) => void
  >(() => undefined);
  const changeCameraRef = useRef<(deviceId: string, reason?: CameraChangeReason) => Promise<void>>(
    () => Promise.resolve(),
  );

  const retirePeer = useCallback(
    (notifyHost: boolean, recovering: boolean) => {
      window.clearTimeout(renewalTimerRef.current);
      window.clearInterval(statsTimerRef.current);
      window.clearTimeout(startResponseTimerRef.current);
      window.clearTimeout(disconnectedTimerRef.current);
      renewalTimerRef.current = undefined;
      statsTimerRef.current = undefined;
      startResponseTimerRef.current = undefined;
      disconnectedTimerRef.current = undefined;
      lastStatsRef.current = null;
      stalledStatsSamplesRef.current = 0;
      stalledRecoveryAfterRef.current = 0;
      attemptedStallRefreshRef.current = false;
      statsGenerationRef.current += 1;
      senderUpdateTailRef.current = Promise.resolve();
      const operationId = operationIdRef.current;
      if (recovering && operationId) {
        const history = recoveringOperationIdsRef.current;
        history.add(operationId);
        if (history.size > recoveryOperationHistoryLimit) {
          const oldest = history.values().next().value;
          if (oldest !== undefined) {
            history.delete(oldest);
          }
        }
      }
      operationIdRef.current = null;
      receiptsRequestedRef.current = false;
      clearReceived();
      updateEncoded({});
      pendingRef.current = null;
      senderRef.current = null;
      const retiredPeer = peerRef.current;
      mediaDiagnostics("Phone webcam").stop(performance.now());
      const retiredSetup = peerSetupRef.current;
      peerRef.current = null;
      mixedPeerRef.current = null;
      directSampleRef.current = -Infinity;
      setMediaPath(null);
      peerSetupRef.current = null;
      retiredSetup?.abort();
      retiredPeer?.close();
      if (notifyHost && operationId && state === "paired") {
        try {
          send({ type: "phone.webcam.stop", operationId: createLocalId() });
        } catch {
          // The old peer is already closed and cannot send more media.
        }
      }
    },
    [send, state, clearReceived, updateEncoded],
  );

  const releaseLocal = useCallback(
    (notifyHost: boolean, message: string, recovering = false, pausedTrack?: MediaStreamTrack) => {
      privatePreviewRef.current = false;
      setPreviewReady(false);
      releasePausedTrackRef.current?.();
      resumeRef.current = recovering;
      if (!recovering) {
        resetAuto();
        recoveryAttemptRef.current = 0;
        foregroundRecoveryRef.current = null;
        recoveringOperationIdsRef.current.clear();
        microphoneMutedRef.current = false;
        recoverVideoOnlyRef.current = false;
      }
      permissionGenerationRef.current += 1;
      microphoneRequestGenerationRef.current += 1;
      permissionLoadingRef.current = false;
      setPermissionLoading(false);
      setMicrophonePermissionLoading(false);
      permissionCaptureRef.current?.abort();
      permissionCaptureRef.current = null;
      microphoneCaptureRef.current?.abort();
      microphoneCaptureRef.current = null;
      permissionStreamRef.current?.getTracks().forEach((track) => track.stop());
      permissionStreamRef.current = null;
      generationRef.current += 1;
      replacementGenerationRef.current += 1;
      window.clearTimeout(restartTimerRef.current);
      window.clearTimeout(orientationTimerRef.current);
      window.clearTimeout(previewRetryRef.current);
      restartTimerRef.current = undefined;
      orientationTimerRef.current = undefined;
      previewRetryRef.current = undefined;
      acquiringGenerationRef.current = null;
      acquiringReplacementGenerationRef.current = null;
      initialCaptureRef.current?.abort();
      initialCaptureRef.current = null;
      replacementCaptureRef.current?.abort();
      replacementCaptureRef.current = null;
      const videoWasReleased = activeVideoLossRef.current === "released";
      activeVideoLossRef.current = null;
      releaseVideoWatchRef.current?.();
      releaseVideoWatchRef.current = null;
      audioWatchRef.current?.abort();
      audioWatchRef.current = null;
      retirePeer(notifyHost, recovering);
      const stream = streamRef.current;
      streamRef.current = null;
      activeCameraIdRef.current = null;
      const ownedTracks = videoWasReleased ? stream?.getAudioTracks() : stream?.getTracks();
      for (const track of ownedTracks ?? []) {
        if (track !== pausedTrack) {
          track.stop();
        }
      }
      const replacement = replacementRef.current;
      replacementRef.current = null;
      replacement?.stop();
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setPhase(recovering ? "recovering" : "idle");
      setCameraPaused(Boolean(pausedTrack));
      if (pausedTrack) {
        // Only the muted video track can signal when the browser allows capture again.
        const watch = new AbortController();
        const release = () => {
          releasePausedTrackRef.current = null;
          watch.abort();
          pausedTrack.stop();
        };
        releasePausedTrackRef.current = release;
        const resume = () => {
          if (releasePausedTrackRef.current === release) {
            release();
            setCameraPaused(false);
            scheduleResumeRef.current();
          }
        };
        pausedTrack.addEventListener("unmute", resume, { signal: watch.signal });
        pausedTrack.addEventListener("ended", resume, { signal: watch.signal });
        if (!pausedTrack.muted || isEndedTrack(pausedTrack)) {
          resume();
        }
      }
      setMicrophoneActive(false);
      setMicrophonePaused(false);
      setMicrophoneMuted(false);
      setCapture({});
      setStatus(message);
    },
    [retirePeer, setCapture, resetAuto],
  );
  useEffect(() => {
    releaseRef.current = releaseLocal;
  }, [releaseLocal]);

  const recoverSession = useCallback((notifyHost: boolean, message: string) => {
    if (privatePreviewRef.current) {
      releaseRef.current(false, message);
      return;
    }
    if (
      foregroundRecoveryRef.current === "attempted" ||
      recoveryAttemptRef.current >= recoveryDelaysMs.length
    ) {
      releaseRef.current(notifyHost, `${message} Tap Start to try again.`);
      return;
    }
    const videoTrack = streamRef.current?.getVideoTracks()[0];
    if (
      videoTrack?.muted &&
      activeVideoLossRef.current !== "released" &&
      !isEndedTrack(videoTrack) &&
      !pageHiddenRef.current &&
      document.visibilityState === "visible"
    ) {
      releaseRef.current(notifyHost, message, true, videoTrack);
      return;
    }
    releaseRef.current(notifyHost, message, true);
    scheduleResumeRef.current();
  }, []);

  const recoverWithoutMicrophone = useCallback(
    (notifyHost: boolean, message: string) => {
      recoverVideoOnlyRef.current = true;
      setUseMicrophone(false);
      setMicrophonePermissionGranted(false);
      if (!releasePausedTrackRef.current) {
        recoverSession(notifyHost, message);
      }
    },
    [recoverSession],
  );

  const requestPreviewPlayback = useCallback(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (
      !video ||
      !stream ||
      video.srcObject !== stream ||
      pageHiddenRef.current ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    try {
      void video.play().catch(() => undefined);
    } catch {
      // The preview is independent of the video sender.
    }
  }, []);

  const resumePausedPreview = useCallback(() => {
    if (previewRetryRef.current !== undefined) {
      return;
    }
    const stream = streamRef.current;
    if (!stream) {
      return;
    }
    previewRetryRef.current = window.setTimeout(() => {
      previewRetryRef.current = undefined;
      if (streamRef.current === stream && videoRef.current?.paused) {
        requestPreviewPlayback();
      }
    }, 250);
  }, [requestPreviewPlayback]);

  const clearEncodedQuality = useCallback(() => {
    lastStatsRef.current = null;
    stalledStatsSamplesRef.current = 0;
    updateEncoded({});
    auto.current.resetEvidence();
  }, [updateEncoded, auto]);

  const watchActiveVideo = useCallback(
    (stream: MediaStream, generation: number) => {
      releaseVideoWatchRef.current?.();
      setCameraPaused(false);
      const track = stream.getVideoTracks()[0];
      if (!track) {
        return;
      }
      const watch = new AbortController();
      let muteTimer: number | undefined;
      const ownsTrack = () => generationRef.current === generation && streamRef.current === stream;
      const onEnded = () => {
        if (!ownsTrack()) {
          return;
        }
        if (acquiringReplacementGenerationRef.current !== null) {
          activeVideoLossRef.current ??= "ended";
          return;
        }
        recoverSession(true, "The selected camera stopped.");
      };
      const clearMuteTimer = () => {
        window.clearTimeout(muteTimer);
        muteTimer = undefined;
      };
      const onMute = () => {
        if (muteTimer !== undefined || !ownsTrack()) {
          return;
        }
        statsGenerationRef.current += 1;
        clearEncodedQuality();
        clearReceived();
        muteTimer = window.setTimeout(() => {
          muteTimer = undefined;
          if (ownsTrack() && track.muted) {
            setCameraPaused(true);
          }
        }, cameraPauseNoticeMs);
      };
      const onUnmute = () => {
        clearMuteTimer();
        if (ownsTrack()) {
          setCameraPaused(false);
          requestPreviewPlayback();
        }
      };
      releaseVideoWatchRef.current = () => {
        watch.abort();
        clearMuteTimer();
      };
      track.addEventListener("ended", onEnded, { once: true, signal: watch.signal });
      track.addEventListener("mute", onMute, { signal: watch.signal });
      track.addEventListener("unmute", onUnmute, { signal: watch.signal });
      if (track.muted) {
        onMute();
      }
    },
    [clearEncodedQuality, clearReceived, recoverSession, requestPreviewPlayback],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video || (phase !== "streaming" && phase !== "preview")) {
      return;
    }
    return watchCameraPreview(
      video,
      () => {
        const stream = streamRef.current;
        return (
          stream !== null &&
          video.srcObject === stream &&
          acquiringGenerationRef.current === null &&
          acquiringReplacementGenerationRef.current === null &&
          !stream.getVideoTracks()[0]?.muted &&
          !pageHiddenRef.current &&
          document.visibilityState === "visible"
        );
      },
      () => {
        if (privatePreviewRef.current) {
          releaseRef.current(false, "Camera preview stopped. Tap Preview to try again.");
          return;
        }
        // A stalled local player is independent of the video being sent.
        video.srcObject = null;
        video.srcObject = streamRef.current;
        requestPreviewPlayback();
      },
    );
  }, [phase, requestPreviewPlayback]);

  const loadCameras = useCallback(async () => {
    if (
      permissionLoadingRef.current ||
      microphoneCaptureRef.current ||
      pageHiddenRef.current ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    const mediaDevices = getMediaDevices();
    if (!mediaDevices?.getUserMedia || !mediaDevices.enumerateDevices) {
      setStatus("This browser does not provide camera capture.");
      return;
    }
    let permissionStream: MediaStream | null = null;
    const generation = ++permissionGenerationRef.current;
    const capture = new AbortController();
    permissionCaptureRef.current = capture;
    const deadline = scheduleCameraDeadline(capture);
    permissionLoadingRef.current = true;
    setPermissionLoading(true);
    try {
      permissionStream = await openCameraCapture(capture.signal, { audio: false, video: true });
      if (permissionGenerationRef.current !== generation) {
        permissionStream.getTracks().forEach((track) => track.stop());
        return;
      }
      permissionStreamRef.current = permissionStream;
      const track = permissionStream.getVideoTracks()[0];
      if (!track || isEndedTrack(track)) {
        throw new Error("No live video track.");
      }
      if (document.visibilityState !== "visible") {
        setStatus("Camera access is paused while Voltura Air is in the background.");
        return;
      }
      const devices = await runWebRtcSetupStep(capture.signal, () =>
        mediaDevices.enumerateDevices(),
      );
      if (
        permissionGenerationRef.current !== generation ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      if (isEndedTrack(track)) {
        throw new Error("The camera permission probe stopped.");
      }
      const choices = readCameraChoices(devices);
      setCameras(choices);
      setSelectedCameraId((current) =>
        current && choices.some((choice) => choice.deviceId === current)
          ? current
          : preferredCameraId(choices),
      );
      setPermissionGranted(true);
      setStatus(choices.length > 0 ? chooseCameraStatus : noCameraStatus);
    } catch (error) {
      if (permissionGenerationRef.current !== generation) {
        return;
      }
      const failure = error instanceof DOMException ? error.name : undefined;
      if (failure === "NotAllowedError" || failure === "SecurityError") {
        setPermissionGranted(false);
        setCameras([]);
        setStatus("Camera access was not allowed.");
      } else {
        setStatus("The phone camera could not be opened.");
      }
    } finally {
      window.clearTimeout(deadline);
      if (permissionStreamRef.current === permissionStream) {
        permissionStream?.getTracks().forEach((track) => track.stop());
        permissionStreamRef.current = null;
      }
      if (permissionCaptureRef.current === capture) {
        permissionCaptureRef.current = null;
      }
      if (permissionGenerationRef.current === generation) {
        permissionLoadingRef.current = false;
        setPermissionLoading(false);
      }
    }
  }, []);

  useLayoutEffect(() => {
    const devices = getMediaDevices();
    if (!permissionGranted || !devices?.enumerateDevices) {
      return;
    }
    let refreshQueued = false;
    const updateChoices = () => {
      if (
        permissionLoadingRef.current ||
        pageHiddenRef.current ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      if (cameraRefreshRef.current) {
        refreshQueued = true;
        return;
      }
      refreshQueued = false;
      const next = new AbortController();
      cameraRefreshRef.current = next;
      const deadline = scheduleCameraDeadline(next);
      void runWebRtcSetupStep(next.signal, () => devices.enumerateDevices())
        .then((current) => {
          if (
            cameraRefreshRef.current === next &&
            !next.signal.aborted &&
            !refreshQueued &&
            !pageHiddenRef.current &&
            document.visibilityState === "visible"
          ) {
            const choices = readCameraChoices(current);
            setCameras((previous) => (sameCameraChoices(previous, choices) ? previous : choices));
            setStatus((previous) => {
              if (
                choices.length === 0 &&
                (previous === chooseCameraStatus || previous === "Ready to start.")
              ) {
                return noCameraStatus;
              }
              return choices.length > 0 && previous === noCameraStatus
                ? chooseCameraStatus
                : previous;
            });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          window.clearTimeout(deadline);
          if (cameraRefreshRef.current === next) {
            cameraRefreshRef.current = null;
            if (refreshQueued) {
              updateChoices();
            }
            scheduleResumeRef.current();
          }
        });
    };
    refreshCameraChoicesRef.current = updateChoices;
    devices.addEventListener?.("devicechange", updateChoices);
    return () => {
      refreshCameraChoicesRef.current = null;
      const refresh = cameraRefreshRef.current;
      cameraRefreshRef.current = null;
      refresh?.abort();
      devices.removeEventListener?.("devicechange", updateChoices);
    };
  }, [permissionGranted]);

  useEffect(() => {
    if (!permissionGranted) {
      return;
    }
    const watch = new AbortController();
    void (async () => {
      try {
        if (!navigator.permissions?.query) {
          return;
        }
        const permission = await navigator.permissions.query({ name: "camera" });
        if (watch.signal.aborted) {
          return;
        }
        // A one-time grant can initially be reported as prompt. A transition
        // away from an observed grant retires the capture just like denial.
        let wasGranted = permission.state === "granted";
        const revoked = () => {
          const reset = wasGranted && permission.state === "prompt";
          wasGranted = permission.state === "granted";
          if (!reset && permission.state !== "denied") {
            return;
          }
          setPermissionGranted(false);
          setCameras([]);
          setUseMicrophone(false);
          setMicrophonePermissionGranted(false);
          releaseRef.current(true, reset ? "" : "Camera access was not allowed.");
        };
        permission.addEventListener("change", revoked, { signal: watch.signal });
        revoked();
      } catch {
        // Some browsers support permission queries only for other devices.
      }
    })();
    return () => watch.abort();
  }, [permissionGranted]);

  const requestMicrophone = useCallback(async (enabled: boolean) => {
    if (
      enabled &&
      (permissionLoadingRef.current ||
        pageHiddenRef.current ||
        document.visibilityState !== "visible")
    ) {
      return;
    }
    const requestGeneration = ++microphoneRequestGenerationRef.current;
    microphoneCaptureRef.current?.abort();
    microphoneCaptureRef.current = null;
    if (!enabled) {
      setMicrophonePermissionLoading(false);
      setUseMicrophone(false);
      setMicrophonePermissionGranted(false);
      return;
    }
    const capture = new AbortController();
    microphoneCaptureRef.current = capture;
    const deadline = scheduleCameraDeadline(capture);
    setMicrophonePermissionLoading(true);
    let stream: MediaStream | null = null;
    try {
      stream = await openCameraCapture(capture.signal, { audio: true, video: false });
      if (!stream.getAudioTracks()[0] || stream.getAudioTracks()[0]?.readyState === "ended") {
        throw new Error("No audio track.");
      }
      if (
        microphoneRequestGenerationRef.current !== requestGeneration ||
        !microphoneAvailableRef.current
      ) {
        return;
      }
      setMicrophonePermissionGranted(true);
      setUseMicrophone(true);
      setStatus("");
    } catch {
      if (microphoneRequestGenerationRef.current !== requestGeneration) {
        return;
      }
      setMicrophonePermissionGranted(false);
      setUseMicrophone(false);
      setStatus("Microphone access was not allowed or no microphone is available.");
    } finally {
      window.clearTimeout(deadline);
      stream?.getTracks().forEach((track) => track.stop());
      if (microphoneCaptureRef.current === capture) {
        microphoneCaptureRef.current = null;
      }
      if (microphoneRequestGenerationRef.current === requestGeneration) {
        setMicrophonePermissionLoading(false);
      }
    }
  }, []);

  const openSelectedCamera = useCallback(
    async (
      includeMicrophone: boolean,
      generation: number,
      signal: AbortSignal,
    ): Promise<{
      stream: MediaStream;
      settings: MediaTrackSettings;
      useMicrophone: boolean;
      microphoneFallback: boolean;
    }> => {
      const limit = cap720 ? 720 : auto.current.limit;
      const constraints: MediaStreamConstraints = {
        audio: includeMicrophone,
        video: cameraConstraints(selectedCameraId, limit),
      };
      let stream: MediaStream | undefined;
      let microphoneIncluded = includeMicrophone;
      let microphoneFallback = false;
      try {
        stream = await openCameraCapture(signal, constraints);
        if (
          includeMicrophone &&
          (!stream.getAudioTracks()[0] || stream.getAudioTracks()[0]?.readyState === "ended")
        ) {
          throw new Error("No audio track.");
        }
      } catch (error) {
        if (!includeMicrophone || signal.aborted) {
          stream?.getTracks().forEach((track) => track.stop());
          throw error;
        }
        stream?.getTracks().forEach((track) => track.stop());
        if (generationRef.current !== generation) {
          throw error;
        }
        stream = await openCameraCapture(signal, { ...constraints, audio: false });
        microphoneIncluded = false;
        microphoneFallback = true;
      }
      if (!stream) {
        throw new Error("Camera stream unavailable.");
      }
      try {
        const track = stream.getVideoTracks()[0];
        if (!track || track.readyState === "ended") {
          throw new Error("No live video track.");
        }
        track.contentHint = "motion";
        return {
          stream,
          settings: selectedCameraSettings(track, selectedCameraId, limit),
          useMicrophone: microphoneIncluded,
          microphoneFallback,
        };
      } catch (error) {
        stream.getTracks().forEach((track) => track.stop());
        throw error;
      }
    },
    [selectedCameraId, cap720, auto],
  );

  const requestSession = useCallback(
    (opened: Awaited<ReturnType<typeof openSelectedCamera>>) => {
      const limit = cap720 ? 720 : auto.current.limit;
      const width = captureValue(
        opened.settings.width,
        limit === 720 ? 1280 : preferredWidth,
        4096,
      );
      const height = captureValue(opened.settings.height, limit, 4096);
      const fps = captureValue(opened.settings.frameRate, preferredFps, 60);
      const operationId = createLocalId();
      const decodeReceipts = capability.decodeReceipts === true;
      const transcript =
        `VolturaAir phone-webcam:start:v2:${clientId}:${operationId}:${width}:${height}:${fps}:${String(opened.useMicrophone)}` +
        (decodeReceipts ? ":decode-receipts" : "");
      const signature = signClientPayload(clientId, activePc.id, transcript);
      if (!signature) {
        releaseLocal(false, "The PC reconnect key is unavailable.");
        return;
      }
      pendingRef.current = {
        operationId,
        requestedAt: performance.now(),
        stream: opened.stream,
        useMicrophone: opened.useMicrophone,
      };
      operationIdRef.current = operationId;
      receiptsRequestedRef.current = decodeReceipts;
      setCapture(readCaptureQuality(opened.settings));
      setStatus(
        opened.microphoneFallback
          ? "The microphone could not be opened. Starting encrypted video only…"
          : opened.useMicrophone
            ? "Preparing encrypted webcam video and audio…"
            : "Preparing encrypted webcam video…",
      );
      const sent = send({
        type: "phone.webcam.start",
        operationId,
        captureWidth: width,
        captureHeight: height,
        captureFps: fps,
        useMicrophone: opened.useMicrophone,
        ...(decodeReceipts ? { decodeReceipts: true as const } : {}),
        clientSignature: signature,
      });
      if (sent === false) {
        recoverSession(false, "The webcam request could not be sent.");
        return;
      }
      window.clearTimeout(startResponseTimerRef.current);
      startResponseTimerRef.current = window.setTimeout(
        () => {
          if (
            operationIdRef.current === operationId &&
            pendingRef.current?.operationId === operationId
          ) {
            recoverSession(true, "The PC did not respond to the webcam request.");
          }
        },
        activePc.transportMode === "relay" ? relayStartResponseTimeoutMs : startResponseTimeoutMs,
      );
    },
    [
      activePc.id,
      activePc.transportMode,
      capability.decodeReceipts,
      clientId,
      recoverSession,
      releaseLocal,
      send,
      auto,
      cap720,
      setCapture,
    ],
  );

  const start = useCallback(
    async (mode: "initial" | "preview" | "recover" | "renew" = "initial") => {
      if (mode === "renew") {
        const stream = streamRef.current;
        const video = stream?.getVideoTracks()[0];
        const audio = stream?.getAudioTracks()[0];
        if (
          phase !== "streaming" ||
          state !== "paired" ||
          pageHiddenRef.current ||
          document.visibilityState !== "visible" ||
          !capability.canUse ||
          !capabilityConfirmed ||
          activePc.transportMode !== "relay" ||
          peerRef.current?.connectionState !== "connected" ||
          acquiringReplacementGenerationRef.current !== null ||
          activeCameraIdRef.current !== selectedCameraId ||
          !stream ||
          !video ||
          video.muted ||
          isEndedTrack(video) ||
          (audio && (isEndedTrack(audio) || !capability.microphoneAvailable || !useMicrophone))
        ) {
          recoverSession(true, "Refreshing Relay credentials…");
          return;
        }
        // Windows serializes starts behind the preceding stop. Keep the healthy
        // tracks and their lifetime listeners while replacing only the peer.
        retirePeer(true, true);
        recoveryAttemptRef.current = 1;
        setPhase("connecting");
        try {
          mediaDiagnostics("Phone webcam").begin("renewal");
          requestSession({
            stream,
            settings: video.getSettings(),
            useMicrophone: Boolean(audio),
            microphoneFallback: false,
          });
        } catch {
          recoverSession(true, "The webcam request could not be sent.");
        }
        return;
      }
      const recovering = mode === "recover";
      const preview = mode === "preview";
      const retainedPreview =
        mode === "initial" && phase === "preview" && privatePreviewRef.current
          ? streamRef.current
          : null;
      if (
        !supportedTransport ||
        phase !== (recovering ? "recovering" : retainedPreview ? "preview" : "idle") ||
        (retainedPreview && (!previewReady || selectedCameraId !== activeCameraIdRef.current)) ||
        acquiringReplacementGenerationRef.current !== null ||
        (recovering && !resumeRef.current) ||
        acquiringGenerationRef.current !== null ||
        permissionLoadingRef.current ||
        microphoneCaptureRef.current !== null ||
        (recovering && cameraRefreshRef.current !== null) ||
        operationIdRef.current !== null ||
        state !== "paired" ||
        pageHiddenRef.current ||
        document.visibilityState !== "visible" ||
        !capability.canUse ||
        !capabilityConfirmed ||
        !selectedCameraId ||
        !activePc.hostIdentityPublicKey
      ) {
        return;
      }
      if (recovering && !preferredCameraAvailable) {
        releaseLocal(false, "The selected camera is unavailable. Choose a camera, then tap Start.");
        return;
      }
      if (!preview && typeof RTCPeerConnection === "undefined") {
        releaseLocal(false, "This browser does not provide WebRTC video.");
        return;
      }
      if (recovering) {
        resumeRef.current = false;
        recoveryAttemptRef.current += 1;
        if (foregroundRecoveryRef.current === "pending") {
          foregroundRecoveryRef.current = "attempted";
        }
      }
      setSelectedCameraId(selectedCameraId);
      privatePreviewRef.current = preview;
      setPreviewReady(false);
      const generation = ++generationRef.current;
      acquiringGenerationRef.current = generation;
      const capture = new AbortController();
      initialCaptureRef.current = capture;
      const captureDeadline = scheduleCameraDeadline(capture);
      setPhase("connecting");
      setStatus(preview ? "Opening private preview…" : "Opening the selected camera…");
      try {
        const includeMicrophone =
          !preview &&
          useMicrophone &&
          microphonePermissionGranted &&
          capability.microphoneAvailable &&
          !recoverVideoOnlyRef.current;
        const opened = retainedPreview
          ? await startFromPreview(
              retainedPreview,
              selectedCameraId,
              includeMicrophone,
              capture.signal,
              cap720 ? 720 : 1080,
            )
          : await openSelectedCamera(includeMicrophone, generation, capture.signal);
        if (generationRef.current !== generation || acquiringGenerationRef.current !== generation) {
          if (!retainedPreview) {
            opened.stream.getTracks().forEach((track) => track.stop());
          }
          return;
        }
        if (opened.microphoneFallback) {
          setUseMicrophone(false);
          setMicrophonePermissionGranted(false);
        }
        streamRef.current = opened.stream;
        if (preview) {
          opened.settings = await verifyCameraFrames(
            opened.stream,
            selectedCameraId,
            capture.signal,
            cap720 ? 720 : 1080,
          );
          if (generationRef.current !== generation) {
            return;
          }
        }
        acquiringGenerationRef.current = null;
        activeCameraIdRef.current = selectedCameraId;
        setMicrophoneActive(opened.useMicrophone);
        watchActiveVideo(opened.stream, generation);
        const audioTrack = opened.stream.getAudioTracks()[0];
        if (audioTrack) {
          const audioWatch = new AbortController();
          audioWatchRef.current = audioWatch;
          audioTrack.enabled = !microphoneMutedRef.current;
          setMicrophoneMuted(microphoneMutedRef.current);
          const updateMicrophone = () => {
            if (
              generationRef.current === generation &&
              streamRef.current?.getAudioTracks()[0] === audioTrack
            ) {
              setMicrophonePaused(audioTrack.muted);
            }
          };
          audioTrack.addEventListener("mute", updateMicrophone, { signal: audioWatch.signal });
          audioTrack.addEventListener("unmute", updateMicrophone, { signal: audioWatch.signal });
          updateMicrophone();
          audioTrack.addEventListener(
            "ended",
            () => {
              if (
                generationRef.current === generation &&
                streamRef.current?.getAudioTracks()[0] === audioTrack
              ) {
                recoverWithoutMicrophone(true, "The phone microphone stopped. Restoring video…");
              }
            },
            { once: true, signal: audioWatch.signal },
          );
        }
        if (videoRef.current) {
          videoRef.current.srcObject = opened.stream;
          requestPreviewPlayback();
          if (generationRef.current !== generation || streamRef.current !== opened.stream) {
            if (streamRef.current === opened.stream) {
              opened.stream.getTracks().forEach((track) => track.stop());
              streamRef.current = null;
            }
            return;
          }
        }
        if (preview) {
          setCapture(readCaptureQuality(opened.settings));
          setPhase("preview");
          setPreviewReady(true);
          setStatus(previewStatus);
        } else {
          mediaDiagnostics("Phone webcam").begin(recovering ? "retry" : "start");
          requestSession(opened);
        }
      } catch (error) {
        if (generationRef.current === generation) {
          const cameraFailure = error instanceof DOMException ? error.name : undefined;
          const denied = cameraFailure === "NotAllowedError" || cameraFailure === "SecurityError";
          const message = denied
            ? "Camera access was not allowed."
            : cameraFailure === "TimeoutError"
              ? "The camera did not start in time. Tap Start to try again."
              : "The selected camera could not be started.";
          if (denied) {
            setPermissionGranted(false);
            setCameras([]);
            setUseMicrophone(false);
            setMicrophonePermissionGranted(false);
          }
          if (recovering && !denied && cameraFailure !== "TimeoutError") {
            recoverSession(true, message);
          } else {
            releaseLocal(true, message);
          }
        }
      } finally {
        window.clearTimeout(captureDeadline);
        if (initialCaptureRef.current === capture) {
          initialCaptureRef.current = null;
        }
      }
    },
    [
      activePc.hostIdentityPublicKey,
      activePc.transportMode,
      capability.canUse,
      capabilityConfirmed,
      capability.microphoneAvailable,
      microphonePermissionGranted,
      openSelectedCamera,
      phase,
      previewReady,
      cap720,
      setCapture,
      preferredCameraAvailable,
      recoverSession,
      recoverWithoutMicrophone,
      requestPreviewPlayback,
      releaseLocal,
      selectedCameraId,
      requestSession,
      retirePeer,
      state,
      supportedTransport,
      useMicrophone,
      watchActiveVideo,
    ],
  );
  useEffect(() => {
    startRef.current = (mode) => {
      void start(mode);
    };
  }, [start]);

  const scheduleResume = useCallback(() => {
    if (
      !resumeRef.current ||
      releasePausedTrackRef.current ||
      state !== "paired" ||
      !capability.canUse ||
      !capabilityConfirmed ||
      !supportedTransport ||
      !selectedCameraId ||
      !activePc.hostIdentityPublicKey ||
      cameraRefreshRef.current !== null ||
      pageHiddenRef.current ||
      document.visibilityState !== "visible" ||
      restartTimerRef.current !== undefined
    ) {
      return;
    }
    restartTimerRef.current = window.setTimeout(() => {
      restartTimerRef.current = undefined;
      startRef.current("recover");
    }, recoveryDelaysMs[recoveryAttemptRef.current]);
  }, [
    activePc.hostIdentityPublicKey,
    capability.canUse,
    capabilityConfirmed,
    selectedCameraId,
    state,
    supportedTransport,
  ]);

  useEffect(() => {
    scheduleResumeRef.current = scheduleResume;
    scheduleResume();
  }, [scheduleResume]);

  const beginStats = useCallback(
    (peer: RTCPeerConnection, signal: AbortSignal) => {
      window.clearInterval(statsTimerRef.current);
      statsGenerationRef.current += 1;
      lastStatsRef.current = null;
      stalledStatsSamplesRef.current = 0;
      const readStats = createMediaStatsReader(signal);
      let pollPending = false;
      let useSenderStats = false;
      let lastReportTimestamp: number | undefined;
      let lastReportGeneration = statsGenerationRef.current;
      statsTimerRef.current = window.setInterval(() => {
        void (async () => {
          if (
            pollPending ||
            peerRef.current !== peer ||
            peer.connectionState !== "connected" ||
            acquiringReplacementGenerationRef.current !== null
          ) {
            return;
          }
          const sender = senderRef.current;
          const track = streamRef.current?.getVideoTracks()[0];
          if (!track || track.muted || isEndedTrack(track)) {
            lastStatsRef.current = null;
            stalledStatsSamplesRef.current = 0;
            return;
          }
          if (!progress.current.shouldPoll(performance.now(), lastStatsRef.current?.observedAt)) {
            return;
          }
          const statsGeneration = statsGenerationRef.current;
          const ownsStats = () =>
            peerRef.current === peer &&
            peer.connectionState === "connected" &&
            senderRef.current === sender &&
            acquiringReplacementGenerationRef.current === null &&
            streamRef.current?.getVideoTracks()[0] === track &&
            !track.muted &&
            !isEndedTrack(track) &&
            statsGenerationRef.current === statsGeneration;
          const clearStaleSample = () => {
            const previous = lastStatsRef.current;
            if (
              ownsStats() &&
              previous &&
              performance.now() - previous.observedAt >= statsResponseTimeoutMs
            ) {
              clearEncodedQuality();
            }
          };
          pollPending = true;
          const switchSource = () => {
            useSenderStats = !useSenderStats && typeof sender?.getStats === "function";
          };
          // Expire the display before replacing the native read. A slow query
          // that settles during the grace period still leaves the polls serial.
          const startedAt = performance.now();
          const expire = () => {
            if (!ownsStats()) {
              return;
            }
            clearEncodedQuality();
            if (mixedPeerRef.current === peer) {
              directSampleRef.current = -Infinity;
              setMediaPath("unknown");
            }
          };
          const staleTimer = window.setTimeout(expire, statsResponseTimeoutMs);
          let report: RTCStatsReport | null;
          try {
            report = await readStats(
              () =>
                mixedPeerRef.current === peer && !useSenderStats
                  ? peer.getStats()
                  : useSenderStats && sender
                    ? sender.getStats()
                    : peer.getStats(track),
              6_000,
            );
          } catch {
            // A browser may reject track selection even on a healthy peer.
            // Try the other source on the next tick without overlapping polls.
            if (ownsStats()) {
              switchSource();
            }
            clearStaleSample();
            return;
          } finally {
            window.clearTimeout(staleTimer);
            pollPending = false;
          }
          if (!ownsStats()) {
            return;
          }
          if (!report) {
            // A hung track query need not prevent sampling the video sender.
            switchSource();
            expire();
            return;
          }
          if (performance.now() - startedAt >= statsResponseTimeoutMs) {
            expire();
            return;
          }
          const path = selectedMediaPath(report);
          mediaDiagnostics("Phone webcam").sample(path, performance.now());
          if (mixedPeerRef.current === peer) {
            directSampleRef.current = path === "direct" ? performance.now() : -Infinity;
            setMediaPath(path);
          }
          const outbound = readOutboundVideoReport(report);
          if (!outbound) {
            clearStaleSample();
            return;
          }
          const now = performance.now();
          const previous = lastStatsRef.current;
          const sampledAt = outbound.timestamp;
          if (
            lastReportGeneration === statsGeneration &&
            sampledAt !== undefined &&
            sampledAt === lastReportTimestamp
          ) {
            clearStaleSample();
            return;
          }
          lastReportTimestamp = sampledAt;
          lastReportGeneration = statsGeneration;
          const frames = outbound.framesEncoded;
          const previousFrames = previous?.framesEncoded;
          const countersReset =
            previous !== null &&
            (outbound.bytesSent < previous.bytes ||
              (sampledAt !== undefined &&
                previous.sampledAt !== undefined &&
                sampledAt < previous.sampledAt) ||
              (frames !== undefined && previousFrames !== undefined && frames < previousFrames));
          const elapsed =
            sampledAt !== undefined && previous?.sampledAt !== undefined
              ? sampledAt - previous.sampledAt
              : now - (previous?.observedAt ?? now);
          const bitrateMbps =
            previous && !countersReset && elapsed > 0
              ? ((outbound.bytesSent - previous.bytes) * 8) / (elapsed * 1000)
              : undefined;
          const videoAdvanced =
            previous !== null &&
            !countersReset &&
            outbound.bytesSent > previous.bytes &&
            (frames === undefined || previousFrames === undefined || frames > previousFrames);
          // A PLI can make a frozen source encode one cached keyframe. Wait
          // for the next sample before retiring the preceding stall evidence.
          const keys = outbound.keyFramesEncoded;
          const previousKeys = previous?.keyFramesEncoded;
          const singleKeyFrame =
            frames !== undefined &&
            previousFrames !== undefined &&
            frames === previousFrames + 1 &&
            keys !== undefined &&
            previousKeys !== undefined &&
            keys === previousKeys + 1;
          const receiving = receiptsRequestedRef.current && progress.current.recent(now);
          if (
            !receiptsRequestedRef.current &&
            progress.current.encoded(now, videoAdvanced && !singleKeyFrame && frames !== undefined)
          ) {
            recoveryAttemptRef.current = 0;
          }
          if (!previous || countersReset || receiving) {
            stalledStatsSamplesRef.current = 0;
          } else if (!videoAdvanced) {
            stalledStatsSamplesRef.current += 1;
          } else if (!singleKeyFrame) {
            attemptedStallRefreshRef.current = false;
            stalledStatsSamplesRef.current = 0;
          }
          lastStatsRef.current = {
            bytes: outbound.bytesSent,
            ...(frames === undefined ? {} : { framesEncoded: frames }),
            ...(keys === undefined ? {} : { keyFramesEncoded: keys }),
            ...(sampledAt === undefined ? {} : { sampledAt }),
            observedAt: now,
          };
          const dimensions =
            outbound.frameWidth !== undefined && outbound.frameHeight !== undefined
              ? { width: outbound.frameWidth, height: outbound.frameHeight }
              : {};
          updateEncoded({
            ...dimensions,
            ...(outbound.framesPerSecond === undefined ? {} : { fps: outbound.framesPerSecond }),
            bitrateMbps: validStat(bitrateMbps) ? bitrateMbps : undefined,
          });
          if (
            stalledStatsSamplesRef.current >= stalledStatsSampleLimit &&
            now >= stalledRecoveryAfterRef.current &&
            acquiringReplacementGenerationRef.current === null
          ) {
            const deviceId = activeCameraIdRef.current;
            if (!deviceId || attemptedStallRefreshRef.current) {
              recoverSession(true, "Webcam video stopped advancing.");
            } else {
              attemptedStallRefreshRef.current = true;
              stalledStatsSamplesRef.current = 0;
              stalledRecoveryAfterRef.current = now + stalledRecoveryCooldownMs;
              void changeCameraRef.current(deviceId, "stalled");
            }
          }
        })();
      }, 1000);
    },
    [clearEncodedQuality, progress, recoverSession, updateEncoded],
  );

  const scheduleCredentialRenewal = useCallback(
    (requestedAt: number, expiresAt?: string | null, relayCheckedAt?: string | null) => {
      window.clearTimeout(renewalTimerRef.current);
      if (!expiresAt || activePc.transportMode !== "relay") {
        return;
      }
      const deadline = credentialDeadline(requestedAt, expiresAt, relayCheckedAt);
      if (deadline === null) {
        return;
      }
      const operationId = operationIdRef.current;
      const peer = peerRef.current;
      const setup = peerSetupRef.current;
      if (peer && setup && mixedPeerRef.current === peer) {
        guardTurnExpiry(peer, deadline, setup.signal, () => {
          if (peerRef.current === peer && operationId === operationIdRef.current) {
            startRef.current("renew");
          }
        });
      }
      const renew = () => {
        if (!operationId || operationId !== operationIdRef.current) {
          return;
        }
        if (
          peerRef.current?.connectionState === "connected" &&
          performance.now() - directSampleRef.current < 4_000
        ) {
          if (performance.now() >= deadline) {
            return;
          }
          renewalTimerRef.current = window.setTimeout(renew, 2_000);
          return;
        }
        startRef.current("renew");
      };
      renewalTimerRef.current = window.setTimeout(
        renew,
        Math.max(0, deadline - performance.now() - 60_000),
      );
    },
    [activePc.transportMode],
  );

  const acceptOffer = useCallback(
    async (message: Extract<PhoneWebcamServerMessage, { type: "phone.webcam.start.result" }>) => {
      const pending = pendingRef.current;
      if (pending?.operationId !== message.operationId || peerRef.current) {
        return;
      }
      window.clearTimeout(startResponseTimerRef.current);
      startResponseTimerRef.current = undefined;
      const generation = generationRef.current;
      const isCurrent = () =>
        generationRef.current === generation && operationIdRef.current === message.operationId;
      if (!message.succeeded) {
        if (message.code === "microphone-unavailable" && pending.useMicrophone) {
          recoverWithoutMicrophone(false, message.message);
        } else if (
          message.code &&
          recoverableStartCodes.has(message.code) &&
          (message.code !== "busy" || recoveryAttemptRef.current > 0)
        ) {
          recoverSession(false, message.message);
        } else {
          releaseLocal(false, message.message);
        }
        return;
      }
      if (!message.offerSdp || !message.hostSignature || !activePc.hostIdentityPublicKey) {
        releaseLocal(true, message.message);
        return;
      }
      if (!hasExpectedPhoneWebcamMedia(message.offerSdp, pending.useMicrophone, "recvonly")) {
        releaseLocal(true, "The PC offered unexpected Phone webcam media.");
        return;
      }
      const offerSdp = message.offerSdp;
      const offerHash = hashSessionDescription(offerSdp);
      const hostTranscript = `VolturaAir phone-webcam:offer:v2:${clientId}:${message.operationId}:${offerHash}`;
      if (
        !verifyHostSessionSignature(
          activePc.hostIdentityPublicKey,
          message.hostSignature,
          hostTranscript,
        )
      ) {
        releaseLocal(true, "The PC identity signature was invalid. Camera video was stopped.");
        return;
      }
      const relayMode = activePc.transportMode === "relay";
      const policy = offerPolicy(message.offerSdp);
      if (!policy || (relayMode && policy !== "direct" && !message.iceServers?.length)) {
        recoverSession(true, "Relay credentials are temporarily unavailable.");
        return;
      }
      let peer: RTCPeerConnection;
      try {
        peer = new RTCPeerConnection({
          ...iceConfiguration(relayMode, policy, message.iceServers),
          bundlePolicy: "max-bundle",
          rtcpMuxPolicy: "require",
        });
      } catch {
        releaseLocal(true, "This browser could not create the encrypted webcam connection.");
        return;
      }
      peerRef.current = peer;
      if (policy !== "relay") {
        mixedPeerRef.current = peer;
        setMediaPath("unknown");
      }
      const setup = new AbortController();
      peerSetupRef.current = setup;
      startResponseTimerRef.current = window.setTimeout(() => {
        if (isCurrent() && peerRef.current === peer) {
          recoverSession(true, "The encrypted webcam connection timed out.");
        }
      }, peerSetupTimeoutMs);
      let negotiationStage = "applying the PC media offer";
      let answerSent = false;
      const onConnectionStateChange = () => {
        if (peerRef.current !== peer) {
          return;
        }
        if (peer.connectionState === "connected") {
          if (!answerSent) {
            return;
          }
          foregroundRecoveryRef.current = null;
          window.clearTimeout(startResponseTimerRef.current);
          startResponseTimerRef.current = undefined;
          window.clearTimeout(disconnectedTimerRef.current);
          disconnectedTimerRef.current = undefined;
          setPhase("streaming");
          setStatus(
            relayMode
              ? policy === "relay"
                ? "Streaming through Relay"
                : "Streaming"
              : "Streaming through Enhanced Direct",
          );
          if (statsTimerRef.current === undefined) {
            beginStats(peer, setup.signal);
          }
        } else if (peer.connectionState === "disconnected") {
          directSampleRef.current = -Infinity;
          if (mixedPeerRef.current === peer) {
            setMediaPath("unknown");
          }
          if (disconnectedTimerRef.current !== undefined) {
            return;
          }
          statsGenerationRef.current += 1;
          clearEncodedQuality();
          clearReceived();
          setPhase("interrupted");
          setStatus("Webcam video interrupted. Reconnecting…");
          disconnectedTimerRef.current = window.setTimeout(() => {
            disconnectedTimerRef.current = undefined;
            if (peerRef.current === peer && peer.connectionState !== "connected") {
              recoverSession(true, "Webcam video connection was lost.");
            }
          }, disconnectedRecoveryMs);
        } else if (peer.connectionState === "failed" || peer.connectionState === "closed") {
          recoverSession(true, "Webcam video connection was lost.");
        }
      };
      peer.addEventListener("connectionstatechange", onConnectionStateChange);
      try {
        await runWebRtcSetupStep(setup.signal, () =>
          peer.setRemoteDescription({ type: "offer", sdp: offerSdp }),
        );
        if (!isCurrent()) {
          return;
        }
        negotiationStage = "attaching the camera";
        const transceiver = peer
          .getTransceivers()
          .find((candidate) => candidate.receiver.track.kind === "video");
        if (!transceiver) {
          throw new Error("Missing video transceiver.");
        }
        transceiver.direction = "sendonly";
        const track = pending.stream.getVideoTracks()[0];
        if (!track || isEndedTrack(track)) {
          throw new Error("Missing camera track.");
        }
        await runWebRtcSetupStep(setup.signal, () => transceiver.sender.replaceTrack(track));
        if (!isCurrent()) {
          return;
        }
        if (pending.useMicrophone) {
          negotiationStage = "attaching the microphone";
          const audioTransceiver = peer
            .getTransceivers()
            .find((candidate) => candidate.receiver.track.kind === "audio");
          const audioTrack = pending.stream.getAudioTracks()[0];
          if (!audioTransceiver || !audioTrack) {
            throw new Error("Missing audio transceiver or microphone track.");
          }
          const audioSender = peer.addTrack(audioTrack, pending.stream);
          if (audioSender !== audioTransceiver.sender) {
            throw new Error("The microphone did not reuse the offered audio section.");
          }
        }
        negotiationStage = "creating the encrypted media answer";
        const answer = await runWebRtcSetupStep(setup.signal, () => peer.createAnswer());
        if (!isCurrent()) {
          return;
        }
        await runWebRtcSetupStep(setup.signal, () => peer.setLocalDescription(answer));
        if (!isCurrent()) {
          return;
        }
        negotiationStage = "configuring the camera stream";
        senderRef.current = transceiver.sender;
        const maximumBitrate = relayMode
          ? message.relayQuality === "DataSaver"
            ? 2_000_000
            : message.relayQuality === "Standard"
              ? 4_000_000
              : 8_000_000
          : 12_000_000;
        await configureCameraSender(
          transceiver.sender,
          Math.min(message.maximumBitrate ?? maximumBitrate, maximumBitrate),
          setup.signal,
        );
        if (!isCurrent()) {
          return;
        }
        negotiationStage = "gathering the connection route";
        // Video and optional audio share one bundled transport. A Relay route can
        // be ready while the browser is still trying other TURN endpoints.
        await waitForIceGathering(
          peer,
          relayMode,
          setup.signal,
          relayMode && policy === "relay"
            ? () => hasOnlyRelayCandidates(peer.localDescription?.sdp ?? "")
            : mediaSnapshotReady(peer, policy),
          policy,
        );
        if (!isCurrent()) {
          return;
        }
        negotiationStage = "validating the media answer";
        const answerSdp = mediaAnswer(peer.localDescription?.sdp ?? "", policy);
        if (
          !answerSdp ||
          answerSdp.length > 32 * 1024 ||
          !hasExpectedPhoneWebcamMedia(answerSdp, pending.useMicrophone, "sendonly")
        ) {
          throw new Error("Invalid Phone webcam answer.");
        }
        if (relayMode && policy === "relay" && !hasOnlyRelayCandidates(answerSdp)) {
          if (!/^a=candidate:/mu.test(answerSdp)) {
            recoverSession(true, "The browser could not find a Relay route for webcam video.");
            return;
          }
          throw new Error("Relay-only candidates required.");
        }
        const answerHash = hashSessionDescription(answerSdp);
        const answerTranscript = `VolturaAir phone-webcam:answer:v2:${clientId}:${message.operationId}:${offerHash}:${answerHash}`;
        const signature = signClientPayload(clientId, activePc.id, answerTranscript);
        if (!signature) {
          throw new Error("Reconnect key unavailable.");
        }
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
          type: "phone.webcam.answer",
          operationId: message.operationId,
          answerSdp,
          clientSignature: signature,
        });
        if (sent === false) {
          recoverSession(true, "The webcam answer could not be sent.");
          return;
        }
        if (!isCurrent()) {
          return;
        }
        answerSent = true;
        pendingRef.current = null;
        scheduleCredentialRenewal(
          pending.requestedAt,
          message.turnExpiresAt,
          message.relayUsageCheckedAt,
        );
        setStatus(
          pending.useMicrophone
            ? "Connecting encrypted webcam video and audio…"
            : "Connecting encrypted webcam video…",
        );
        if (peer.connectionState === "connected") {
          onConnectionStateChange();
        }
      } catch (error) {
        if (isCurrent()) {
          if (error instanceof IceGatheringTimeoutError) {
            recoverSession(true, "The browser timed out finding a route for webcam video.");
          } else {
            releaseLocal(true, describeNegotiationFailure(negotiationStage, error));
          }
        }
      }
    },
    [
      activePc.hostIdentityPublicKey,
      activePc.id,
      activePc.transportMode,
      beginStats,
      clearEncodedQuality,
      clientId,
      recoverSession,
      recoverWithoutMicrophone,
      releaseLocal,
      scheduleCredentialRenewal,
      clearReceived,
      send,
    ],
  );

  const handleResult = useCallback(
    (message: PhoneWebcamServerMessage) => {
      if (message.type === "phone.webcam.received") {
        if (
          !receiptsRequestedRef.current ||
          message.operationId !== operationIdRef.current ||
          peerRef.current?.connectionState !== "connected" ||
          acquiringReplacementGenerationRef.current !== null
        ) {
          return;
        }
        if (!message.stalled) {
          mediaDiagnostics("Phone webcam").firstPicture();
        }
        const now = performance.now();
        const rate =
          message.stalled || streamRef.current?.getVideoTracks()[0]?.muted ? 0 : (message.fps ?? 0);
        if (progress.current.received(now, rate)) {
          recoveryAttemptRef.current = 0;
        }
        if (progress.current.recent(now)) {
          stalledStatsSamplesRef.current = 0;
          attemptedStallRefreshRef.current = false;
        }
        const previous = lastStatsRef.current;
        const deviceId = activeCameraIdRef.current;
        const target = noteReceived(
          message,
          !cap720 &&
            previous !== null &&
            now - previous.observedAt <= 2_500 &&
            stalledStatsSamplesRef.current === 0 &&
            !streamRef.current?.getVideoTracks()[0]?.muted,
        );
        if (deviceId && target) {
          void changeCameraRef.current(deviceId, target);
        }
        return;
      }
      if (message.type === "phone.webcam.start.result") {
        void acceptOffer(message);
        return;
      }
      if (
        message.type === "phone.webcam.answer.result" &&
        message.operationId === operationIdRef.current
      ) {
        if (!message.succeeded) {
          if (
            message.code === "microphone-unavailable" &&
            streamRef.current?.getAudioTracks().length
          ) {
            recoverWithoutMicrophone(true, message.message);
          } else if (message.code === "offer-expired") {
            recoverSession(true, message.message);
          } else {
            releaseLocal(true, message.message);
          }
        }
        return;
      }
      if (message.type === "phone.webcam.ended") {
        if (message.operationId !== operationIdRef.current) {
          if (!recoveringOperationIdsRef.current.has(message.operationId)) {
            return;
          }
          if (recoveryVetoReasons.has(message.reason)) {
            releaseLocal(true, message.message);
          } else if (
            message.reason === "audio-failed" &&
            useMicrophone &&
            !recoverVideoOnlyRef.current &&
            (resumeRef.current ||
              (recoveryAttemptRef.current > 0 && peerRef.current?.connectionState !== "connected"))
          ) {
            // Peer loss can reach the phone before the host reports why it ended.
            recoverWithoutMicrophone(true, pcMicrophoneStopped);
          }
          return;
        }
        if (message.reason === "audio-failed") {
          recoverWithoutMicrophone(false, pcMicrophoneStopped);
        } else if (recoverableEndReasons.has(message.reason)) {
          recoverSession(false, message.message);
        } else {
          releaseLocal(false, message.message);
        }
      }
    },
    [
      acceptOffer,
      recoverSession,
      recoverWithoutMicrophone,
      releaseLocal,
      useMicrophone,
      cap720,
      noteReceived,
      progress,
    ],
  );

  useEffect(() => subscribePhoneWebcamResults(handleResult), [handleResult]);

  const changeCamera = useCallback(
    async (deviceId: string, reason: CameraChangeReason = "selection") => {
      if (reason === "selection") {
        window.clearTimeout(orientationTimerRef.current);
      } else if (
        acquiringReplacementGenerationRef.current !== null ||
        streamRef.current?.getVideoTracks()[0]?.muted
      ) {
        return;
      }
      const sender = senderRef.current;
      const peerSignal = peerSetupRef.current?.signal;
      const preview = phase === "preview" && privatePreviewRef.current;
      if (!preview && (!sender || !peerSignal || phase !== "streaming")) {
        setSelectedCameraId(deviceId);
        return;
      }
      if (preview) {
        setPreviewReady(false);
      }
      auto.current.resetEvidence();
      const automatic = typeof reason === "number";
      const limit = automatic
        ? reason
        : cap720
          ? 720
          : reason === "selection"
            ? 1080
            : auto.current.limit;
      const previousCameraId = activeCameraIdRef.current ?? selectedCameraId;
      setSelectedCameraId(deviceId);
      setStatus(
        automatic
          ? reason === 720
            ? "Adjusting video to 720p…"
            : "Checking higher video quality…"
          : reason === "orientation"
            ? "Refreshing camera after rotation…"
            : reason === "stalled"
              ? "Restoring camera video…"
              : "Switching camera…",
      );
      const generation = generationRef.current;
      const replacementGeneration = ++replacementGenerationRef.current;
      acquiringReplacementGenerationRef.current = replacementGeneration;
      replacementCaptureRef.current?.abort();
      const capture = new AbortController();
      replacementCaptureRef.current = capture;
      const captureDeadline = scheduleCameraDeadline(capture);
      const previousReplacement = replacementRef.current;
      replacementRef.current = null;
      if (previousReplacement && !previousReplacement.updatingSender) {
        previousReplacement.stop();
      }
      const hasCurrentSender = () =>
        generationRef.current === generation && senderRef.current === sender;
      const ownsReplacement = () =>
        replacementGenerationRef.current === replacementGeneration && hasCurrentSender();
      const serializeSenderUpdate = (update: () => Promise<void>) => {
        const completion = senderUpdateTailRef.current.then(update);
        senderUpdateTailRef.current = completion.catch(() => undefined);
        return completion;
      };
      const updateSender = async (track: MediaStreamTrack | null) => {
        if (preview) {
          return;
        }
        if (!peerSignal || !sender) {
          throw new Error("The video sender stopped.");
        }
        const deadline = window.setTimeout(() => {
          if (hasCurrentSender()) {
            recoverSession(true, "The camera switch timed out.");
          }
        }, senderUpdateTimeoutMs);
        try {
          await runWebRtcSetupStep(peerSignal, () => sender.replaceTrack(track));
        } finally {
          window.clearTimeout(deadline);
        }
      };
      let replacement: MediaStream | null = null;
      let ownedReplacement: PendingReplacement | null = null;
      let committed = false;
      try {
        const constraints: MediaStreamConstraints = {
          audio: false,
          video: cameraConstraints(deviceId, limit),
        };
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (!ownsReplacement()) {
            return;
          }
          try {
            replacement = await openCameraCapture(capture.signal, constraints);
            break;
          } catch (error) {
            const denied =
              error instanceof DOMException &&
              (error.name === "NotAllowedError" || error.name === "SecurityError");
            if (
              !ownsReplacement() ||
              capture.signal.aborted ||
              denied ||
              automatic ||
              attempt === 1
            ) {
              throw error;
            }
            const requiresExclusiveCapture =
              error instanceof DOMException &&
              (error.name === "NotReadableError" || error.name === "AbortError");
            if (requiresExclusiveCapture) {
              await serializeSenderUpdate(async () => {
                if (!ownsReplacement() || capture.signal.aborted) {
                  return;
                }
                const activeStream = streamRef.current;
                const previousVideoWasReleased = activeVideoLossRef.current === "released";
                activeVideoLossRef.current = "released";
                setCapture({});
                clearEncodedQuality();
                clearReceived();
                if (!activeStream?.getAudioTracks()[0]) {
                  streamRef.current = null;
                }
                if (videoRef.current) {
                  videoRef.current.srcObject = null;
                }
                if (!previousVideoWasReleased) {
                  activeStream?.getVideoTracks().forEach((track) => track.stop());
                }
                await updateSender(null);
              });
              if (!ownsReplacement()) {
                return;
              }
            }
            let retryTimer: number | undefined;
            try {
              await runWebRtcSetupStep(
                capture.signal,
                () =>
                  new Promise<void>((resolve) => {
                    retryTimer = window.setTimeout(resolve, 200);
                  }),
              );
            } finally {
              window.clearTimeout(retryTimer);
            }
          }
        }
        if (!replacement) {
          throw new Error("Camera replacement did not open a video stream.");
        }
        if (!ownsReplacement()) {
          return;
        }
        const stream = replacement;
        let stopped = false;
        const candidate: PendingReplacement = {
          updatingSender: false,
          stop: () => {
            if (stopped) {
              return;
            }
            stopped = true;
            stream.getTracks().forEach((track) => track.stop());
          },
        };
        ownedReplacement = candidate;
        replacementRef.current = candidate;
        const nextTrack = stream.getVideoTracks()[0];
        if (!nextTrack || isEndedTrack(nextTrack)) {
          if (activeVideoLossRef.current !== null) {
            recoverSession(true, "The active camera stopped while switching cameras.");
          } else {
            setSelectedCameraId(previousCameraId);
            setStatus("The selected camera did not provide video.");
          }
          return;
        }
        nextTrack.contentHint = "motion";
        const settings = await verifyCameraFrames(stream, deviceId, capture.signal, limit);
        await serializeSenderUpdate(async () => {
          if (!ownsReplacement()) {
            return;
          }
          capture.signal.throwIfAborted();
          window.clearTimeout(captureDeadline);
          if (isEndedTrack(nextTrack) || nextTrack.muted) {
            throw new Error("The replacement camera stopped.");
          }
          candidate.updatingSender = true;
          await updateSender(nextTrack);
          if (!hasCurrentSender()) {
            return;
          }
          const ended = isEndedTrack(nextTrack) || nextTrack.muted;
          if (!ownsReplacement() || ended) {
            try {
              const currentTrack =
                activeVideoLossRef.current === null
                  ? (streamRef.current?.getVideoTracks()[0] ?? null)
                  : null;
              await updateSender(currentTrack);
            } catch {
              if (hasCurrentSender()) {
                recoverSession(true, "The camera connection could not be restored.");
              }
            }
            if (ended) {
              throw new Error("The replacement camera stopped.");
            }
            return;
          }
          const previous = streamRef.current;
          const activeAudioTrack = previous?.getAudioTracks()[0];
          if (activeAudioTrack) {
            stream.addTrack(activeAudioTrack);
          }
          const previousVideoWasReleased = activeVideoLossRef.current === "released";
          streamRef.current = stream;
          activeCameraIdRef.current = deviceId;
          watchActiveVideo(stream, generation);
          committed = true;
          statsGenerationRef.current += 1;
          clearEncodedQuality();
          clearReceived();
          if (automatic) {
            auto.current.changed(reason, performance.now());
          }
          if (reason === "selection") {
            resetAuto();
          }
          activeVideoLossRef.current = null;
          setSelectedCameraId(deviceId);
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            requestPreviewPlayback();
          }
          if (!previousVideoWasReleased) {
            previous?.getVideoTracks().forEach((track) => track.stop());
          }
          setCapture(readCaptureQuality(settings));
          if (preview) {
            setStatus(previewStatus);
          } else if (peerRef.current?.connectionState === "connected") {
            setStatus(
              activePc.transportMode === "relay"
                ? mixedPeerRef.current
                  ? "Streaming"
                  : "Streaming through Relay"
                : "Streaming through Enhanced Direct",
            );
          }
        });
      } catch (error) {
        if (!ownsReplacement()) {
          return;
        }
        if (activeVideoLossRef.current !== null || !streamRef.current) {
          recoverSession(
            true,
            activeVideoLossRef.current === "ended"
              ? "The active camera stopped while switching cameras."
              : "The selected camera could not be opened after releasing the previous camera.",
          );
          return;
        }
        setSelectedCameraId(previousCameraId);
        setStatus(
          automatic
            ? "Continuing at the current video quality."
            : error instanceof DOMException && error.name === "TimeoutError"
              ? "The selected camera did not open in time."
              : "The selected camera could not replace the active camera.",
        );
      } finally {
        if (acquiringReplacementGenerationRef.current === replacementGeneration) {
          acquiringReplacementGenerationRef.current = null;
          if (preview && privatePreviewRef.current) {
            setPreviewReady(true);
          }
        }
        if (replacementRef.current === ownedReplacement) {
          replacementRef.current = null;
        }
        if (!committed) {
          if (ownedReplacement) {
            ownedReplacement.stop();
          } else {
            replacement?.getTracks().forEach((track) => track.stop());
          }
        }
        window.clearTimeout(captureDeadline);
        if (replacementCaptureRef.current === capture) {
          replacementCaptureRef.current = null;
        }
      }
    },
    [
      activePc.transportMode,
      cap720,
      resetAuto,
      auto,
      clearEncodedQuality,
      clearReceived,
      setCapture,
      phase,
      recoverSession,
      requestPreviewPlayback,
      selectedCameraId,
      watchActiveVideo,
    ],
  );

  useEffect(() => {
    changeCameraRef.current = changeCamera;
  }, [changeCamera]);
  useEffect(() => {
    const refreshAfterRotation = () => {
      window.clearTimeout(orientationTimerRef.current);
      orientationTimerRef.current = window.setTimeout(() => {
        const deviceId = activeCameraIdRef.current;
        if (
          deviceId &&
          peerRef.current &&
          senderRef.current &&
          !pageHiddenRef.current &&
          document.visibilityState === "visible"
        ) {
          void changeCameraRef.current(deviceId, "orientation");
        }
      }, 500);
    };
    window.addEventListener("orientationchange", refreshAfterRotation);
    screen.orientation?.addEventListener("change", refreshAfterRotation);
    return () => {
      window.removeEventListener("orientationchange", refreshAfterRotation);
      screen.orientation?.removeEventListener("change", refreshAfterRotation);
      window.clearTimeout(orientationTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const pauseForBackground = () => {
      cameraRefreshRef.current?.abort();
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = undefined;
      if (privatePreviewRef.current) {
        releaseRef.current(
          false,
          "Private preview stopped while Voltura Air is in the background.",
        );
        return;
      }
      if (
        acquiringGenerationRef.current !== null ||
        streamRef.current ||
        operationIdRef.current ||
        (resumeRef.current && foregroundRecoveryRef.current !== "pending")
      ) {
        foregroundRecoveryRef.current = "pending";
        recoveryAttemptRef.current = 0;
        releaseRef.current(true, "Camera released while Voltura Air is in the background.", true);
      } else if (permissionLoadingRef.current || microphoneCaptureRef.current) {
        releaseRef.current(true, "Camera access is paused while Voltura Air is in the background.");
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        pauseForBackground();
      } else {
        refreshCameraChoicesRef.current?.();
        scheduleResume();
      }
    };
    const onPageHide = () => {
      pageHiddenRef.current = true;
      pauseForBackground();
    };
    const onPageShow = () => {
      pageHiddenRef.current = false;
      onVisibility();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [scheduleResume]);

  useEffect(() => {
    const previous = lastConnectionRef.current;
    lastConnectionRef.current = {
      pcId: activePc.id,
      hostKey: activePc.hostIdentityPublicKey,
      epoch: connectionEpoch,
      transportMode: activePc.transportMode,
    };
    if (
      previous.pcId !== activePc.id ||
      previous.hostKey !== activePc.hostIdentityPublicKey ||
      previous.transportMode !== activePc.transportMode
    ) {
      setUseMicrophone(false);
      setMicrophonePermissionGranted(false);
      releaseLocal(false, "");
      return;
    }
    if (state === "needs-pairing" || state === "rejected") {
      if (
        operationIdRef.current ||
        privatePreviewRef.current ||
        acquiringGenerationRef.current !== null ||
        resumeRef.current ||
        permissionCaptureRef.current ||
        microphoneCaptureRef.current
      ) {
        releaseLocal(false, "Pair with the PC to use Phone webcam.");
      }
      return;
    }
    const sameConnection = state === "paired" && previous.epoch === connectionEpoch;
    if (sameConnection && capabilityConfirmed) {
      scheduleResume();
      return;
    }
    window.clearTimeout(restartTimerRef.current);
    restartTimerRef.current = undefined;
    if (acquiringGenerationRef.current !== null || streamRef.current || operationIdRef.current) {
      recoverSession(
        sameConnection,
        sameConnection
          ? "Waiting for the PC to confirm Phone webcam…"
          : "Waiting for the PC connection…",
      );
    } else if (permissionLoadingRef.current || microphoneCaptureRef.current) {
      releaseLocal(false, "");
    }
    if (state === "paired") {
      scheduleResume();
    }
  }, [
    activePc.hostIdentityPublicKey,
    activePc.id,
    activePc.transportMode,
    capability,
    capabilityConfirmed,
    connectionEpoch,
    recoverSession,
    releaseLocal,
    scheduleResume,
    state,
  ]);

  useEffect(() => {
    microphoneAvailableRef.current = capability.microphoneAvailable;
    if (
      capability.microphoneAvailable ||
      (phase !== "idle" && phase !== "preview" && phase !== "recovering")
    ) {
      return;
    }
    microphoneRequestGenerationRef.current += 1;
    microphoneCaptureRef.current?.abort();
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      setMicrophonePermissionLoading(false);
      setMicrophonePermissionGranted(false);
      setUseMicrophone(false);
    });
    return () => {
      cancelled = true;
    };
  }, [capability.microphoneAvailable, phase]);

  useEffect(() => {
    if (capability.canUse) {
      return;
    }
    if (
      resumeRef.current ||
      permissionLoadingRef.current ||
      microphoneCaptureRef.current ||
      acquiringGenerationRef.current !== null ||
      streamRef.current ||
      replacementRef.current ||
      pendingRef.current ||
      peerRef.current
    ) {
      releaseLocal(false, "");
    } else {
      setStatus("");
    }
  }, [capability, releaseLocal]);

  useEffect(
    () => () => {
      releaseRef.current(true, "Phone webcam stopped.");
    },
    [],
  );

  const toggleMicrophoneMute = useCallback(() => {
    const track = streamRef.current?.getAudioTracks()[0];
    if (!track || !microphoneActive) {
      return;
    }
    const muted = track.enabled;
    track.enabled = !muted;
    microphoneMutedRef.current = muted;
    setMicrophoneMuted(muted);
  }, [microphoneActive]);

  const stop = () => {
    setUseMicrophone(false);
    setMicrophonePermissionGranted(false);
    releaseLocal(true, "Ready to start.");
  };

  const canConfigureCapture =
    supportedTransport && capability.canUse && capabilityConfirmed && state === "paired";
  const canStart =
    canConfigureCapture &&
    permissionGranted &&
    !permissionLoading &&
    !microphonePermissionLoading &&
    selectedCameraId &&
    (phase === "idle" || (phase === "preview" && previewReady && !cameraPaused));
  const cameraAccessReady = permissionGranted && cameras.length > 0;
  const canChooseMicrophone =
    (cameraAccessReady || phase === "preview") && capability.microphoneAvailable;
  const readyStatus = !canConfigureCapture
    ? "Waiting for the PC connection…"
    : !permissionGranted
      ? initialStatus(capability)
      : !cameraAccessReady && phase === "idle"
        ? noCameraStatus
        : canChooseMicrophone && useMicrophone
          ? "Phone microphone is ready. Start when you are ready."
          : phase === "preview"
            ? previewStatus
            : chooseCameraStatus;
  const microphoneInterrupted = phase === "streaming" && microphonePaused && !microphoneMuted;
  const visibleStatus = !capability.canUse
    ? initialStatus(capability)
    : cameraPaused
      ? "Camera paused by the browser."
      : received?.stalled
        ? "Windows video stalled."
        : microphoneInterrupted
          ? "Microphone paused by the browser."
          : status || readyStatus;
  const selectedCameraMissing = !preferredCameraAvailable && phase !== "idle" && selectedCameraId;
  const expandedStatus =
    phase !== "streaming" || cameraPaused || received?.stalled === true || microphoneInterrupted;
  useLayoutEffect(() => {
    // Restore keyboard access before paint when a session update removes the focused action.
    const focused = focusedExpandedActionRef.current;
    if (!isCameraViewExpanded || !focused || (focused.isConnected && !focused.disabled)) {
      return;
    }
    focusedExpandedActionRef.current = null;
    const active = document.activeElement;
    if (active === focused || active === document.body) {
      expandButtonRef.current?.focus();
    }
  }, [canStart, isCameraViewExpanded, microphoneActive, phase]);
  const setExpandedView = (expanded: boolean) => {
    focusedExpandedActionRef.current = null;
    setMeasurementsVisible(!expanded);
    setIsCameraViewExpanded(expanded);
    expandButtonRef.current?.focus();
  };
  return (
    <section
      className={`phone-webcam-workspace${isCameraViewExpanded ? " camera-view-expanded" : ""}`}
      aria-labelledby="phone-webcam-title"
      onKeyDown={(event) => {
        if (!isCameraViewExpanded) {
          return;
        }
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          setExpandedView(false);
        }
        if (event.key === "Tab") {
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>(
            ".phone-webcam-preview button:not(:disabled)",
          );
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (event.shiftKey ? event.target === first : event.target === last) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }
      }}
    >
      <header className="phone-webcam-header">
        <button
          type="button"
          className="icon-button"
          aria-label="Back"
          inert={isCameraViewExpanded}
          onClick={() => {
            stop();
            onBack();
          }}
        >
          <ArrowLeft aria-hidden="true" />
        </button>
        <div>
          <p>Video with optional audio</p>
          <h1 id="phone-webcam-title">Phone webcam</h1>
        </div>
      </header>

      <div className="phone-webcam-preview" aria-label="Camera view">
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          aria-label="Selected phone camera view"
          onPause={resumePausedPreview}
          onResize={() => {
            const track = streamRef.current?.getVideoTracks()[0];
            if (track && !isEndedTrack(track) && activeVideoLossRef.current === null) {
              try {
                setCapture(readCaptureQuality(track.getSettings()));
              } catch {
                // Capture metadata can be briefly unavailable during rotation.
                setCapture({});
              }
            }
          }}
        />
        <button
          type="button"
          className="phone-webcam-expand"
          ref={expandButtonRef}
          aria-expanded={isCameraViewExpanded}
          aria-label={isCameraViewExpanded ? "Restore camera view" : "Expand camera view"}
          title={isCameraViewExpanded ? "Restore camera view" : "Expand camera view"}
          onClick={() => {
            setExpandedView(!isCameraViewExpanded);
          }}
        >
          {isCameraViewExpanded ? (
            <Minimize2 aria-hidden="true" />
          ) : (
            <Maximize2 aria-hidden="true" />
          )}
        </button>
        {(phase === "streaming" || phase === "preview") && (
          <>
            {showGrid && <PreviewGrid video={videoRef} />}
            <button
              type="button"
              className="phone-webcam-grid-toggle"
              aria-pressed={showGrid}
              title="Private framing grid"
              aria-label="Private framing grid"
              onFocus={(event) => {
                if (isCameraViewExpanded) {
                  focusedExpandedActionRef.current = event.currentTarget;
                }
              }}
              onBlur={(event) => {
                if (event.relatedTarget) {
                  focusedExpandedActionRef.current = null;
                }
              }}
              onClick={() => setShowGrid((enabled) => !enabled)}
            >
              <Grid3X3 aria-hidden="true" />
            </button>
          </>
        )}
        {phase === "idle" && !isCameraViewExpanded && (
          <div className="phone-webcam-placeholder">
            <Camera aria-hidden="true" />
            <span>Preview privately or start your webcam</span>
          </div>
        )}
        {isCameraViewExpanded && (
          <div className="phone-webcam-preview-status">
            {expandedStatus && (
              <span className="phone-webcam-preview-status-text" role="status">
                {(phase === "recovering" || phase === "interrupted") && (
                  <strong>Reconnecting</strong>
                )}
                <span>{visibleStatus}</span>
              </span>
            )}
            <div
              className="phone-webcam-preview-actions"
              onFocus={(event) => {
                if (event.target instanceof HTMLButtonElement) {
                  focusedExpandedActionRef.current = event.target;
                }
              }}
              onBlur={(event) => {
                if (event.relatedTarget) {
                  focusedExpandedActionRef.current = null;
                }
              }}
            >
              {microphoneActive && (
                <MicrophoneMuteButton muted={microphoneMuted} onClick={toggleMicrophoneMute} />
              )}
              {(phase === "idle" || phase === "preview") && (
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() => {
                    expandButtonRef.current?.focus();
                    void start();
                  }}
                >
                  Start
                </button>
              )}
              {phase !== "idle" && (
                <button
                  type="button"
                  onClick={() => {
                    expandButtonRef.current?.focus();
                    stop();
                  }}
                >
                  Stop
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div
        className="phone-webcam-controls"
        inert={isCameraViewExpanded}
        aria-hidden={isCameraViewExpanded}
      >
        {!cameraAccessReady && phase === "idle" && (
          <button
            type="button"
            className="primary-button"
            disabled={permissionLoading || microphonePermissionLoading || !canConfigureCapture}
            onClick={() => {
              void loadCameras();
            }}
          >
            {permissionLoading ? "Opening camera…" : "Allow camera access"}
          </button>
        )}
        {cameraAccessReady && (
          <div className="phone-webcam-settings">
            <label>
              Camera
              <select
                value={selectedCameraId}
                disabled={phase !== "idle" && phase !== "streaming" && phase !== "preview"}
                onChange={(event) => {
                  void changeCamera(event.target.value);
                }}
              >
                {selectedCameraMissing && (
                  <option value={selectedCameraId} disabled>
                    Selected camera unavailable
                  </option>
                )}
                {cameras.map((camera) => (
                  <option key={camera.deviceId} value={camera.deviceId}>
                    {camera.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quality
              <select
                value={cap720 ? "720" : "auto"}
                disabled={phase !== "idle"}
                onChange={(event) => setCap720(event.target.value === "720")}
              >
                <option value="auto">Auto ≤1080p</option>
                <option value="720">720p cap</option>
              </select>
            </label>
          </div>
        )}
        {(canChooseMicrophone || microphoneActive) && (
          <div className="phone-webcam-microphone">
            {canChooseMicrophone && (
              <label>
                <input
                  type="checkbox"
                  checked={useMicrophone}
                  disabled={
                    (phase !== "idle" && phase !== "preview") ||
                    permissionLoading ||
                    microphonePermissionLoading ||
                    !canConfigureCapture
                  }
                  onChange={(event) => {
                    void requestMicrophone(event.target.checked);
                  }}
                />
                {microphonePermissionLoading ? "Opening microphone…" : "Use microphone"}
              </label>
            )}
            {microphoneActive && phase !== "idle" && (
              <MicrophoneMuteButton muted={microphoneMuted} onClick={toggleMicrophoneMute} />
            )}
          </div>
        )}
        <div className="phone-webcam-actions">
          {cameraAccessReady && phase === "idle" && (
            <button type="button" disabled={!canStart} onClick={() => void start("preview")}>
              Preview
            </button>
          )}
          <button
            type="button"
            className="primary-button"
            disabled={!canStart}
            onClick={() => {
              void start();
            }}
          >
            <Camera aria-hidden="true" />
            Start
          </button>
          {(!cameraAccessReady || phase !== "idle") && (
            <button type="button" disabled={phase === "idle"} onClick={stop}>
              <CameraOff aria-hidden="true" />
              Stop
            </button>
          )}
        </div>
      </div>

      <div
        className="phone-webcam-status"
        role="status"
        aria-atomic="false"
        aria-hidden={isCameraViewExpanded}
      >
        <strong>
          {phase === "streaming"
            ? received?.stalled
              ? "Interrupted"
              : "Sending"
            : phase === "preview"
              ? "Preview"
              : phase === "connecting"
                ? "Connecting"
                : phase === "idle"
                  ? "Ready"
                  : "Reconnecting"}
        </strong>
        <span>
          {supportedTransport ? visibleStatus : "Phone webcam requires Enhanced Direct or Relay."}
        </span>
        {phase !== "idle" && (
          <div className="phone-webcam-quality" aria-live="off">
            <QualityLine label="Capture" quality={captureQuality} />
            <QualityLine label="Encoded" quality={encoded} />
            {received ? (
              <QualityLine
                label={received.stalled ? "Last received" : "Received"}
                quality={received}
              />
            ) : (
              phase === "streaming" && capability.decodeReceipts && <span>Waiting for Windows</span>
            )}
          </div>
        )}
        {supportedTransport && (
          <span>
            {activePc.transportMode === "relay"
              ? mediaPath === null
                ? "Relay · shared usage limits apply"
                : mediaPath === "direct"
                  ? "Cloud control · Direct video"
                  : mediaPath === "relay"
                    ? "Cloud control · TURN video"
                    : "Cloud control · Checking video route"
              : "Enhanced Direct · free and unlimited"}
          </span>
        )}
      </div>
    </section>
  );
}

function QualityLine({ label, quality }: { label: string; quality: VideoQuality }) {
  const { width, height, fps, bitrateMbps } = quality;
  const dimensions = width && height ? `${Math.round(width)}×${Math.round(height)}` : "";
  const cadence = fps === undefined ? "" : `${dimensions ? " at " : ""}${fps.toFixed(1)} fps`;
  const rate = bitrateMbps === undefined ? "" : `${bitrateMbps.toFixed(2)} Mbps`;
  const measurement = [dimensions + cadence, rate].filter(Boolean).join(" · ");
  return measurement ? (
    <span>
      {label} {measurement}
    </span>
  ) : null;
}

function MicrophoneMuteButton({ muted, onClick }: { muted: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="phone-webcam-mute">
      {muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
      {muted ? "Unmute" : "Mute"}
    </button>
  );
}

function initialStatus(capability: PhoneWebcamCapability): string {
  if (capability.requiresRepair) {
    return "Pair with the PC again to use Phone webcam.";
  }
  if (!capability.enabled) {
    return "Enable Phone webcam in the Windows app first.";
  }
  if (!capability.permissionGranted) {
    return "This paired device is not allowed to use Phone webcam.";
  }
  return "Allow camera access to choose a camera.";
}

function describeNegotiationFailure(stage: string, error: unknown): string {
  const category =
    error instanceof DOMException ? error.name : error instanceof Error ? error.name : "Error";
  const detail =
    error instanceof DOMException || error instanceof Error
      ? sanitizeBrowserErrorDetail(error.message)
      : "No browser detail was provided.";
  return `This browser could not finish Phone webcam while ${stage} (${category}: ${detail || "No browser detail was provided."}).`;
}

function sanitizeBrowserErrorDetail(message: string): string {
  const prefix = message.slice(0, 192);
  const sdpIndex = prefix.search(/(?:^|[\s"'(])(?:v=0(?:\s|$)|[ams]=\S|[cio]=IN\b)/u);
  return Array.from(sdpIndex === -1 ? prefix : prefix.slice(0, sdpIndex), (character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127 ? " " : character;
  })
    .join("")
    .trim()
    .slice(0, 180);
}

function hasExpectedPhoneWebcamMedia(
  sdp: string,
  useMicrophone: boolean,
  direction: "recvonly" | "sendonly",
): boolean {
  const sections = sdp
    .split(/\r?\n/u)
    .reduce<{ kind: string; lines: string[] }[]>((result, line) => {
      if (line.startsWith("m=")) {
        result.push({ kind: line.slice(2).split(" ", 1)[0] ?? "", lines: [line] });
      } else {
        result.at(-1)?.lines.push(line);
      }
      return result;
    }, []);
  if (sections.length !== (useMicrophone ? 2 : 1)) {
    return false;
  }
  const video = sections.filter((section) => section.kind === "video");
  const audio = sections.filter((section) => section.kind === "audio");
  if (video.length !== 1 || audio.length !== (useMicrophone ? 1 : 0)) {
    return false;
  }
  if (!hasExactCodec(video[0]!, "102", "h264/90000", direction)) {
    return false;
  }
  if (!useMicrophone) {
    return true;
  }
  return hasExactCodec(audio[0]!, "111", "opus/48000/2", direction);
}

function hasExactCodec(
  section: { lines: string[] },
  payloadType: string,
  codec: string,
  direction: "recvonly" | "sendonly",
): boolean {
  const media = section.lines[0]?.trim().split(/\s+/u) ?? [];
  if (media.length !== 4 || media[1] === "0" || media[3] !== payloadType) {
    return false;
  }
  const mappings = section.lines.filter((line) => line.startsWith("a=rtpmap:"));
  const directions = section.lines.filter(
    (line) =>
      line === "a=sendrecv" ||
      line === "a=sendonly" ||
      line === "a=recvonly" ||
      line === "a=inactive",
  );
  return (
    mappings.length === 1 &&
    mappings[0]?.toLowerCase() === `a=rtpmap:${payloadType} ${codec}` &&
    directions.length === 1 &&
    directions[0] === `a=${direction}`
  );
}
