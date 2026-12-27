import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createLocalId } from "../identity/localId";
import type { ClipboardGetResultMessage, ClientMessage } from "../protocol/messages";
import type { ConnectionState } from "./connectionTypes";
import { useCommandConnectionLifetime } from "./useCommandConnectionLifetime";

const responseTimeoutMs = 5000;
const resultVisibilityMs = 5000;

export function useClipboardRead(
  state: ConnectionState,
  connectionEpoch: number,
  send: (payload: ClientMessage) => boolean | void,
  allowed = true,
) {
  const [clipboardText, setVisibleText] = useState("");
  const [clipboardReadResult, setClipboardReadResult] = useState<ClipboardGetResultMessage | null>(
    null,
  );
  const [pendingOperationId, setPendingOperationId] = useState<string | null>(null);
  const pendingClipboardRead = pendingOperationId !== null;
  const pendingOperationRef = useRef<string | null>(null);
  const pendingDeviceClipboardOperationRef = useRef<{
    operationId: string;
    resolve: (result: ClipboardGetResultMessage) => void;
    timeout: number;
  } | null>(null);

  const settlePendingDeviceClipboardRead = useCallback((code: string, message: string) => {
    const pendingDeviceOperation = pendingDeviceClipboardOperationRef.current;
    if (!pendingDeviceOperation) {
      return;
    }

    window.clearTimeout(pendingDeviceOperation.timeout);
    pendingDeviceClipboardOperationRef.current = null;
    pendingDeviceOperation.resolve({
      type: "clipboard.get.result",
      operationId: pendingDeviceOperation.operationId,
      succeeded: false,
      code,
      message,
    });
  }, []);

  const cancelClipboardReadForDevice = useCallback(() => {
    settlePendingDeviceClipboardRead(
      "VAIR-CLIPBOARD-CANCELED",
      "The clipboard request was canceled.",
    );
  }, [settlePendingDeviceClipboardRead]);

  useEffect(() => {
    if (pendingOperationId === null || pendingOperationRef.current !== pendingOperationId) {
      return;
    }

    const operationId = pendingOperationId;
    const timeout = window.setTimeout(() => {
      if (pendingOperationRef.current !== operationId) {
        return;
      }

      pendingOperationRef.current = null;
      setPendingOperationId(null);
      setClipboardReadResult({
        type: "clipboard.get.result",
        operationId,
        succeeded: false,
        code: "VAIR-CLIPBOARD-RESPONSE-TIMEOUT",
        message: "The PC did not confirm the clipboard request.",
      });
    }, responseTimeoutMs);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [pendingOperationId]);

  const cancelVisibleRead = useCallback(() => {
    pendingOperationRef.current = null;
    setPendingOperationId(null);
    setClipboardReadResult(null);
  }, []);

  const setClipboardText = useCallback(
    (text: string) => {
      cancelVisibleRead();
      setVisibleText(text);
    },
    [cancelVisibleRead],
  );

  useLayoutEffect(() => {
    if (!allowed) {
      cancelVisibleRead();
      cancelClipboardReadForDevice();
    }
  }, [allowed, cancelClipboardReadForDevice, cancelVisibleRead]);

  useCommandConnectionLifetime(state, connectionEpoch, () => {
    settlePendingDeviceClipboardRead(
      "VAIR-CLIPBOARD-DISCONNECTED",
      "The PC disconnected before returning clipboard text.",
    );
    setClipboardText("");
  });

  useEffect(
    () => () => {
      cancelClipboardReadForDevice();
    },
    [cancelClipboardReadForDevice],
  );

  useEffect(() => {
    if (!clipboardReadResult?.succeeded) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setClipboardReadResult(null);
    }, resultVisibilityMs);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [clipboardReadResult]);

  const requestClipboardRead = (): string | null => {
    if (!allowed || state !== "paired" || pendingOperationRef.current !== null) {
      return null;
    }

    const operationId = createLocalId();
    if (send({ type: "clipboard.get", operationId }) === false) {
      setClipboardReadResult({
        type: "clipboard.get.result",
        operationId,
        succeeded: false,
        code: "VAIR-CLIPBOARD-READ-FAILED",
        message: "Could not request PC clipboard text. Reconnect and try again.",
      });
      return null;
    }
    pendingOperationRef.current = operationId;
    setPendingOperationId(operationId);
    setClipboardReadResult(null);
    return operationId;
  };

  const requestClipboardReadForDevice = (): Promise<ClipboardGetResultMessage> | null => {
    if (!allowed || state !== "paired") {
      return null;
    }

    const operationId = createLocalId();
    if (send({ type: "clipboard.get", operationId }) === false) {
      return null;
    }

    const previousOperation = pendingDeviceClipboardOperationRef.current;
    if (previousOperation) {
      window.clearTimeout(previousOperation.timeout);
      previousOperation.resolve({
        type: "clipboard.get.result",
        operationId: previousOperation.operationId,
        succeeded: false,
        code: "VAIR-CLIPBOARD-SUPERSEDED",
        message: "A newer device clipboard request replaced this request.",
      });
    }

    return new Promise<ClipboardGetResultMessage>((resolve) => {
      const timeout = window.setTimeout(() => {
        if (pendingDeviceClipboardOperationRef.current?.operationId !== operationId) {
          return;
        }

        pendingDeviceClipboardOperationRef.current = null;
        resolve({
          type: "clipboard.get.result",
          operationId,
          succeeded: false,
          code: "VAIR-CLIPBOARD-RESPONSE-TIMEOUT",
          message: "The PC did not confirm the clipboard request.",
        });
      }, responseTimeoutMs);
      pendingDeviceClipboardOperationRef.current = { operationId, resolve, timeout };
    });
  };

  const completeClipboardRead = (result: ClipboardGetResultMessage) => {
    const pendingDeviceOperation = pendingDeviceClipboardOperationRef.current;
    if (pendingDeviceOperation?.operationId === result.operationId) {
      window.clearTimeout(pendingDeviceOperation.timeout);
      pendingDeviceClipboardOperationRef.current = null;
      pendingDeviceOperation.resolve(result);
      return true;
    }

    if (pendingOperationRef.current !== result.operationId) {
      return false;
    }

    pendingOperationRef.current = null;
    setPendingOperationId(null);
    setClipboardReadResult(result);
    if (result.succeeded && typeof result.text === "string") {
      setVisibleText(result.text);
    }
    return true;
  };

  return {
    cancelClipboardReadForDevice,
    clipboardReadResult,
    clipboardText,
    completeClipboardRead,
    pendingClipboardRead,
    requestClipboardRead,
    requestClipboardReadForDevice,
    setClipboardText,
  };
}
