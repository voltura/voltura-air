import { expectHostRelay } from "../../foundation/webrtc/hostRelayCandidate";
import { observeDataRoute } from "../../foundation/diagnostics/mediaDiagnostics";
import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { copyTextToClipboard } from "../../foundation/diagnostics/mobileDiagnostics";
import type { PcProfile } from "../../foundation/connection/useVolturaAirConnection";
import { signClientPayload } from "../../foundation/connection/pairingCredentials";
import { subscribeTerminalResults } from "../../foundation/connection/terminalResultBus";
import { createLocalId } from "../../foundation/identity/localId";
import type {
  ClientMessage,
  TerminalCapability,
  TerminalOfferMessage,
} from "../../foundation/protocol/messages";
import type { ConnectionState } from "../../foundation/connection/connectionTypes";
import {
  hashSessionDescription,
  verifyHostSessionSignature,
} from "../../foundation/webrtc/sessionCrypto";
import {
  hasOnlyRelayCandidates,
  mediaSnapshotReady,
  waitForIceGathering,
} from "../../foundation/webrtc/iceGathering";
import {
  credentialDeadline,
  guardTurnExpiry,
  iceConfiguration,
  offerPolicy,
  readConnectedPath,
} from "../../foundation/webrtc/cloudMedia";
import { mediaAnswer } from "../../foundation/webrtc/relayIceCandidates";
import { useRefreshHold } from "../../foundation/pwa/refreshActivity";
import { runWebRtcSetupStep } from "../../foundation/webrtc/peerSetup";
import {
  createTerminalAcknowledgement,
  createTerminalResize,
  maximumTerminalPasteBytes,
  parseTerminalOutput,
} from "../../foundation/terminal/terminalRecords";
import {
  terminalAnswerTranscript,
  terminalAttachTranscript,
  terminalOfferTranscript,
  terminalStartTranscript,
} from "../../foundation/terminal/terminalTranscripts";
import { applyTerminalModifier, type TerminalModifier } from "./terminalModifiers";
import { limitTerminalPaste, TerminalInputQueue } from "./terminalInputQueue";
import { MomentumScroller, type ScrollAxis } from "../../foundation/input/momentumScroller";
import "./terminal.css";

interface Props {
  active: boolean;
  activePc: PcProfile;
  capability: TerminalCapability;
  clientId: string;
  connectionEpoch: number;
  send: (message: ClientMessage) => boolean | void;
  state: ConnectionState;
}

const minimumTerminalColumns = 80;
const terminalSelectionHoldMilliseconds = 500;
const terminalTouchMovementThreshold = 8;

const encoder = new TextEncoder();

export function TerminalWorkspace(props: Props) {
  const { activePc, clientId } = props;
  const owner = JSON.stringify([activePc.id, activePc.hostIdentityPublicKey, clientId]);
  return <TerminalSession key={owner} {...props} />;
}

function closeTransport(transport: RTCDataChannel | RTCPeerConnection | null) {
  try {
    transport?.close();
  } catch {
    // Cleanup of the other endpoint must still run if the browser has disposed this one.
  }
}

