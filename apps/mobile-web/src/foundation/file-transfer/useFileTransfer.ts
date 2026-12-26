import { expectHostRelay } from "../webrtc/hostRelayCandidate";
import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeFileManagerResults } from "../connection/fileManagerResultBus";
import { signClientPayload } from "../connection/pairingCredentials";
import type { PcProfile } from "../connection/pcProfiles";
import { createLocalId } from "../identity/localId";
import type {
  ClientMessage,
  FileTransferDirection,
  FileTransferOfferMessage,
  FileTransferResultMessage,
} from "../protocol/messages";
import {
  hasOnlyRelayCandidates,
  mediaSnapshotReady,
  waitForIceGathering,
} from "../webrtc/iceGathering";
import {
  credentialDeadline,
  guardTurnExpiry,
  iceConfiguration,
  offerPolicy,
} from "../webrtc/cloudMedia";
import { observeDataRoute } from "../diagnostics/mediaDiagnostics";
import { mediaAnswer } from "../webrtc/relayIceCandidates";
import { runWebRtcSetupStep } from "../webrtc/peerSetup";
import { hashSessionDescription, verifyHostSessionSignature } from "../webrtc/sessionCrypto";
import {
  createFileTransferAcknowledgement,
  createFileTransferDataRecord,
  maximumFileTransferPayloadBytes,
  maximumUnacknowledgedFileTransferBytes,
  parseFileTransferRecord,
  type FileTransferRecord,
} from "./fileTransferRecords";
import {
  ensureDeviceFileStorageInitialized,
  prepareDeviceFileStorage,
  removeDeviceFile,
  saveOrShareDeviceFile,
  supportsDeviceFileStorage,
} from "./fileTransferDeviceStorage";
import {
  createFileTransferAnswerTranscript,
  createFileTransferOfferTranscript,
  createFileTransferStartTranscript,
  createScreenCaptureTransferStartTranscript,
} from "./fileTransferTranscripts";
import {
  closeFileTransferPeer,
  createFileTransferCancelMessage,
  idleFileTransferPresentation as idlePresentation,
  type FileTransferTarget,
  type ScreenCaptureTransferTarget,
  type TransferRuntime,
} from "./fileTransferRuntime";

export type {
  FileTransferPresentation,
  FileTransferTarget,
  ScreenCaptureTransferTarget,
} from "./fileTransferRuntime";

const maximumSafeFileSize = Number.MAX_SAFE_INTEGER;
const maximumPendingDownloadRecords = 128;
const startResponseTimeoutMs = 30_000;
const hasTransferredData = (runtime: TransferRuntime) =>
  (runtime.direction === "download" ? runtime.received : runtime.acknowledged) ===
  runtime.declaredSize;

