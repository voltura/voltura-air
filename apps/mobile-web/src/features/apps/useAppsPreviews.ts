import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppsPreviewAssembler,
  createAppsPreviewRequest,
  parseAppsPreviewRecord,
} from "../../foundation/apps/appsPreviewRecords";
import {
  appsPreviewAnswerTranscript,
  appsPreviewOfferTranscript,
} from "../../foundation/apps/appsPreviewTranscripts";
import type { ConnectionState } from "../../foundation/connection/connectionTypes";
import { signClientPayload } from "../../foundation/connection/pairingCredentials";
import type { PcProfile } from "../../foundation/connection/pcProfiles";
import { createLocalId } from "../../foundation/identity/localId";
import type {
  AppsCapability,
  AppsPreviewOfferMessage,
  AppsPreviewAnswerResultMessage,
  AppsWindowSummary,
  ClientMessage,
} from "../../foundation/protocol/messages";
import { hasOnlyRelayCandidates, waitForIceGathering } from "../../foundation/webrtc/iceGathering";
import { runWebRtcSetupStep } from "../../foundation/webrtc/peerSetup";
import {
  hashSessionDescription,
  verifyHostSessionSignature,
} from "../../foundation/webrtc/sessionCrypto";

interface Options {
  activePc: PcProfile;
  capability: AppsCapability;
  clientId: string;
  isListOperationPending: (operationId: string) => boolean;
  revision: string | null;
  selectedIndex: number;
  send: (message: ClientMessage) => boolean | void;
  setMessage: (message: string) => void;
  state: ConnectionState;
  windows: AppsWindowSummary[];
}

export type AppsPreviewState = "loading" | "unavailable";

const previewRequestTimeoutMs = 10_000;
const previewSetupTimeoutMs = 15_000;