function TerminalSession({
  active,
  activePc,
  capability,
  clientId,
  connectionEpoch,
  send,
  state,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAndResizeRef = useRef<(queueResize?: boolean) => boolean>(() => false);
  const stopMomentumRef = useRef<() => void>(() => undefined);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const peerSetupRef = useRef<AbortController | null>(null);
  const answerOperationRef = useRef<string | null>(null);
  const stopOperationRef = useRef<{ operationId: string; terminalId: string } | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const terminalIdRef = useRef<string | null>(null);
  const outputProgressRef = useRef({ queuedOffset: 0, renderedOffset: 0 });
  const acknowledgeOutputRef = useRef<(() => void) | null>(null);
  const reconnectEpochRef = useRef(-1);
  const attachOnVisibleRef = useRef(false);
  const connectionEpochRef = useRef(connectionEpoch);
  const pendingAttachRef = useRef<{ epoch: number; operationId: string } | null>(null);
  const pendingStartRef = useRef<string | null>(null);
  const requestedAtRef = useRef(0);
  const offerOperationRef = useRef<string | null>(null);
  const setupTimerRef = useRef<number | undefined>(undefined);
  const observedActiveTerminalRef = useRef<string | null>(null);
  const renewalTimerRef = useRef<number | undefined>(undefined);
  const inputQueueRef = useRef<TerminalInputQueue | null>(null);
  const transportFailureRef = useRef<() => void>(() => undefined);
  const modifierRef = useRef<TerminalModifier | null>(null);
  const selectionGenerationRef = useRef(0);
  const selectionCopyPendingRef = useRef(false);
  const inputPausedRef = useRef(false);
  const stateRef = useRef(state);
  const activeRef = useRef(active);
  const [modifier, setModifier] = useState<TerminalModifier | null>(null);
  const [status, setStatus] = useState("Ready to start Windows PowerShell.");
  const [running, setRunning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [inputReady, setInputReady] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [selectionCopyFailed, setSelectionCopyFailed] = useState(false);
  const [selectionCopyPending, setSelectionCopyPending] = useState(false);
  const [currentTerminalId, setCurrentTerminalId] = useState<string | null>(null);
  useRefreshHold(running || connecting || currentTerminalId !== null);

  useEffect(() => {
    stateRef.current = state;
    connectionEpochRef.current = connectionEpoch;
    activeRef.current = active;
  }, [active, connectionEpoch, state]);

  const dimensions = useCallback(
    () => ({
      columns: Math.max(10, Math.min(500, terminalRef.current?.cols ?? 80)),
      rows: Math.max(5, Math.min(300, terminalRef.current?.rows ?? 24)),
    }),
    [],
  );
  const clearSetupDeadline = useCallback(() => {
    window.clearTimeout(setupTimerRef.current);
    setupTimerRef.current = undefined;
  }, []);

  const closePeer = useCallback(
    (keepSetupDeadline = false) => {
      if (!keepSetupDeadline) {
        clearSetupDeadline();
      }
      answerOperationRef.current = null;
      const peer = peerRef.current;
      const setup = peerSetupRef.current;
      peerRef.current = null;
      peerSetupRef.current = null;
      const channel = channelRef.current;
      channelRef.current = null;
      acknowledgeOutputRef.current = null;
      setup?.abort();
      inputQueueRef.current?.disconnect(channel ?? undefined);
      inputPausedRef.current = false;
      closeTransport(channel);
      setInputReady(false);
      modifierRef.current = null;
      setModifier(null);
      closeTransport(peer);
      if (renewalTimerRef.current !== undefined) {
        window.clearTimeout(renewalTimerRef.current);
      }
      renewalTimerRef.current = undefined;
    },
    [clearSetupDeadline],
  );

  const beginSetupDeadline = useCallback(() => {
    window.clearTimeout(setupTimerRef.current);
    setupTimerRef.current = window.setTimeout(() => {
      pendingStartRef.current = null;
      pendingAttachRef.current = null;
      offerOperationRef.current = null;
      closePeer();
      setConnecting(false);
      setStatus(
        "The PC did not finish the Terminal connection. Check the connection or stop Terminal.",
      );
    }, 15_000);
  }, [closePeer]);

  const sendBytes = useCallback((bytes: Uint8Array) => {
    if (!terminalIdRef.current) {
      return;
    }
    if (!inputQueueRef.current?.enqueue(bytes)) {
      inputPausedRef.current = true;
      setStatus("Terminal input paused because its 256 KiB queue is full.");
    } else if (inputPausedRef.current && channelRef.current?.readyState === "open") {
      inputPausedRef.current = false;
      setStatus("Windows PowerShell is active.");
    }
  }, []);

  useEffect(() => {
    if (!hostRef.current || terminalRef.current) {
      return;
    }
    const inputQueue = new TerminalInputQueue(() => transportFailureRef.current());
    inputQueueRef.current = inputQueue;
    const terminal = new Terminal({
      cursorBlink: true,
      convertEol: false,
      fontFamily: "Cascadia Mono, Consolas, monospace",
      fontSize: 14,
      scrollback: 5000,
      theme: {
        background: "#07110d",
        foreground: "#e8f3ed",
        cursor: "#6ef2ad",
        selectionBackground: "#2a6b4d",
      },
    });
    const host = hostRef.current;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(hostRef.current);
    fit.fit();
    terminal.onData((data) => {
      const input = applyTerminalModifier(modifierRef.current, data);
      if (input.consumed) {
        modifierRef.current = null;
        setModifier(null);
        setStatus("Windows PowerShell is active.");
      }
      sendBytes(input.bytes);
    });
    terminal.onSelectionChange(() => {
      selectionGenerationRef.current += 1;
      setHasSelection(terminal.hasSelection());
      setSelectionCopyFailed(false);
    });
    terminalRef.current = terminal;
    const fitAndResize = (queueResize = true) => {
      if (!activeRef.current || host.clientWidth <= 0 || host.clientHeight <= 0) {
        return false;
      }
      const proposed = fit.proposeDimensions();
      if (!proposed || proposed.cols < 10 || proposed.rows < 5) {
        return false;
      }
      terminal.resize(
        Math.max(minimumTerminalColumns, Math.min(500, proposed.cols)),
        Math.min(300, proposed.rows),
      );
      if (queueResize) {
        inputQueue.enqueueResize(createTerminalResize(terminal.cols, terminal.rows));
      }
      return true;
    };
    fitAndResizeRef.current = fitAndResize;
    let firstLayoutFrame = 0;
    let secondLayoutFrame = 0;
    const scheduleLayout = () => {
      window.cancelAnimationFrame(firstLayoutFrame);
      window.cancelAnimationFrame(secondLayoutFrame);
      firstLayoutFrame = window.requestAnimationFrame(() => {
        secondLayoutFrame = window.requestAnimationFrame(() => fitAndResize());
      });
    };
    scheduleLayout();
    let touchIdentifier: number | null = null;
    let previousTouchX = 0;
    let previousTouchY = 0;
    let pendingTouchX = 0;
    let pendingTouchY = 0;
    let pendingTouchDistance = 0;
    let touchAxis: ScrollAxis | null = null;
    let selectionAnchor: { column: number; row: number } | null = null;
    let selectionHoldTimer: number | undefined;
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleLayout) : null;
    resize?.observe(host);
    const visualViewport = window.visualViewport;
    const paste = (event: ClipboardEvent) => {
      let text: string | undefined;
      try {
        text = event.clipboardData?.getData("text");
      } catch {
        event.preventDefault();
        event.stopPropagation();
        setStatus("Could not read the clipboard. Try pasting again.");
        return;
      }
      if (!text) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const limited = limitTerminalPaste(text, maximumTerminalPasteBytes);
      terminal.paste(limited.text);
      if (limited.truncated) {
        setStatus("Paste was limited to 64 KiB.");
      }
    };
    window.addEventListener("resize", scheduleLayout);
    window.addEventListener("orientationchange", scheduleLayout);
    visualViewport?.addEventListener("resize", scheduleLayout);
    const scrollByDistance = (axis: ScrollAxis, distance: number) => {
      if (axis === "horizontal") {
        host.scrollLeft += distance;
        return;
      }
      pendingTouchDistance += distance;
      const measuredLineHeight = host.clientHeight / Math.max(1, terminal.rows);
      const lineHeight =
        measuredLineHeight > 0 ? measuredLineHeight : (terminal.options.fontSize ?? 14) * 1.2;
      const lines =
        pendingTouchDistance < 0
          ? Math.ceil(pendingTouchDistance / lineHeight)
          : Math.floor(pendingTouchDistance / lineHeight);
      if (lines !== 0) {
        terminal.scrollLines(lines);
        pendingTouchDistance -= lines * lineHeight;
      }
    };
    const momentum = new MomentumScroller(scrollByDistance);
    stopMomentumRef.current = () => touchCancel();
    const cancelSelectionHold = () => {
      if (selectionHoldTimer !== undefined) {
        window.clearTimeout(selectionHoldTimer);
        selectionHoldTimer = undefined;
      }
    };
    const stopMomentumWhenHidden = () => {
      if (document.visibilityState === "hidden") {
        touchCancel();
      }
    };
    document.addEventListener("visibilitychange", stopMomentumWhenHidden);
    const cellAt = (clientX: number, clientY: number) => {
      const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
      const bounds = screen?.getBoundingClientRect() ?? host.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) {
        return null;
      }
      const column = Math.max(
        0,
        Math.min(
          terminal.cols - 1,
          Math.floor(((clientX - bounds.left) / bounds.width) * terminal.cols),
        ),
      );
      const viewportRow = Math.max(
        0,
        Math.min(
          terminal.rows - 1,
          Math.floor(((clientY - bounds.top) / bounds.height) * terminal.rows),
        ),
      );
      return { column, row: terminal.buffer.active.viewportY + viewportRow };
    };
    const selectThrough = (cell: { column: number; row: number }) => {
      if (!selectionAnchor) {
        return;
      }
      const anchorOffset = selectionAnchor.row * terminal.cols + selectionAnchor.column;
      const cellOffset = cell.row * terminal.cols + cell.column;
      const start = cellOffset < anchorOffset ? cell : selectionAnchor;
      terminal.select(start.column, start.row, Math.abs(cellOffset - anchorOffset) + 1);
    };
    const touchStart = (event: TouchEvent) => {
      momentum.begin();
      cancelSelectionHold();
      selectionAnchor = null;
      if (event.touches.length !== 1) {
        touchIdentifier = null;
        pendingTouchX = 0;
        pendingTouchY = 0;
        pendingTouchDistance = 0;
        touchAxis = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) {
        return;
      }
      touchIdentifier = touch.identifier;
      previousTouchX = touch.clientX;
      previousTouchY = touch.clientY;
      pendingTouchX = 0;
      pendingTouchY = 0;
      pendingTouchDistance = 0;
      touchAxis = null;
      const startX = touch.clientX;
      const startY = touch.clientY;
      selectionHoldTimer = window.setTimeout(() => {
        selectionHoldTimer = undefined;
        const anchor = cellAt(startX, startY);
        if (touchIdentifier === touch.identifier && touchAxis === null && anchor) {
          selectionAnchor = anchor;
          terminal.select(anchor.column, anchor.row, 1);
        }
      }, terminalSelectionHoldMilliseconds);
    };
    const touchMove = (event: TouchEvent) => {
      if (touchIdentifier === null) {
        return;
      }
      const touch = Array.from(event.touches).find(
        (candidate) => candidate.identifier === touchIdentifier,
      );
      if (!touch) {
        return;
      }
      if (selectionAnchor) {
        const cell = cellAt(touch.clientX, touch.clientY);
        if (cell) {
          selectThrough(cell);
        }
        if (event.cancelable) {
          event.preventDefault();
        }
        return;
      }
      pendingTouchX += previousTouchX - touch.clientX;
      previousTouchX = touch.clientX;
      pendingTouchY += previousTouchY - touch.clientY;
      previousTouchY = touch.clientY;
      if (
        touchAxis === null &&
        Math.max(Math.abs(pendingTouchX), Math.abs(pendingTouchY)) < terminalTouchMovementThreshold
      ) {
        return;
      }
      cancelSelectionHold();
      touchAxis ??= Math.abs(pendingTouchX) > Math.abs(pendingTouchY) ? "horizontal" : "vertical";
      if (touchAxis === "horizontal") {
        momentum.move("horizontal", pendingTouchX);
        pendingTouchX = 0;
        pendingTouchY = 0;
        if (event.cancelable) {
          event.preventDefault();
        }
        return;
      }
      momentum.move("vertical", pendingTouchY);
      pendingTouchX = 0;
      pendingTouchY = 0;
      if (event.cancelable) {
        event.preventDefault();
      }
    };
    const touchEnd = (event: TouchEvent) => {
      const released = Array.from(event.changedTouches).find(
        (touch) => touch.identifier === touchIdentifier,
      );
      if (released) {
        cancelSelectionHold();
        if (selectionAnchor) {
          const cell = cellAt(released.clientX, released.clientY);
          if (cell) {
            selectThrough(cell);
          }
          selectionAnchor = null;
        } else {
          momentum.end();
        }
        touchIdentifier = null;
        pendingTouchX = 0;
        pendingTouchY = 0;
        touchAxis = null;
      }
    };
    const touchCancel = () => {
      momentum.stop();
      cancelSelectionHold();
      selectionAnchor = null;
      touchIdentifier = null;
      pendingTouchX = 0;
      pendingTouchY = 0;
      pendingTouchDistance = 0;
      touchAxis = null;
    };
    window.addEventListener("blur", touchCancel);
    window.addEventListener("pagehide", touchCancel);
    host.addEventListener("paste", paste, { capture: true });
    host.addEventListener("touchstart", touchStart, { passive: true });
    host.addEventListener("touchmove", touchMove, { passive: false });
    host.addEventListener("touchend", touchEnd, { passive: true });
    host.addEventListener("touchcancel", touchCancel, { passive: true });
    return () => {
      resize?.disconnect();
      window.cancelAnimationFrame(firstLayoutFrame);
      window.cancelAnimationFrame(secondLayoutFrame);
      window.removeEventListener("resize", scheduleLayout);
      window.removeEventListener("orientationchange", scheduleLayout);
      visualViewport?.removeEventListener("resize", scheduleLayout);
      document.removeEventListener("visibilitychange", stopMomentumWhenHidden);
      window.removeEventListener("blur", touchCancel);
      window.removeEventListener("pagehide", touchCancel);
      cancelSelectionHold();
      host?.removeEventListener("paste", paste, { capture: true });
      host?.removeEventListener("touchstart", touchStart);
      host?.removeEventListener("touchmove", touchMove);
      host?.removeEventListener("touchend", touchEnd);
      host?.removeEventListener("touchcancel", touchCancel);
      momentum.stop();
      stopMomentumRef.current = () => undefined;
      terminal.dispose();
      terminalRef.current = null;
      selectionCopyPendingRef.current = false;
      fitAndResizeRef.current = () => false;
      closePeer();
      inputQueue.clear();
      inputQueueRef.current = null;
    };
  }, [closePeer, sendBytes]);

  useEffect(() => {
    if (active) {
      let secondFrame: number | undefined;
      const firstFrame = window.requestAnimationFrame(() => {
        secondFrame = window.requestAnimationFrame(() => {
          if (document.visibilityState !== "visible") {
            return;
          }
          fitAndResizeRef.current();
          terminalRef.current?.focus();
        });
      });
      return () => {
        window.cancelAnimationFrame(firstFrame);
        if (secondFrame !== undefined) {
          window.cancelAnimationFrame(secondFrame);
        }
      };
    }
    stopMomentumRef.current();
    return undefined;
  }, [active]);

  const attach = useCallback(() => {
    if (document.visibilityState === "hidden") {
      attachOnVisibleRef.current = true;
      setConnecting(false);
      setStatus("Terminal connection interrupted. Waiting to reconnect…");
      return;
    }
    attachOnVisibleRef.current = false;
    if (stateRef.current !== "paired") {
      setConnecting(false);
      setStatus("Terminal connection interrupted. Waiting to reconnect…");
      return;
    }
    const terminalId = terminalIdRef.current ?? capability.terminalId;
    if (!terminalId || !activePc.hostIdentityPublicKey) {
      return;
    }
    const epoch = connectionEpochRef.current;
    if (pendingAttachRef.current?.epoch === epoch) {
      return;
    }
    fitAndResizeRef.current(false);
    const operationId = createLocalId();
    const { columns, rows } = dimensions();
    const acknowledgedOffset = outputProgressRef.current.renderedOffset;
    const transcript = terminalAttachTranscript(
      clientId,
      activePc.hostIdentityPublicKey,
      operationId,
      terminalId,
      acknowledgedOffset,
      columns,
      rows,
    );
    const signature = signClientPayload(clientId, activePc.id, transcript);
    if (!signature) {
      setStatus("Scan the PC pairing QR again before using Terminal.");
      return;
    }
    terminalIdRef.current = terminalId;
    reconnectEpochRef.current = epoch;
    pendingAttachRef.current = { epoch, operationId };
    requestedAtRef.current = performance.now();
    offerOperationRef.current = operationId;
    pendingStartRef.current = null;
    answerOperationRef.current = null;
    beginSetupDeadline();
    setCurrentTerminalId(terminalId);
    setConnecting(true);
    setStatus("Reconnecting Terminal…");
    const previousPeer = peerRef.current;
    const sent = send({
      type: "terminal.attach",
      operationId,
      terminalId,
      acknowledgedOffset,
      columns,
      rows,
      clientSignature: signature,
    });
    if (sent === false) {
      pendingAttachRef.current = null;
      offerOperationRef.current = null;
      clearSetupDeadline();
      setConnecting(false);
      setStatus(
        "The Terminal reconnect request could not be sent. Check the connection or stop Terminal.",
      );
    } else if (previousPeer && peerRef.current === previousPeer) {
      // No newer acknowledgement may escape on the old peer after this attach.
      closePeer(true);
    }
  }, [
    activePc,
    beginSetupDeadline,
    capability.terminalId,
    clearSetupDeadline,
    clientId,
    closePeer,
    dimensions,
    send,
  ]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && attachOnVisibleRef.current) {
        attach();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [attach]);

  const acceptOffer = useCallback(
    async (message: TerminalOfferMessage) => {
      if (
        !activePc.hostIdentityPublicKey ||
        terminalIdRef.current !== message.terminalId ||
        offerOperationRef.current !== message.operationId
      ) {
        return;
      }
      offerOperationRef.current = null;
      const requestedAt = requestedAtRef.current;
      const reattaching = pendingAttachRef.current?.operationId === message.operationId;
      if (pendingAttachRef.current?.operationId === message.operationId) {
        pendingAttachRef.current = null;
      }
      const offerHash = hashSessionDescription(message.offerSdp);
      const transcript = terminalOfferTranscript(
        clientId,
        activePc.hostIdentityPublicKey,
        message.operationId,
        message.terminalId,
        message.columns,
        message.rows,
        message.acknowledgedOffset,
        offerHash,
      );
      if (
        !verifyHostSessionSignature(
          activePc.hostIdentityPublicKey,
          message.hostSignature,
          transcript,
        )
      ) {
        closePeer();
        setConnecting(false);
        setStatus("The PC identity signature was invalid.");
        return;
      }
      if (message.acknowledgedOffset > outputProgressRef.current.renderedOffset) {
        closePeer();
        setConnecting(false);
        setStatus("The PC offered an invalid Terminal output offset.");
        return;
      }
      closePeer();
      beginSetupDeadline();
      let peer: RTCPeerConnection | null = null;
      try {
        const relay = activePc.transportMode === "relay";
        const policy = offerPolicy(message.offerSdp);
        if (!policy || (relay && policy !== "direct" && !message.iceServers?.length)) {
          throw new Error("Relay credentials were unavailable.");
        }
        const connection = new RTCPeerConnection(
          iceConfiguration(relay, policy, message.iceServers),
        );
        peer = connection;
        const setup = new AbortController();
        peerRef.current = connection;
        peerSetupRef.current = setup;
        observeDataRoute("Terminal", connection, setup.signal, reattaching ? "retry" : "start");
        connection.addEventListener("connectionstatechange", () => {
          const peerState = connection.connectionState;
          if (
            peerRef.current === connection &&
            (peerState === "failed" || peerState === "closed")
          ) {
            transportFailureRef.current();
          }
        });
        peer.addEventListener("datachannel", ({ channel }) => {
          if (
            peerRef.current !== peer ||
            channelRef.current !== null ||
            channel.label !== "voltura-terminal"
          ) {
            channel.close();
            return;
          }
          channel.binaryType = "arraybuffer";
          channelRef.current = channel;
          const output = outputProgressRef.current;
          let receivedOffset = message.acknowledgedOffset;
          let lastAcknowledgement = receivedOffset;
          const acknowledgeOutput = () => {
            const offset = Math.min(receivedOffset, output.renderedOffset);
            if (channel.readyState !== "open" || offset <= lastAcknowledgement) {
              return;
            }
            try {
              channel.send(createTerminalAcknowledgement(offset));
              lastAcknowledgement = offset;
            } catch {
              transportFailureRef.current();
            }
          };
          acknowledgeOutputRef.current = acknowledgeOutput;
          let opened = false;
          const onOpen = () => {
            if (opened || peerRef.current !== peer || channelRef.current !== channel) {
              return;
            }
            opened = true;
            inputQueueRef.current?.connect(channel);
            if (peerRef.current !== peer || channelRef.current !== channel) {
              return;
            }
            clearSetupDeadline();
            setConnecting(false);
            setRunning(true);
            setInputReady(true);
            setStatus("Windows PowerShell is active.");
            if (activeRef.current && document.visibilityState === "visible") {
              terminalRef.current?.focus();
            }
          };
          const onFailure = () => {
            if (peerRef.current === peer && channelRef.current === channel) {
              transportFailureRef.current();
            }
          };
          channel.addEventListener("open", onOpen);
          channel.addEventListener("close", onFailure);
          channel.addEventListener("error", onFailure);
          channel.addEventListener("message", (event) => {
            if (peerRef.current !== peer || channelRef.current !== channel) {
              return;
            }
            if (!(event.data instanceof ArrayBuffer)) {
              channel.close();
              return;
            }
            const record = parseTerminalOutput(event.data);
            if (!record || record.offset !== receivedOffset) {
              channel.close();
              setStatus("Terminal output sequence was invalid.");
              return;
            }
            const endOffset = record.offset + record.payload.length;
            receivedOffset = endOffset;
            if (endOffset <= output.queuedOffset) {
              acknowledgeOutput();
              return;
            }
            // xterm keeps pending writes across peer replacement. Replay only the new suffix.
            const payload = record.payload.subarray(
              Math.max(0, output.queuedOffset - record.offset),
            );
            output.queuedOffset = endOffset;
            terminalRef.current?.write(payload, () => {
              if (outputProgressRef.current === output) {
                output.renderedOffset = Math.max(output.renderedOffset, endOffset);
                acknowledgeOutputRef.current?.();
              }
            });
          });
          if (channel.readyState === "open") {
            onOpen();
          } else if (channel.readyState === "closed" || channel.readyState === "closing") {
            onFailure();
          }
        });
        await runWebRtcSetupStep(setup.signal, () =>
          connection.setRemoteDescription({ type: "offer", sdp: message.offerSdp }),
        );
        const answer = await runWebRtcSetupStep(setup.signal, () => connection.createAnswer());
        await runWebRtcSetupStep(setup.signal, () => connection.setLocalDescription(answer));
        await waitForIceGathering(
          connection,
          relay,
          setup.signal,
          mediaSnapshotReady(connection, policy),
          policy,
        );
        if (peerRef.current !== peer) {
          return;
        }
        const answerSdp = mediaAnswer(peer.localDescription?.sdp ?? "", policy);
        if (
          !answerSdp ||
          answerSdp.length > 32 * 1024 ||
          (relay && policy === "relay" && !hasOnlyRelayCandidates(answerSdp))
        ) {
          throw new Error("Invalid Terminal answer.");
        }
        const answerOperationId = createLocalId();
        const signature = signClientPayload(
          clientId,
          activePc.id,
          terminalAnswerTranscript(
            clientId,
            activePc.hostIdentityPublicKey,
            message.operationId,
            answerOperationId,
            message.terminalId,
            offerHash,
            hashSessionDescription(answerSdp),
          ),
        );
        if (!signature) {
          throw new Error("Missing reconnect key.");
        }
        answerOperationRef.current = answerOperationId;
        expectHostRelay(
          policy,
          message.offerSdp,
          offerHash,
          clientId,
          activePc.hostIdentityPublicKey,
          connection,
          setup.signal,
        );
        const sent = send({
          type: "terminal.answer",
          operationId: answerOperationId,
          offerOperationId: message.operationId,
          terminalId: message.terminalId,
          answerSdp,
          clientSignature: signature,
        });
        if (sent === false) {
          throw new Error("The Terminal answer could not be sent. Reconnect and try again.");
        }
        const deadline = credentialDeadline(
          requestedAt,
          message.turnExpiresAt,
          message.relayUsageCheckedAt,
        );
        if (deadline !== null) {
          if (policy === "parallel") {
            guardTurnExpiry(connection, deadline, setup.signal, () => {
              if (peerRef.current !== connection) {
                return;
              }
              closePeer(true);
              attach();
            });
          }
          const renew = async () => {
            if (peerRef.current !== connection || setup.signal.aborted) {
              return;
            }
            if (policy === "parallel" && connection.connectionState === "connected") {
              const path = await readConnectedPath(connection, setup.signal);
              if (peerRef.current !== connection || setup.signal.aborted) {
                return;
              }
              if (path === "direct") {
                if (performance.now() >= deadline) {
                  return;
                }
                renewalTimerRef.current = window.setTimeout(renew, 10_000);
                return;
              }
            }
            attach();
          };
          renewalTimerRef.current = window.setTimeout(
            renew,
            Math.max(0, deadline - performance.now() - 5 * 60_000),
          );
        }
      } catch (error) {
        if (peer && peerRef.current !== peer) {
          return;
        }
        closePeer();
        setConnecting(false);
        setStatus(error instanceof Error ? error.message : "Terminal connection failed.");
      }
    },
    [activePc, attach, beginSetupDeadline, clearSetupDeadline, clientId, closePeer, send],
  );

  useEffect(() => {
    transportFailureRef.current = () => {
      if (!terminalIdRef.current) {
        return;
      }
      closePeer(pendingAttachRef.current !== null);
      attach();
    };
    return () => {
      transportFailureRef.current = () => undefined;
    };
  }, [attach, closePeer]);

  const resetSelection = useCallback(() => {
    stopMomentumRef.current();
    selectionCopyPendingRef.current = false;
    setSelectionCopyPending(false);
    setSelectionCopyFailed(false);
    terminalRef.current?.clearSelection();
  }, []);

  const retireTerminal = useCallback(
    (message: string) => {
      closePeer();
      terminalIdRef.current = null;
      setCurrentTerminalId(null);
      outputProgressRef.current = { queuedOffset: 0, renderedOffset: 0 };
      reconnectEpochRef.current = -1;
      attachOnVisibleRef.current = false;
      pendingAttachRef.current = null;
      pendingStartRef.current = null;
      offerOperationRef.current = null;
      stopOperationRef.current = null;
      observedActiveTerminalRef.current = null;
      inputQueueRef.current?.clear();
      resetSelection();
      setRunning(false);
      setConnecting(false);
      setStatus(message);
    },
    [closePeer, resetSelection],
  );

  useEffect(
    () =>
      subscribeTerminalResults((message) => {
        if (message.type === "terminal.start.result" || message.type === "terminal.attach.result") {
          const expected =
            message.type === "terminal.start.result"
              ? pendingStartRef.current
              : pendingAttachRef.current?.operationId;
          if (message.operationId !== expected) {
            return;
          }
          if (message.type === "terminal.start.result") {
            pendingStartRef.current = null;
          }
          if (!message.succeeded || !message.terminalId) {
            if (message.type === "terminal.attach.result") {
              pendingAttachRef.current = null;
            }
            offerOperationRef.current = null;
            closePeer();
            setConnecting(false);
            setStatus(message.message);
            return;
          }
          terminalIdRef.current = message.terminalId;
          setCurrentTerminalId(message.terminalId);
          setRunning(true);
        } else if (message.type === "terminal.offer") {
          void acceptOffer(message);
        } else if (
          message.type === "terminal.ended" &&
          message.terminalId === terminalIdRef.current
        ) {
          retireTerminal(`Terminal ended: ${message.reason}.`);
        } else if (
          message.type === "terminal.status" &&
          message.terminalId === terminalIdRef.current &&
          message.state === "connecting" &&
          setupTimerRef.current !== undefined &&
          channelRef.current?.readyState !== "open"
        ) {
          // A host-side active report cannot confirm browser input readiness.
          setStatus("Connecting Terminal…");
        } else if (message.type === "terminal.answer.result") {
          if (message.operationId !== answerOperationRef.current) {
            return;
          }
          answerOperationRef.current = null;
          if (!message.succeeded) {
            closePeer();
            setConnecting(false);
            setStatus(message.message);
          }
        } else if (message.type === "terminal.stop.result") {
          const expected = stopOperationRef.current;
          if (message.operationId !== expected?.operationId) {
            return;
          }
          stopOperationRef.current = null;
          if (expected.terminalId !== terminalIdRef.current) {
            return;
          }
          if (message.succeeded) {
            retireTerminal(message.message);
          } else {
            setStatus(message.message);
          }
        }
      }),
    [acceptOffer, closePeer, retireTerminal],
  );

  useEffect(() => {
    if (state !== "paired") {
      return;
    }
    if (!capability.canUse && (terminalIdRef.current || pendingStartRef.current)) {
      retireTerminal("Terminal access ended on the PC.");
      const terminal = terminalRef.current;
      terminal?.write("", () => {
        if (terminalRef.current === terminal) {
          terminal.reset();
        }
      });
      return;
    }
    const owned = capability.active && capability.ownedByClient && capability.terminalId;
    if (
      terminalIdRef.current &&
      observedActiveTerminalRef.current === terminalIdRef.current &&
      owned !== terminalIdRef.current
    ) {
      retireTerminal("Terminal ended on the PC.");
      return;
    }
    if (owned && terminalIdRef.current === owned) {
      observedActiveTerminalRef.current = owned;
    }
    if (
      owned &&
      terminalIdRef.current === owned &&
      reconnectEpochRef.current !== connectionEpoch &&
      channelRef.current?.readyState !== "open"
    ) {
      attach();
    }
  }, [attach, capability, connectionEpoch, currentTerminalId, retireTerminal, state]);

  const start = () => {
    if (!activePc.hostIdentityPublicKey || state !== "paired" || !capability.canUse || connecting) {
      return;
    }
    fitAndResizeRef.current(false);
    const operationId = createLocalId();
    const { columns, rows } = dimensions();
    const signature = signClientPayload(
      clientId,
      activePc.id,
      terminalStartTranscript(clientId, activePc.hostIdentityPublicKey, operationId, columns, rows),
    );
    if (!signature) {
      setStatus("Scan the PC pairing QR again before using Terminal.");
      return;
    }
    closePeer();
    resetSelection();
    inputQueueRef.current?.clear();
    const output = { queuedOffset: 0, renderedOffset: 0 };
    outputProgressRef.current = output;
    const terminal = terminalRef.current;
    if (terminal) {
      terminal.options.disableStdin = true;
      // xterm processes the reset after previously queued bytes and before new output.
      terminal.write("", () => {
        if (terminalRef.current === terminal) {
          terminal.reset();
          if (outputProgressRef.current === output) {
            terminal.options.disableStdin = false;
          }
        }
      });
    }
    reconnectEpochRef.current = connectionEpoch;
    attachOnVisibleRef.current = false;
    pendingAttachRef.current = null;
    pendingStartRef.current = operationId;
    requestedAtRef.current = performance.now();
    offerOperationRef.current = operationId;
    beginSetupDeadline();
    terminalIdRef.current = null;
    stopOperationRef.current = null;
    setCurrentTerminalId(null);
    setConnecting(true);
    setStatus("Starting Windows PowerShell…");
    if (
      send({ type: "terminal.start", operationId, columns, rows, clientSignature: signature }) ===
      false
    ) {
      pendingStartRef.current = null;
      offerOperationRef.current = null;
      clearSetupDeadline();
      setConnecting(false);
      setStatus("The Terminal start request could not be sent. Reconnect and try again.");
    }
  };
  const stop = () => {
    const terminalId = terminalIdRef.current;
    if (terminalId) {
      const operationId = createLocalId();
      stopOperationRef.current = { operationId, terminalId };
      if (send({ type: "terminal.stop", operationId, terminalId }) === false) {
        stopOperationRef.current = null;
        setStatus("The Terminal stop request could not be sent. Reconnect and try again.");
      }
    }
  };
  const key = (value: string) => sendBytes(encoder.encode(value));
  const copySelection = async () => {
    if (selectionCopyPendingRef.current) {
      return;
    }
    const terminal = terminalRef.current;
    const selectedText = terminal?.getSelection();
    if (!selectedText) {
      return;
    }
    selectionCopyPendingRef.current = true;
    setSelectionCopyPending(true);
    const shell = outputProgressRef.current;
    const selectionGeneration = selectionGenerationRef.current;
    const result = await copyTextToClipboard(selectedText).catch(() => "manual" as const);
    if (terminalRef.current !== terminal || outputProgressRef.current !== shell) {
      return;
    }
    selectionCopyPendingRef.current = false;
    setSelectionCopyPending(false);
    if (selectionGenerationRef.current !== selectionGeneration) {
      return;
    }
    if (result === "copied") {
      terminalRef.current?.clearSelection();
    } else {
      setSelectionCopyFailed(true);
    }
  };
  const clearSelection = () => {
    terminalRef.current?.clearSelection();
  };
  const toggleModifier = (next: TerminalModifier) => {
    const value = modifierRef.current === next ? null : next;
    modifierRef.current = value;
    setModifier(value);
    setStatus(
      value === null
        ? "Windows PowerShell is active."
        : `${value === "ctrl" ? "Ctrl" : "Alt"} armed — type one keyboard key.`,
    );
  };

  const unavailable = !capability.enabled
    ? "Terminal is unavailable on this PC."
    : capability.requiresRepair
      ? "Scan this PC's pairing QR again to trust Terminal."
      : !capability.permissionGranted
        ? "Allow Terminal for this device in the PC app."
        : capability.active && !capability.ownedByClient
          ? "Terminal is active on another paired device."
          : null;
  return (
    <section
      className={`terminal-workspace${active ? "" : " terminal-workspace-hidden"}`}
      aria-label="Terminal"
    >
      <div className="terminal-toolbar">
        <span role="status">{status}</span>
        <div>
          {running || connecting ? (
            <button type="button" onClick={stop} disabled={!currentTerminalId}>
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={start}
              disabled={state !== "paired" || !capability.canUse || unavailable !== null}
            >
              Start Terminal
            </button>
          )}
        </div>
      </div>
      {unavailable && !running && <div className="terminal-unavailable">{unavailable}</div>}
      <div
        className="terminal-screen"
        ref={hostRef}
        aria-label="Terminal output. Touch and hold, then drag, to select text."
      />
      <div className="terminal-keys" aria-label="Terminal keys">
        <div className="terminal-key-row terminal-key-row-modifiers">
          <button
            type="button"
            aria-label="Ctrl for next key"
            aria-pressed={modifier === "ctrl"}
            disabled={!inputReady}
            onClick={() => toggleModifier("ctrl")}
          >
            Ctrl
          </button>
          <button
            type="button"
            aria-label="Alt for next key"
            aria-pressed={modifier === "alt"}
            disabled={!inputReady}
            onClick={() => toggleModifier("alt")}
          >
            Alt
          </button>
          <button type="button" disabled={!inputReady} onClick={() => key("\u001b")}>
            Esc
          </button>
          <button type="button" disabled={!inputReady} onClick={() => key("\t")}>
            Tab
          </button>
          <button
            type="button"
            aria-label="Backspace"
            disabled={!inputReady}
            onClick={() => key("\u007f")}
          >
            ⌫
          </button>
        </div>
        <div className="terminal-key-row terminal-key-row-actions">
          <button
            type="button"
            aria-label="Left arrow"
            disabled={!inputReady}
            onClick={() => key("\u001b[D")}
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Up arrow"
            disabled={!inputReady}
            onClick={() => key("\u001b[A")}
          >
            ↑
          </button>
          <button
            type="button"
            aria-label="Down arrow"
            disabled={!inputReady}
            onClick={() => key("\u001b[B")}
          >
            ↓
          </button>
          <button
            type="button"
            aria-label="Right arrow"
            disabled={!inputReady}
            onClick={() => key("\u001b[C")}
          >
            →
          </button>
          {hasSelection ? (
            <>
              <button
                type="button"
                aria-busy={selectionCopyPending || undefined}
                disabled={selectionCopyPending}
                onClick={() => void copySelection()}
              >
                {selectionCopyFailed ? "Retry copy" : "Copy"}
              </button>
              <button type="button" onClick={clearSelection}>
                Clear
              </button>
            </>
          ) : (
            <>
              <button type="button" disabled={!inputReady} onClick={() => key("\u0003")}>
                Ctrl+C
              </button>
              <button type="button" disabled={!inputReady} onClick={() => key("\r")}>
                Enter
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export default TerminalWorkspace;
