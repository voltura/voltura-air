import { expectHostRelay } from "../../foundation/webrtc/hostRelayCandidate";
import { observeDataRoute } from "../../foundation/diagnostics/mediaDiagnostics";
import { useCallback, useEffect, useRef, useState } from "react";
import { gatherAppsPreviewAnswer } from "../../foundation/apps/appsPreviewAnswer";
import {
  AppsPreviewAssembler,
  createAppsPreviewRequest,
  parseAppsPreviewRecord,
} from "../../foundation/apps/appsPreviewRecords";
import {
  appsPreviewAnswerTranscript,
  appsPreviewIceTranscript,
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
import { runWebRtcSetupStep } from "../../foundation/webrtc/peerSetup";
import { sendRelayCandidates } from "../../foundation/webrtc/relayIceCandidates";
import { iceConfiguration, offerPolicy } from "../../foundation/webrtc/cloudMedia";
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
  const [previewConnectionUnavailable, setPreviewConnectionUnavailable] = useState(false);
  const hasPreviewAccess = state === "paired" && capability.canUse && capability.previewAvailable;
  const hasEligibleWindows = windows.some((window) => window.previewSupported);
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
    for (const url of previewUrlsRef.current.values()) {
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
    (eligibleWindowIds: Iterable<string>, refreshRetained = false) => {
      const allowedWindowIds = new Set(eligibleWindowIds);
      const nextUrls = new Map<string, string>();
      for (const [windowId, url] of previewUrlsRef.current) {
        if (allowedWindowIds.has(windowId)) {
          nextUrls.set(windowId, url);
        } else {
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
      refreshWindowIdsRef.current = refreshRetained
        ? new Set(nextUrls.keys())
        : new Set([...refreshWindowIdsRef.current].filter((id) => allowedWindowIds.has(id)));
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

  const markUnavailable = useCallback(
    (ids: string[]) => {
      let removed = false;
      for (const id of ids) {
        const url = previewUrlsRef.current.get(id);
        if (url) {
          previewUrlsRef.current.delete(id);
          URL.revokeObjectURL(url);
          removed = true;
        }
      }
      if (removed) {
        setPreviewUrls(new Map(previewUrlsRef.current));
      }
      updatePreviewState(ids, "unavailable");
    },
    [updatePreviewState],
  );

  const releasePreview = useCallback(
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
      for (const resource of [channel, peer]) {
        try {
          resource?.close();
        } catch {
          // A retired native handle must not block the rest of the teardown.
        }
      }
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

  const closePreview = useCallback(
    (notifyHost = true) => {
      releasePreview(notifyHost);
      clearPreviewUrls();
      setPreviewConnectionUnavailable(true);
    },
    [clearPreviewUrls, releasePreview],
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

  const watchPreviewProgress = useCallback(() => {
    window.clearTimeout(previewRequestTimeoutRef.current);
    const pending = [...requestedWindowIdsRef.current].filter(
      (id) => previewStatesRef.current.get(id) === "loading",
    );
    if (pending.length > 0) {
      previewRequestTimeoutRef.current = window.setTimeout(() => {
        // A later window in the sequential batch can still start with a valid header.
        assemblerRef.current.discardAll();
        markUnavailable(pending);
      }, previewRequestTimeoutMs);
    }
  }, [markUnavailable]);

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
    const cardCount = windows.length + 1; // Includes the launcher card.
    const visibleIds = [selectedIndex, selectedIndex - 1, selectedIndex + 1]
      .map((index) => windows[(index + cardCount) % cardCount])
      .filter((window): window is AppsWindowSummary => Boolean(window?.previewSupported))
      .map((window) => window.windowId);
    const requestKey = `${revision}:${previewRefreshVersion}:${visibleIds.join(",")}`;
    if (lastPreviewRequestRef.current === requestKey) {
      return;
    }
    lastPreviewRequestRef.current = requestKey;
    const ids = [...new Set(visibleIds)].filter(
      (id) => !previewUrlsRef.current.has(id) || refreshWindowIdsRef.current.has(id),
    );
    if (ids.length === 0) {
      window.clearTimeout(previewRequestTimeoutRef.current);
      updatePreviewState(requestedWindowIdsRef.current, null);
      requestedWindowIdsRef.current.clear();
      assemblerRef.current.discardAll();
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
      updatePreviewState(ids, "loading");
      watchPreviewProgress();
    } catch {
      queueMicrotask(() => {
        if (channelRef.current === previewChannel) {
          closePreview();
        }
      });
    }
  }, [
    capability.previewAvailable,
    closePreview,
    previewChannelVersion,
    previewRefreshVersion,
    revision,
    selectedIndex,
    updatePreviewState,
    watchPreviewProgress,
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
        if (!peerRef.current) {
          setPreviewConnectionUnavailable(true);
        }
        setMessage("The Apps preview identity signature was invalid.");
        return;
      }

      releasePreview();
      setPreviewConnectionUnavailable(false);
      let peer: RTCPeerConnection | null = null;
      try {
        const relay = activePc.transportMode === "relay";
        const policy = offerPolicy(offer.offerSdp);
        if (!policy || (relay && policy !== "direct" && !offer.iceServers?.length)) {
          throw new Error("Relay preview credentials were unavailable.");
        }
        const connection = new RTCPeerConnection(iceConfiguration(relay, policy, offer.iceServers));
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
        observeDataRoute("Apps previews", connection, setup.signal);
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
          channel.addEventListener("error", () => {
            if (channelRef.current === channel) {
              closePreview();
            }
          });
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
            const requested = requestedWindowIdsRef.current.has(record.windowId);
            const assembled = assemblerRef.current.accept(record, requested);
            if (assembled === null) {
              closePreview();
              return;
            }
            if (!assembled) {
              if (requested) {
                if (record.kind === "header") {
                  updatePreviewState([record.windowId], "loading");
                }
                watchPreviewProgress();
              }
              return;
            }
            refreshWindowIdsRef.current.delete(assembled.windowId);
            const previousUrl = previewUrlsRef.current.get(assembled.windowId);
            if (assembled.kind === "unavailable") {
              markUnavailable([assembled.windowId]);
              watchPreviewProgress();
              return;
            }
            let nextUrl: string;
            try {
              nextUrl = URL.createObjectURL(assembled.blob);
            } catch {
              markUnavailable([assembled.windowId]);
              watchPreviewProgress();
              return;
            }
            updatePreviewState([assembled.windowId], null);
            watchPreviewProgress();
            previewUrlsRef.current.set(assembled.windowId, nextUrl);
            if (previousUrl) {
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
        const { answerSdp, trickleMid } = await gatherAppsPreviewAnswer(
          connection,
          offer.offerSdp,
          relay,
          setup.signal,
        );
        if (peerRef.current !== peer) {
          return;
        }
        const operationId = createLocalId();
        const answerHash = hashSessionDescription(answerSdp);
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
            answerHash,
            trickleMid !== null,
          ),
        );
        if (!signature) {
          throw new Error("Scan the PC pairing QR again before using Apps previews.");
        }
        answerOperationRef.current = operationId;
        expectHostRelay(
          policy,
          offer.offerSdp,
          offerHash,
          clientId,
          hostPublicKey,
          connection,
          setup.signal,
        );
        const sent = send({
          type: "apps.preview.answer",
          operationId,
          offerOperationId: offer.operationId,
          previewId: offer.previewId,
          answerSdp,
          clientSignature: signature,
          ...(trickleMid !== null ? { relayTrickle: true } : {}),
        });
        if (sent === false) {
          throw new Error("The Apps preview answer could not be sent. Reconnect and try again.");
        }
        if (peerRef.current === connection) {
          answerSent = true;
          completeSetup();
          if (trickleMid !== null) {
            sendRelayCandidates(
              connection,
              answerSdp,
              "application",
              trickleMid,
              setup.signal,
              (sdpMid, candidate) => {
                if (peerRef.current !== connection) {
                  return false;
                }
                const transcript = appsPreviewIceTranscript(
                  clientId,
                  hostPublicKey,
                  offer.operationId,
                  operationId,
                  offer.previewId,
                  offerHash,
                  answerHash,
                  sdpMid,
                  candidate,
                );
                const clientSignature = signClientPayload(clientId, activePc.id, transcript);
                return (
                  clientSignature !== null &&
                  send({
                    type: "apps.preview.ice",
                    offerOperationId: offer.operationId,
                    operationId,
                    previewId: offer.previewId,
                    candidate,
                    sdpMid,
                    clientSignature,
                  }) !== false
                );
              },
              policy,
            );
          }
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
      markUnavailable,
      releasePreview,
      updatePreviewState,
      watchPreviewProgress,
    ],
  );

  const ownsPreview = useCallback((previewId: string) => previewIdRef.current === previewId, []);

  useEffect(() => {
    requestVisiblePreviews();
  }, [requestVisiblePreviews]);

  useEffect(() => {
    if (
      !revision ||
      !hasPreviewAccess ||
      !hasEligibleWindows ||
      peerRef.current ||
      previewConnectionUnavailable
    ) {
      return;
    }
    const timeout = window.setTimeout(() => {
      if (!peerRef.current) {
        setPreviewConnectionUnavailable(true);
      }
    }, previewSetupTimeoutMs);
    return () => window.clearTimeout(timeout);
  }, [
    hasEligibleWindows,
    hasPreviewAccess,
    previewChannelVersion,
    previewConnectionUnavailable,
    revision,
  ]);

  useEffect(() => {
    if (hasPreviewAccess) {
      return;
    }
    releasePreview();
    clearPreviewResources();
  }, [hasPreviewAccess, clearPreviewResources, releasePreview]);

  useEffect(() => {
    const stopPreviews = () => {
      releasePreview();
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
  }, [clearPreviewUrls, releasePreview]);

  useEffect(
    () => () => {
      releasePreview();
      clearPreviewResources();
    },
    [clearPreviewResources, releasePreview],
  );

  return {
    acceptPreviewOffer,
    clearPreviewUrls,
    closePreview,
    completePreviewAnswer,
    ownsPreview,
    previewConnectionUnavailable,
    previewStates,
    previewUrls,
    reconcilePreviewUrls,
    refreshPreview,
  };
}