export function useAppsPreviews({
  activePc,
  capability,
  clientId,
  isListOperationPending,
  revision,
  selectedIndex,
  send,
  setMessage,
  state,
  windows,
}: Options) {
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const peerSetupRef = useRef<AbortController | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const previewIdRef = useRef<string | null>(null);
  const previewSetupTimeoutRef = useRef<number | undefined>(undefined);
  const answerOperationRef = useRef<string | null>(null);
  const assemblerRef = useRef(new AppsPreviewAssembler());
  const previewUrlsRef = useRef(new Map<string, string>());
  const [previewUrls, setPreviewUrls] = useState<Map<string, string>>(new Map());
  const retiringPreviewUrlsRef = useRef(new Map<string, number>());
  const previewStatesRef = useRef(new Map<string, AppsPreviewState>());
  const [previewStates, setPreviewStates] = useState<Map<string, AppsPreviewState>>(new Map());
  const lastPreviewRequestRef = useRef("");
  const previewRequestTimeoutRef = useRef<number | undefined>(undefined);
  const requestedWindowIdsRef = useRef(new Set<string>());
  const refreshWindowIdsRef = useRef(new Set<string>());
  const [previewRefreshVersion, setPreviewRefreshVersion] = useState(0);
  const pairedRef = useRef(state === "paired");
  const pageHiddenRef = useRef(false);
  const [previewChannelVersion, setPreviewChannelVersion] = useState(0);
  const hasPreviewAccess = state === "paired" && capability.canUse && capability.previewAvailable;
  const [previousPreviewAccess, setPreviousPreviewAccess] = useState(hasPreviewAccess);

  if (previousPreviewAccess !== hasPreviewAccess) {
    setPreviousPreviewAccess(hasPreviewAccess);
    if (!hasPreviewAccess) {
      setPreviewUrls(new Map());
      setPreviewStates(new Map());
    }
  }

  useEffect(() => {
    pairedRef.current = state === "paired";
  }, [state]);

  const retirePreviewUrl = useCallback((url: string) => {
    const timeout = window.setTimeout(() => {
      if (retiringPreviewUrlsRef.current.delete(url)) {
        URL.revokeObjectURL(url);
      }
    }, 5_000);
    retiringPreviewUrlsRef.current.set(url, timeout);
  }, []);

  const clearPreviewResources = useCallback(() => {
    window.clearTimeout(previewRequestTimeoutRef.current);
    for (const url of new Set(previewUrlsRef.current.values())) {
      URL.revokeObjectURL(url);
    }
    for (const [url, timeout] of retiringPreviewUrlsRef.current) {
      window.clearTimeout(timeout);
      URL.revokeObjectURL(url);
    }
    retiringPreviewUrlsRef.current.clear();
    previewUrlsRef.current = new Map();
    previewStatesRef.current = new Map();
    assemblerRef.current.discardAll();
    lastPreviewRequestRef.current = "";
    requestedWindowIdsRef.current.clear();
    refreshWindowIdsRef.current.clear();
  }, []);

  const clearPreviewUrls = useCallback(() => {
    clearPreviewResources();
    setPreviewUrls(new Map());
    setPreviewStates(new Map());
  }, [clearPreviewResources]);

  const reconcilePreviewUrls = useCallback(
    (
      nextWindowIds: Iterable<string>,
      remap?: { sourceWindowId: string; targetWindowId: string },
    ) => {
      const allowedWindowIds = new Set(nextWindowIds);
      const nextUrls = new Map<string, string>();
      for (const [windowId, url] of previewUrlsRef.current) {
        if (allowedWindowIds.has(windowId)) {
          nextUrls.set(windowId, url);
        }
      }
      if (
        remap &&
        allowedWindowIds.has(remap.targetWindowId) &&
        !nextUrls.has(remap.targetWindowId)
      ) {
        const remappedUrl = previewUrlsRef.current.get(remap.sourceWindowId);
        if (remappedUrl) {
          nextUrls.set(remap.targetWindowId, remappedUrl);
        }
      }
      const retainedUrls = new Set(nextUrls.values());
      for (const url of previewUrlsRef.current.values()) {
        if (!retainedUrls.has(url)) {
          URL.revokeObjectURL(url);
        }
      }
      previewUrlsRef.current = nextUrls;
      setPreviewUrls(nextUrls);
      previewStatesRef.current = new Map();
      setPreviewStates(new Map());
      assemblerRef.current.discardAll();
      window.clearTimeout(previewRequestTimeoutRef.current);
      lastPreviewRequestRef.current = "";
      requestedWindowIdsRef.current.clear();
      refreshWindowIdsRef.current = new Set(
        [...refreshWindowIdsRef.current].filter((windowId) => allowedWindowIds.has(windowId)),
      );
    },
    [],
  );

  const refreshPreview = useCallback((windowId: string) => {
    refreshWindowIdsRef.current.add(windowId);
    lastPreviewRequestRef.current = "";
    setPreviewRefreshVersion((version) => version + 1);
  }, []);

  const updatePreviewState = useCallback(
    (windowIds: Iterable<string>, state: AppsPreviewState | null) => {
      const next = new Map(previewStatesRef.current);
      let changed = false;
      for (const windowId of windowIds) {
        if (state === null) {
          changed = next.delete(windowId) || changed;
        } else if (next.get(windowId) !== state) {
          next.set(windowId, state);
          changed = true;
        }
      }
      if (changed) {
        previewStatesRef.current = next;
        setPreviewStates(next);
      }
    },
    [],
  );

  const closePreview = useCallback(
    (notifyHost = true) => {
      const previewId = previewIdRef.current;
      previewIdRef.current = null;
      answerOperationRef.current = null;
      window.clearTimeout(previewSetupTimeoutRef.current);
      previewSetupTimeoutRef.current = undefined;
      const channel = channelRef.current;
      channelRef.current = null;
      const peer = peerRef.current;
      const setup = peerSetupRef.current;
      peerRef.current = null;
      peerSetupRef.current = null;
      setup?.abort();
      channel?.close();
      peer?.close();
      window.clearTimeout(previewRequestTimeoutRef.current);
      updatePreviewState(requestedWindowIdsRef.current, "unavailable");
      assemblerRef.current.clear();
      lastPreviewRequestRef.current = "";
      requestedWindowIdsRef.current.clear();
      refreshWindowIdsRef.current.clear();
      if (notifyHost && previewId && pairedRef.current) {
        send({ type: "apps.preview.stop", operationId: createLocalId(), previewId });
      }
    },
    [send, updatePreviewState],
  );

  const completePreviewAnswer = useCallback(
    (result: AppsPreviewAnswerResultMessage) => {
      if (answerOperationRef.current !== result.operationId) {
        return false;
      }
      answerOperationRef.current = null;
      if (!result.succeeded) {
        closePreview(false);
        setMessage(result.message);
      }
      return true;
    },
    [closePreview, setMessage],
  );

  const requestVisiblePreviews = useCallback(() => {
    const previewChannel = channelRef.current;
    if (
      previewChannelVersion === 0 ||
      !capability.previewAvailable ||
      !revision ||
      previewChannel?.readyState !== "open"
    ) {
      return;
    }
    const ids = [selectedIndex - 1, selectedIndex, selectedIndex + 1]
      .map((index) => windows[index])
      .filter((window): window is AppsWindowSummary =>
        Boolean(
          window?.previewSupported &&
          (!previewUrlsRef.current.has(window.windowId) ||
            refreshWindowIdsRef.current.has(window.windowId)),
        ),
      )
      .map((window) => window.windowId);
    if (ids.length === 0) {
      window.clearTimeout(previewRequestTimeoutRef.current);
      updatePreviewState(requestedWindowIdsRef.current, null);
      requestedWindowIdsRef.current.clear();
      assemblerRef.current.discardAll();
      lastPreviewRequestRef.current = "";
      return;
    }
    const requestKey = `${revision}:${previewRefreshVersion}:${ids.join(",")}`;
    if (lastPreviewRequestRef.current === requestKey) {
      return;
    }
    try {
      window.clearTimeout(previewRequestTimeoutRef.current);
      const nextIds = new Set(ids);
      const retiredIds = [...requestedWindowIdsRef.current].filter((id) => !nextIds.has(id));
      for (const id of retiredIds) {
        assemblerRef.current.discard(id);
      }
      updatePreviewState(retiredIds, null);
      requestedWindowIdsRef.current = nextIds;
      previewChannel.send(createAppsPreviewRequest(revision, ids));
      lastPreviewRequestRef.current = requestKey;
      updatePreviewState(ids, "loading");
      previewRequestTimeoutRef.current = window.setTimeout(() => {
        assemblerRef.current.discardAll();
        requestedWindowIdsRef.current.clear();
        updatePreviewState(
          ids.filter((id) => previewStatesRef.current.get(id) === "loading"),
          "unavailable",
        );
      }, previewRequestTimeoutMs);
    } catch {
      closePreview();
    }
  }, [
    capability.previewAvailable,
    closePreview,
    previewChannelVersion,
    previewRefreshVersion,
    revision,
    selectedIndex,
    updatePreviewState,
    windows,
  ]);

  const acceptPreviewOffer = useCallback(
    async (offer: AppsPreviewOfferMessage) => {
      if (
        !hasPreviewAccess ||
        pageHiddenRef.current ||
        document.visibilityState === "hidden" ||
        !activePc.hostIdentityPublicKey ||
        previewIdRef.current === offer.previewId ||
        isListOperationPending(offer.operationId)
      ) {
        return;
      }

      const hostPublicKey = activePc.hostIdentityPublicKey;
      const offerHash = hashSessionDescription(offer.offerSdp);
      if (
        !verifyHostSessionSignature(
          hostPublicKey,
          offer.hostSignature,
          appsPreviewOfferTranscript(
            clientId,
            hostPublicKey,
            offer.operationId,
            offer.previewId,
            offerHash,
          ),
        )
      ) {
        setMessage("The Apps preview identity signature was invalid.");
        return;
      }

      closePreview();
      let peer: RTCPeerConnection | null = null;
      try {
        const relay = activePc.transportMode === "relay";
        if (relay && !offer.iceServers?.length) {
          throw new Error("Relay preview credentials were unavailable.");
        }
        const connection = new RTCPeerConnection({
          iceServers: offer.iceServers ?? [],
          iceTransportPolicy: relay ? "relay" : "all",
        });
        peer = connection;
        const setup = new AbortController();
        let answerSent = false;
        let channelOpened = false;
        const completeSetup = () => {
          if (answerSent && channelOpened) {
            window.clearTimeout(previewSetupTimeoutRef.current);
            previewSetupTimeoutRef.current = undefined;
          }
        };
        peerRef.current = connection;
        peerSetupRef.current = setup;
        previewIdRef.current = offer.previewId;
        previewSetupTimeoutRef.current = window.setTimeout(() => {
          if (peerRef.current === connection) {
            closePreview();
            setMessage("The Apps preview connection timed out. Use Refresh to try again.");
          }
        }, previewSetupTimeoutMs);
        connection.addEventListener("connectionstatechange", () => {
          if (
            peerRef.current === connection &&
            (connection.connectionState === "failed" || connection.connectionState === "closed")
          ) {
            closePreview();
          }
        });
        peer.addEventListener("datachannel", ({ channel }) => {
          if (
            peerRef.current !== peer ||
            channelRef.current !== null ||
            channel.label !== "voltura-apps-preview"
          ) {
            channel.close();
            return;
          }
          channel.binaryType = "arraybuffer";
          channelRef.current = channel;
          const onOpen = () => {
            if (channelRef.current === channel) {
              channelOpened = true;
              completeSetup();
              setPreviewChannelVersion((version) => version + 1);
            }
          };
          if (channel.readyState === "open") {
            onOpen();
          } else {
            channel.addEventListener("open", onOpen, { once: true });
          }
          channel.addEventListener("close", () => {
            if (channelRef.current === channel) {
              closePreview(false);
            }
          });
          channel.addEventListener("message", (event) => {
            if (peerRef.current !== peer || channelRef.current !== channel) {
              return;
            }
            if (!(event.data instanceof ArrayBuffer)) {
              closePreview();
              return;
            }
            const record = parseAppsPreviewRecord(event.data);
            if (!record) {
              closePreview();
              return;
            }
            const assembled = assemblerRef.current.accept(
              record,
              requestedWindowIdsRef.current.has(record.windowId),
            );
            if (assembled === null) {
              closePreview();
              return;
            }
            if (!assembled) {
              return;
            }
            if (assembled.kind === "unavailable") {
              refreshWindowIdsRef.current.delete(assembled.windowId);
              updatePreviewState([assembled.windowId], "unavailable");
              return;
            }
            refreshWindowIdsRef.current.delete(assembled.windowId);
            updatePreviewState([assembled.windowId], null);
            const nextUrl = URL.createObjectURL(assembled.blob);
            const previousUrl = previewUrlsRef.current.get(assembled.windowId);
            previewUrlsRef.current.set(assembled.windowId, nextUrl);
            if (previousUrl && ![...previewUrlsRef.current.values()].includes(previousUrl)) {
              retirePreviewUrl(previousUrl);
            }
            setPreviewUrls(new Map(previewUrlsRef.current));
          });
        });
        await runWebRtcSetupStep(setup.signal, () =>
          connection.setRemoteDescription({ type: "offer", sdp: offer.offerSdp }),
        );
        const answer = await runWebRtcSetupStep(setup.signal, () => connection.createAnswer());
        await runWebRtcSetupStep(setup.signal, () => connection.setLocalDescription(answer));
        await waitForIceGathering(connection, relay, setup.signal);
        if (peerRef.current !== peer) {
          return;
        }
        const answerSdp = peer.localDescription?.sdp;
        if (
          !answerSdp ||
          answerSdp.length > 32 * 1024 ||
          (relay && !hasOnlyRelayCandidates(answerSdp))
        ) {
          throw new Error("Invalid Apps preview answer.");
        }
        const operationId = createLocalId();
        const signature = signClientPayload(
          clientId,
          activePc.id,
          appsPreviewAnswerTranscript(
            clientId,
            hostPublicKey,
            offer.operationId,
            operationId,
            offer.previewId,
            offerHash,
            hashSessionDescription(answerSdp),
          ),
        );
        if (!signature) {
          throw new Error("Scan the PC pairing QR again before using Apps previews.");
        }
        answerOperationRef.current = operationId;
        const sent = send({
          type: "apps.preview.answer",
          operationId,
          offerOperationId: offer.operationId,
          previewId: offer.previewId,
          answerSdp,
          clientSignature: signature,
        });
        if (sent === false) {
          throw new Error("The Apps preview answer could not be sent. Reconnect and try again.");
        }
        if (peerRef.current === connection) {
          answerSent = true;
          completeSetup();
        }
      } catch (error) {
        if (peer && peerRef.current !== peer) {
          return;
        }
        closePreview();
        setMessage(error instanceof Error ? error.message : "Apps previews are unavailable.");
      }
    },
    [
      closePreview,
      activePc,
      hasPreviewAccess,
      clientId,
      isListOperationPending,
      send,
      setMessage,
      retirePreviewUrl,
      updatePreviewState,
    ],
  );

  const ownsPreview = useCallback((previewId: string) => previewIdRef.current === previewId, []);

  useEffect(() => {
    requestVisiblePreviews();
  }, [requestVisiblePreviews]);

  useEffect(() => {
    if (hasPreviewAccess) {
      return;
    }
    closePreview();
    clearPreviewResources();
  }, [hasPreviewAccess, clearPreviewResources, closePreview]);

  useEffect(() => {
    const stopPreviews = () => {
      closePreview();
      clearPreviewUrls();
    };
    const visibilityChange = () => {
      if (document.visibilityState === "hidden") {
        stopPreviews();
      }
    };
    const onPageHide = () => {
      pageHiddenRef.current = true;
      stopPreviews();
    };
    const onPageShow = () => {
      pageHiddenRef.current = false;
    };
    document.addEventListener("visibilitychange", visibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", visibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [clearPreviewUrls, closePreview]);

  useEffect(
    () => () => {
      closePreview();
      clearPreviewResources();
    },
    [clearPreviewResources, closePreview],
  );

  return {
    acceptPreviewOffer,
    clearPreviewUrls,
    closePreview,
    completePreviewAnswer,
    ownsPreview,
    previewStates,
    previewUrls,
    reconcilePreviewUrls,
    refreshPreview,
  };
}