export function useFileTransfer(
  activePc: PcProfile,
  clientId: string,
  enabled: boolean,
  send: (message: ClientMessage) => boolean | void,
  onUploadCompleted?: (panel: "left" | "right", fileName: string, revision: string) => void,
  onTransferNotice?: (message: string, tone: "success" | "error" | "neutral") => void,
) {
  const canSaveToDevice = supportsDeviceFileStorage();
  const [presentation, setPresentation] = useState(() => idlePresentation());
  const identityKey = JSON.stringify([activePc.id, activePc.hostIdentityPublicKey, clientId]);
  const [presentationIdentity, setPresentationIdentity] = useState(identityKey);
  if (presentationIdentity !== identityKey) {
    setPresentationIdentity(identityKey);
    setPresentation(idlePresentation());
  }
  const runtimeRef = useRef<TransferRuntime | null>(null);
  const offeredRef = useRef(new WeakSet<TransferRuntime>());
  const finishingRef = useRef(new WeakSet<TransferRuntime>());
  const savingRef = useRef(new WeakSet<TransferRuntime>());
  const generationRef = useRef(0);
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const removeStoredFile = useCallback(async (runtime: TransferRuntime) => {
    if (!runtime.directory || !runtime.storedName) {
      return;
    }
    await removeDeviceFile(runtime.directory, runtime.storedName);
    runtime.handle = null;
    runtime.storedName = "";
  }, []);

  const closeRuntime = useCallback(
    async (runtime: TransferRuntime, removeStored: boolean) => {
      window.clearTimeout(runtime.startResponseTimer);
      delete runtime.startResponseTimer;
      closeFileTransferPeer(runtime);
      if (runtime.writable) {
        try {
          await runtime.writable.abort();
        } catch {
          /* The host still owns the authoritative result. */
        }
        runtime.writable = null;
      }
      if (removeStored) {
        try {
          await removeStoredFile(runtime);
        } catch {
          /* The next page initialization retries the owner sweep. */
        }
      }
    },
    [removeStoredFile],
  );

  const fail = useCallback(
    (
      runtime: TransferRuntime,
      message: string,
      cancelHost = true,
      tone: "error" | "neutral" = "error",
    ) => {
      if (runtimeRef.current !== runtime) {
        return;
      }
      if (cancelHost && (runtime.transferId || runtime.operationId)) {
        sendRef.current(createFileTransferCancelMessage(createLocalId(), runtime));
      }
      runtimeRef.current = null;
      void closeRuntime(runtime, true);
      setPresentation(idlePresentation(message));
      onTransferNotice?.(message, tone);
    },
    [closeRuntime, onTransferNotice],
  );

  const updateProgress = useCallback(
    (runtime: TransferRuntime, completed: number, message = "Transferring…") => {
      if (runtimeRef.current !== runtime) {
        return;
      }
      setPresentation({
        active: true,
        fileName: runtime.fileName,
        message,
        needsReplacementName: false,
        progress: runtime.declaredSize === 0 ? 1 : Math.min(1, completed / runtime.declaredSize),
        readyToSave: false,
      });
    },
    [],
  );

  const pumpUpload = useCallback(
    async (runtime: TransferRuntime) => {
      const channel = runtime.channel;
      const file = runtime.uploadFile;
      if (
        !channel ||
        !file ||
        channel.readyState !== "open" ||
        runtime.pumping ||
        runtimeRef.current !== runtime
      ) {
        return;
      }
      runtime.pumping = true;
      try {
        while (
          runtime.sent < runtime.declaredSize &&
          runtime.sent - runtime.acknowledged < maximumUnacknowledgedFileTransferBytes &&
          channel.bufferedAmount < maximumUnacknowledgedFileTransferBytes
        ) {
          const count = Math.min(
            maximumFileTransferPayloadBytes,
            runtime.declaredSize - runtime.sent,
            maximumUnacknowledgedFileTransferBytes - (runtime.sent - runtime.acknowledged),
          );
          const payload = new Uint8Array(
            await file.slice(runtime.sent, runtime.sent + count).arrayBuffer(),
          );
          if (runtimeRef.current !== runtime || channel.readyState !== "open") {
            return;
          }
          channel.send(createFileTransferDataRecord(runtime.sent, payload));
          runtime.sent += payload.byteLength;
        }
      } catch {
        fail(runtime, "The file could not be sent.");
      } finally {
        runtime.pumping = false;
      }
    },
    [fail],
  );

  const acceptDownloadRecord = useCallback(
    async (runtime: TransferRuntime, record: Extract<FileTransferRecord, { kind: "data" }>) => {
      if (runtimeRef.current !== runtime) {
        return;
      }
      if (
        record.offset !== runtime.received ||
        runtime.received + record.payload.byteLength > runtime.declaredSize ||
        !runtime.writable ||
        !runtime.channel
      ) {
        fail(runtime, "The PC sent invalid file data.");
        return;
      }
      try {
        await runtime.writable.write({
          type: "write",
          position: runtime.received,
          data: record.payload.buffer,
        });
        if (runtimeRef.current !== runtime || !runtime.channel) {
          return;
        }
        runtime.received += record.payload.byteLength;
        runtime.channel.send(createFileTransferAcknowledgement(runtime.received));
        updateProgress(runtime, runtime.received);
      } catch {
        fail(runtime, "This device could not store the file.");
      }
    },
    [fail, updateProgress],
  );

  const attachChannel = useCallback(
    (runtime: TransferRuntime, channel: RTCDataChannel) => {
      if (
        channel.label !== "voltura-file-transfer" ||
        runtime.channel ||
        runtime.transportComplete ||
        runtimeRef.current !== runtime
      ) {
        channel.close();
        return;
      }
      runtime.channel = channel;
      channel.binaryType = "arraybuffer";
      channel.bufferedAmountLowThreshold = maximumFileTransferPayloadBytes;
      let opened = false;
      const onOpen = () => {
        if (opened || runtimeRef.current !== runtime || runtime.channel !== channel) {
          return;
        }
        opened = true;
        updateProgress(runtime, 0);
        if (runtime.direction === "upload") {
          void pumpUpload(runtime);
        }
      };
      channel.addEventListener("open", onOpen);
      channel.addEventListener("bufferedamountlow", () => {
        if (runtime.direction === "upload") {
          void pumpUpload(runtime);
        }
      });
      const channelFailed = () => {
        if (
          runtime.channel === channel &&
          !runtime.transportComplete &&
          !hasTransferredData(runtime)
        ) {
          fail(runtime, "The file data channel was lost.");
        }
      };
      channel.addEventListener("close", channelFailed);
      channel.addEventListener("error", channelFailed);
      let pendingDownloadRecords = 0;
      channel.addEventListener("message", (event) => {
        if (
          runtimeRef.current !== runtime ||
          runtime.channel !== channel ||
          finishingRef.current.has(runtime)
        ) {
          return;
        }
        if (runtime.direction === "download") {
          const record = parseFileTransferRecord(event.data);
          if (record?.kind !== "data") {
            fail(runtime, "The PC sent invalid file data.");
            return;
          }
          if (pendingDownloadRecords >= maximumPendingDownloadRecords) {
            fail(runtime, "The PC sent file data faster than this device could store it.");
            return;
          }
          pendingDownloadRecords += 1;
          runtime.receiveChain = runtime.receiveChain
            .then(() => acceptDownloadRecord(runtime, record))
            .finally(() => {
              pendingDownloadRecords -= 1;
            });
          return;
        }
        const record = parseFileTransferRecord(event.data);
        if (
          record?.kind !== "acknowledgement" ||
          record.offset < runtime.acknowledged ||
          record.offset > runtime.sent
        ) {
          fail(runtime, "The PC returned invalid transfer progress.");
          return;
        }
        runtime.acknowledged = record.offset;
        updateProgress(runtime, record.offset);
        void pumpUpload(runtime);
      });
      if (channel.readyState === "open") {
        onOpen();
      }
    },
    [acceptDownloadRecord, fail, pumpUpload, updateProgress],
  );

  const prepareDownload = useCallback(
    async (runtime: TransferRuntime) => {
      if (!canSaveToDevice) {
        throw new Error("Saving files is unsupported in this browser.");
      }
      const storage = await prepareDeviceFileStorage(runtime.declaredSize, runtime.transferId);
      if (runtimeRef.current !== runtime) {
        try {
          await storage.writable.abort();
        } catch {
          /* The abandoned partial is removed below. */
        }
        try {
          await removeDeviceFile(storage.directory, storage.storedName);
        } catch {
          /* The next page initialization retries the owner sweep. */
        }
        throw new DOMException("File transfer canceled.", "AbortError");
      }
      runtime.directory = storage.directory;
      runtime.handle = storage.handle;
      runtime.storedName = storage.storedName;
      runtime.writable = storage.writable;
    },
    [canSaveToDevice],
  );

  const acceptOffer = useCallback(
    async (message: FileTransferOfferMessage) => {
      const runtime = runtimeRef.current;
      if (
        runtime?.transferId !== message.transferId ||
        runtime.direction !== message.direction ||
        runtime.peer ||
        offeredRef.current.has(runtime) ||
        !activePc.hostIdentityPublicKey ||
        message.declaredSize < 0 ||
        !Number.isSafeInteger(message.declaredSize)
      ) {
        return;
      }
      const offerHash = hashSessionDescription(message.offerSdp);
      const hostTranscript = createFileTransferOfferTranscript(
        clientId,
        activePc.hostIdentityPublicKey,
        runtime.operationId,
        message.transferId,
        message.direction,
        message.fileName,
        message.declaredSize,
        offerHash,
      );
      if (
        !verifyHostSessionSignature(
          activePc.hostIdentityPublicKey,
          message.hostSignature,
          hostTranscript,
        )
      ) {
        fail(runtime, "The PC identity signature was invalid.");
        return;
      }
      if (runtime.direction === "upload" && runtime.uploadFile?.size !== message.declaredSize) {
        fail(runtime, "The PC confirmed a different file size. Select the file and try again.");
        return;
      }
      runtime.fileName = message.fileName;
      runtime.declaredSize = message.declaredSize;
      const relayMode = activePc.transportMode === "relay";
      const policy = offerPolicy(message.offerSdp);
      const receivedAt = performance.now();
      if (!policy || (relayMode && policy !== "direct" && !message.iceServers?.length)) {
        fail(runtime, "Relay credentials were unavailable.");
        return;
      }
      try {
        offeredRef.current.add(runtime);
        if (runtime.direction === "download") {
          await prepareDownload(runtime);
        }
        if (runtimeRef.current !== runtime) {
          return;
        }
        const peer = new RTCPeerConnection(iceConfiguration(relayMode, policy, message.iceServers));
        const setup = new AbortController();
        runtime.peer = peer;
        runtime.peerSetup = setup;
        observeDataRoute("Files", peer, setup.signal);
        const deadline = credentialDeadline(
          receivedAt,
          message.turnExpiresAt,
          message.relayUsageCheckedAt,
        );
        if (policy === "parallel" && deadline !== null) {
          guardTurnExpiry(peer, deadline, setup.signal, () => {
            if (
              runtimeRef.current === runtime &&
              !runtime.transportComplete &&
              !hasTransferredData(runtime)
            ) {
              fail(runtime, "The Relay file-transfer session expired.");
            }
          });
        }
        peer.addEventListener("datachannel", (event) => attachChannel(runtime, event.channel));
        peer.addEventListener("connectionstatechange", () => {
          if (
            runtimeRef.current === runtime &&
            runtime.peer === peer &&
            !runtime.transportComplete &&
            !hasTransferredData(runtime) &&
            (peer.connectionState === "failed" || peer.connectionState === "closed")
          ) {
            fail(runtime, "The file connection was lost.");
          }
        });
        await runWebRtcSetupStep(setup.signal, () =>
          peer.setRemoteDescription({ type: "offer", sdp: message.offerSdp }),
        );
        const answer = await runWebRtcSetupStep(setup.signal, () => peer.createAnswer());
        await runWebRtcSetupStep(setup.signal, () => peer.setLocalDescription(answer));
        await waitForIceGathering(
          peer,
          relayMode,
          setup.signal,
          mediaSnapshotReady(peer, policy),
          policy,
        );
        if (runtimeRef.current !== runtime || runtime.peer !== peer) {
          return;
        }
        const answerSdp = mediaAnswer(peer.localDescription?.sdp ?? "", policy);
        if (
          !answerSdp ||
          answerSdp.length > 32 * 1024 ||
          (relayMode && policy === "relay" && !hasOnlyRelayCandidates(answerSdp))
        ) {
          throw new Error("Invalid answer.");
        }
        const answerHash = hashSessionDescription(answerSdp);
        const transcript = createFileTransferAnswerTranscript(
          clientId,
          activePc.hostIdentityPublicKey,
          runtime.operationId,
          runtime.transferId,
          runtime.direction,
          runtime.fileName,
          runtime.declaredSize,
          offerHash,
          answerHash,
        );
        const signature = signClientPayload(clientId, activePc.id, transcript);
        if (!signature) {
          throw new Error("Missing reconnect key.");
        }
        const operationId = createLocalId();
        runtime.answerOperationId = operationId;
        expectHostRelay(
          policy,
          message.offerSdp,
          offerHash,
          clientId,
          activePc.hostIdentityPublicKey,
          peer,
          setup.signal,
        );
        const sent = sendRef.current({
          type: "file.transfer.answer",
          operationId,
          transferId: runtime.transferId,
          answerSdp,
          clientSignature: signature,
        });
        if (sent === false) {
          throw new Error("The file transfer answer could not be sent. Reconnect and try again.");
        }
        if (runtime.channel?.readyState !== "open") {
          updateProgress(runtime, 0, "Connecting…");
        }
      } catch (error) {
        if (runtimeRef.current !== runtime || runtime.transportComplete) {
          return;
        }
        fail(
          runtime,
          error instanceof Error ? error.message : "The file connection could not be created.",
        );
      }
    },
    [activePc, attachChannel, clientId, fail, prepareDownload, updateProgress],
  );

  const finish = useCallback(
    async (message: FileTransferResultMessage) => {
      const runtime = runtimeRef.current;
      if (
        runtime?.transferId !== message.transferId ||
        runtime.direction !== message.direction ||
        runtime.transportComplete ||
        finishingRef.current.has(runtime)
      ) {
        return;
      }
      if (!message.succeeded) {
        fail(runtime, message.message, false);
        return;
      }
      finishingRef.current.add(runtime);
      await runtime.receiveChain;
      if (runtimeRef.current !== runtime) {
        return;
      }
      if (runtime.direction === "download") {
        if (runtime.received !== runtime.declaredSize || !runtime.writable || !runtime.handle) {
          fail(runtime, "The received file was incomplete.");
          return;
        }
        let stored: File;
        try {
          await runtime.writable.close();
          runtime.writable = null;
          if (runtimeRef.current !== runtime) {
            return;
          }
          stored = await runtime.handle.getFile();
        } catch {
          fail(runtime, "This device could not finish storing the file.");
          return;
        }
        if (runtimeRef.current !== runtime) {
          return;
        }
        if (stored.size !== runtime.declaredSize) {
          fail(runtime, "The received file was incomplete.");
          return;
        }
        runtime.readyFile = stored;
        runtime.transportComplete = true;
        closeFileTransferPeer(runtime);
        setPresentation({
          active: false,
          fileName: runtime.fileName,
          message: message.message,
          needsReplacementName: false,
          progress: 1,
          readyToSave: true,
        });
        return;
      }
      runtimeRef.current = null;
      const generation = ++generationRef.current;
      await closeRuntime(runtime, true);
      if (generationRef.current !== generation) {
        return;
      }
      setPresentation(idlePresentation(message.message));
      if (runtime.target.kind === "file") {
        onUploadCompleted?.(runtime.target.panel, message.fileName, runtime.target.revision);
      }
    },
    [closeRuntime, fail, onUploadCompleted],
  );

  useEffect(
    () =>
      subscribeFileManagerResults((message) => {
        const runtime = runtimeRef.current;
        if (
          message.type === "file.transfer.start.result" &&
          runtime?.operationId === message.operationId &&
          !runtime.transferId
        ) {
          window.clearTimeout(runtime.startResponseTimer);
          delete runtime.startResponseTimer;
          if (!message.succeeded || !message.transferId) {
            if (message.code === "invalid-name" && runtime.direction === "upload") {
              setPresentation({
                active: false,
                fileName: runtime.fileName,
                message: message.message,
                needsReplacementName: true,
                progress: 0,
                readyToSave: false,
              });
            } else {
              fail(runtime, message.message, false);
            }
            return;
          }
          runtime.transferId = message.transferId;
          setPresentation((current) => ({
            ...current,
            message:
              runtime.direction === "upload" && message.job?.state === "queued"
                ? "Queued…"
                : "Preparing…",
          }));
        } else if (message.type === "file.transfer.offer") {
          void acceptOffer(message);
        } else if (
          message.type === "file.transfer.answer.result" &&
          runtime?.answerOperationId === message.operationId
        ) {
          runtime.answerOperationId = null;
          if (!message.succeeded && !finishingRef.current.has(runtime)) {
            fail(runtime, message.message, false);
          }
        } else if (
          message.type === "file.transfer.status" &&
          runtime?.transferId === message.transferId &&
          !runtime.transportComplete &&
          !finishingRef.current.has(runtime)
        ) {
          updateProgress(
            runtime,
            message.bytesCompleted,
            message.state === "queued"
              ? "Queued…"
              : message.state === "connecting"
                ? "Connecting…"
                : "Transferring…",
          );
        } else if (message.type === "file.transfer.result") {
          void finish(message);
        }
      }),
    [acceptOffer, fail, finish, updateProgress],
  );

  useEffect(() => {
    if (canSaveToDevice) {
      void ensureDeviceFileStorageInitialized().catch(() => {
        // The transfer setup reports a storage failure on the requested operation.
      });
    }
    return () => {
      const runtime = runtimeRef.current;
      runtimeRef.current = null;
      generationRef.current += 1;
      if (runtime?.transferId || runtime?.operationId) {
        sendRef.current(createFileTransferCancelMessage(createLocalId(), runtime));
      }
      if (runtime) {
        void closeRuntime(runtime, true);
      }
    };
  }, [activePc.id, activePc.hostIdentityPublicKey, clientId, canSaveToDevice, closeRuntime]);

  useEffect(() => {
    if (enabled) {
      return;
    }
    const runtime = runtimeRef.current;
    if (runtime) {
      fail(runtime, "File transfer is no longer available.");
    }
  }, [enabled, fail]);

  const publishStart = useCallback(
    (runtime: TransferRuntime) => {
      const hostPublicKey = activePc.hostIdentityPublicKey;
      if (!hostPublicKey) {
        fail(runtime, "Pair this device again to transfer files.", false);
        return;
      }
      const operationId = createLocalId();
      runtime.operationId = operationId;
      if (runtime.target.kind === "screen-capture") {
        const transcript = createScreenCaptureTransferStartTranscript(
          clientId,
          hostPublicKey,
          operationId,
          runtime.target.screenOperationId,
          runtime.target.displayId,
        );
        const signature = signClientPayload(clientId, activePc.id, transcript);
        if (!signature) {
          fail(runtime, "Pair this device again to transfer files.", false);
          return;
        }
        setPresentation({
          active: true,
          fileName: runtime.fileName,
          message: "Capturing…",
          needsReplacementName: false,
          progress: 0,
          readyToSave: false,
        });
        runtime.startResponseTimer = window.setTimeout(() => {
          fail(runtime, "The PC did not respond to the screenshot request. Try again.");
        }, startResponseTimeoutMs);
        const sent = sendRef.current({
          type: "file.transfer.start",
          operationId,
          direction: "download",
          source: "screen-capture",
          screenOperationId: runtime.target.screenOperationId,
          displayId: runtime.target.displayId,
          clientSignature: signature,
        });
        if (sent === false) {
          fail(runtime, "The screenshot request could not be sent. Try again.", false);
        }
        return;
      }
      const entryId = runtime.direction === "download" ? runtime.target.entryId : "";
      const fileName = runtime.direction === "upload" ? runtime.fileName : "";
      const declaredSize = runtime.direction === "upload" ? runtime.declaredSize : null;
      const transcript = createFileTransferStartTranscript(
        clientId,
        hostPublicKey,
        operationId,
        runtime.direction,
        runtime.target.sessionId,
        runtime.target.panel,
        runtime.target.revision,
        entryId,
        fileName,
        declaredSize,
      );
      const signature = signClientPayload(clientId, activePc.id, transcript);
      if (!signature) {
        fail(runtime, "Pair this device again to transfer files.", false);
        return;
      }
      setPresentation({
        active: true,
        fileName: runtime.fileName,
        message: runtime.direction === "upload" ? "Queueing…" : "Preparing…",
        needsReplacementName: false,
        progress: 0,
        readyToSave: false,
      });
      runtime.startResponseTimer = window.setTimeout(() => {
        fail(runtime, "The PC did not respond to the file transfer request. Try again.");
      }, startResponseTimeoutMs);
      const sent = sendRef.current({
        type: "file.transfer.start",
        operationId,
        direction: runtime.direction,
        sessionId: runtime.target.sessionId,
        panel: runtime.target.panel,
        revision: runtime.target.revision,
        ...(runtime.direction === "download"
          ? { entryId }
          : { fileName, declaredSize: declaredSize! }),
        clientSignature: signature,
      });
      if (sent === false) {
        fail(runtime, "The file transfer request could not be sent. Try again.", false);
      }
    },
    [activePc.hostIdentityPublicKey, activePc.id, clientId, fail],
  );

  const start = useCallback(
    (direction: FileTransferDirection, target: FileTransferTarget, uploadFile: File | null) => {
      if (
        !enabled ||
        runtimeRef.current ||
        !activePc.hostIdentityPublicKey ||
        typeof RTCPeerConnection === "undefined"
      ) {
        return;
      }
      if (direction === "download" && (!canSaveToDevice || target.entry?.kind !== "file")) {
        return;
      }
      if (
        direction === "upload" &&
        (!uploadFile ||
          !Number.isSafeInteger(uploadFile.size) ||
          uploadFile.size > maximumSafeFileSize)
      ) {
        return;
      }
      const runtime: TransferRuntime = {
        operationId: "",
        transferId: "",
        direction,
        fileName: uploadFile?.name ?? target.entry?.name ?? "",
        declaredSize: uploadFile?.size ?? 0,
        uploadFile,
        peer: null,
        peerSetup: null,
        channel: null,
        answerOperationId: null,
        writable: null,
        directory: null,
        handle: null,
        readyFile: null,
        storedName: "",
        received: 0,
        sent: 0,
        acknowledged: 0,
        transportComplete: false,
        receiveChain: Promise.resolve(),
        pumping: false,
        target: {
          kind: "file",
          sessionId: target.sessionId,
          panel: target.panel,
          revision: target.revision,
          entryId: target.entry?.id ?? "",
        },
      };
      generationRef.current += 1;
      runtimeRef.current = runtime;
      publishStart(runtime);
    },
    [activePc.hostIdentityPublicKey, canSaveToDevice, enabled, publishStart],
  );

  const startScreenCapture = useCallback(
    (target: ScreenCaptureTransferTarget) => {
      if (
        !enabled ||
        !canSaveToDevice ||
        runtimeRef.current ||
        !activePc.hostIdentityPublicKey ||
        typeof RTCPeerConnection === "undefined"
      ) {
        return;
      }
      const runtime: TransferRuntime = {
        operationId: "",
        transferId: "",
        direction: "download",
        fileName: "PC screenshot",
        declaredSize: 0,
        uploadFile: null,
        peer: null,
        peerSetup: null,
        channel: null,
        answerOperationId: null,
        writable: null,
        directory: null,
        handle: null,
        readyFile: null,
        storedName: "",
        received: 0,
        sent: 0,
        acknowledged: 0,
        transportComplete: false,
        receiveChain: Promise.resolve(),
        pumping: false,
        target: { kind: "screen-capture", ...target },
      };
      generationRef.current += 1;
      runtimeRef.current = runtime;
      publishStart(runtime);
    },
    [activePc.hostIdentityPublicKey, canSaveToDevice, enabled, publishStart],
  );

  const retryUploadName = useCallback(
    (fileName: string) => {
      const runtime = runtimeRef.current;
      if (
        runtime?.direction !== "upload" ||
        !presentation.needsReplacementName ||
        !fileName.trim() ||
        fileName.length > 255
      ) {
        return false;
      }
      runtime.fileName = fileName;
      publishStart(runtime);
      return true;
    },
    [presentation.needsReplacementName, publishStart],
  );

  const cancel = useCallback(() => {
    const runtime = runtimeRef.current;
    if (runtime) {
      fail(runtime, "File transfer canceled.", true, "neutral");
    }
  }, [fail]);

  const cancelActiveScreenCapture = useCallback(() => {
    const runtime = runtimeRef.current;
    if (runtime?.target.kind === "screen-capture" && !runtime.transportComplete) {
      fail(runtime, "Screenshot transfer canceled.", true, "neutral");
    }
  }, [fail]);

  const saveReadyFile = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (
      runtime?.direction !== "download" ||
      !runtime.readyFile ||
      !presentation.readyToSave ||
      savingRef.current.has(runtime)
    ) {
      return;
    }
    savingRef.current.add(runtime);
    try {
      const result = await saveOrShareDeviceFile(runtime.readyFile, runtime.fileName);
      if (runtimeRef.current !== runtime) {
        return;
      }
      if (result === "download-started") {
        const message = "Download requested. Check Downloads before discarding.";
        setPresentation((current) => ({ ...current, message }));
        onTransferNotice?.(message, "neutral");
        return;
      }
      runtimeRef.current = null;
      const generation = ++generationRef.current;
      await closeRuntime(runtime, true);
      if (generationRef.current !== generation) {
        return;
      }
      setPresentation(idlePresentation("Shared."));
      onTransferNotice?.("Shared.", "success");
    } catch (error) {
      if (runtimeRef.current !== runtime) {
        return;
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setPresentation((current) => ({ ...current, message: "The file could not be saved." }));
      onTransferNotice?.("The file could not be saved.", "error");
    } finally {
      savingRef.current.delete(runtime);
    }
  }, [closeRuntime, onTransferNotice, presentation.readyToSave]);

  const discardReadyFile = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (runtime?.direction !== "download" || !presentation.readyToSave) {
      return;
    }
    runtimeRef.current = null;
    const generation = ++generationRef.current;
    await closeRuntime(runtime, true);
    if (generationRef.current === generation) {
      setPresentation(idlePresentation());
    }
  }, [closeRuntime, presentation.readyToSave]);

  return {
    cancel,
    cancelActiveScreenCapture,
    discardReadyFile,
    presentation,
    retryUploadName,
    saveReadyFile,
    startScreenCapture,
    startDownload: (target: FileTransferTarget) => start("download", target, null),
    startUpload: (target: FileTransferTarget, file: File) => start("upload", target, file),
  };
}
