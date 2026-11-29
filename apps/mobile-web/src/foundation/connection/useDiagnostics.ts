import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createLocalId } from "../identity/localId";
import type {
  ClientMessage,
  DiagnosticsGetResultMessage,
  MobileHostDiagnosticsSnapshot,
} from "../protocol/messages";
import type { ConnectionState } from "./connectionTypes";

export interface DiagnosticsFailure {
  code: string;
  message: string;
}

export function useDiagnostics(
  state: ConnectionState,
  connectionEpoch: number,
  permission: boolean | undefined,
  send: (payload: ClientMessage) => boolean | void,
) {
  const canRead = state === "paired" && permission === true;
  const [owner, setOwner] = useState({ canRead, epoch: connectionEpoch });
  const [snapshotState, setSnapshotState] = useState<{
    epoch: number;
    value: MobileHostDiagnosticsSnapshot;
  } | null>(null);
  const [failureState, setFailureState] = useState<{
    epoch: number;
    value: DiagnosticsFailure;
  } | null>(null);
  const [pendingState, setPendingState] = useState<{ epoch: number; operationId: string } | null>(
    null,
  );
  const pendingOperationRef = useRef<{ epoch: number; operationId: string } | null>(null);

  if (owner.canRead !== canRead || owner.epoch !== connectionEpoch) {
    setOwner({ canRead, epoch: connectionEpoch });
    setPendingState(null);
    setSnapshotState(null);
    setFailureState(null);
  }

  useLayoutEffect(() => {
    if (!canRead || pendingOperationRef.current?.epoch !== connectionEpoch) {
      pendingOperationRef.current = null;
    }
  }, [canRead, connectionEpoch]);

  useEffect(() => {
    if (!pendingState || !canRead || pendingState.epoch !== connectionEpoch) {
      return;
    }
    const timeout = window.setTimeout(() => {
      if (pendingOperationRef.current !== pendingState) {
        return;
      }
      pendingOperationRef.current = null;
      setPendingState(null);
      setFailureState({
        epoch: pendingState.epoch,
        value: {
          code: "diagnostics-timeout",
          message: "The PC did not respond to the diagnostics request. Try again.",
        },
      });
    }, 15_000);
    return () => window.clearTimeout(timeout);
  }, [canRead, connectionEpoch, pendingState]);

  const requestDiagnostics = useCallback((): string | null => {
    if (!canRead || pendingOperationRef.current?.epoch === connectionEpoch) {
      return null;
    }

    const operationId = createLocalId();
    if (send({ type: "diagnostics.get", operationId }) === false) {
      setFailureState({
        epoch: connectionEpoch,
        value: {
          code: "diagnostics-unavailable",
          message: "Could not send the diagnostics request. Check the connection and try again.",
        },
      });
      return null;
    }
    const pending = { epoch: connectionEpoch, operationId };
    pendingOperationRef.current = pending;
    setPendingState(pending);
    setFailureState(null);
    return operationId;
  }, [canRead, connectionEpoch, send]);

  const completeDiagnostics = useCallback((result: DiagnosticsGetResultMessage): boolean => {
    const pending = pendingOperationRef.current;
    if (pending?.operationId !== result.operationId) {
      return false;
    }

    pendingOperationRef.current = null;
    setPendingState(null);
    if (result.succeeded && result.snapshot) {
      setSnapshotState({ epoch: pending.epoch, value: result.snapshot });
      setFailureState(null);
    } else {
      if (result.code === "permission-denied") {
        setSnapshotState(null);
      }
      setFailureState({
        epoch: pending.epoch,
        value: {
          code: result.code ?? "diagnostics-unavailable",
          message: result.message,
        },
      });
    }
    return true;
  }, []);

  return {
    completeDiagnostics,
    failure: canRead && failureState?.epoch === connectionEpoch ? failureState.value : null,
    pending: canRead && pendingState?.epoch === connectionEpoch,
    requestDiagnostics,
    snapshot: canRead && snapshotState?.epoch === connectionEpoch ? snapshotState.value : null,
  };
}
