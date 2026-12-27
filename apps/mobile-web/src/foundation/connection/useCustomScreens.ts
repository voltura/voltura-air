import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createLocalId } from "../identity/localId";
import type {
  ClientMessage,
  CustomScreenDefinition,
  CustomScreenGetResultMessage,
  CustomScreenInvokeResultMessage,
} from "../protocol/messages";
import type { ConnectionState } from "./connectionTypes";

export const incompatibleCustomScreenResponseCode = "VAIR-CUSTOM-SCREEN-INCOMPATIBLE";
export const incompatibleCustomScreenResponseMessage =
  "This custom screen uses features this version of the app cannot display. Refresh the app and try again.";

const emptyPendingButtons: ReadonlySet<string> = new Set();

function screenRevisionPrefix(screenId: string, screenRevision: string) {
  return `${screenId}:${screenRevision}:`;
}

export function useCustomScreens(
  state: ConnectionState,
  connectionEpoch: number,
  catalogRevision: string | undefined,
  send: (payload: ClientMessage) => boolean | void,
) {
  const [definitionState, setDefinitionState] = useState<{
    catalogRevision: string | undefined;
    connectionEpoch: number;
    value: CustomScreenDefinition | null;
  } | null>(null);
  const [getResultState, setGetResultState] = useState<{
    catalogRevision: string | undefined;
    connectionEpoch: number;
    value: CustomScreenGetResultMessage;
  } | null>(null);
  const [invokeResultState, setInvokeResultState] = useState<{
    connectionEpoch: number;
    value: CustomScreenInvokeResultMessage;
  } | null>(null);
  const [pendingButtonsState, setPendingButtonsState] = useState<{
    connectionEpoch: number;
    values: ReadonlySet<string>;
  }>(() => ({ connectionEpoch, values: emptyPendingButtons }));
  const pendingGetRef = useRef<{
    catalogRevision: string | undefined;
    connectionEpoch: number;
    operationId: string;
    screenId: string;
  } | null>(null);
  const pendingInvokesRef = useRef(
    new Map<
      string,
      {
        buttonId: string;
        buttonKey: string;
        connectionEpoch: number;
        screenId: string;
        screenRevision: string;
        suppressResult: boolean;
        timeout: number;
      }
    >(),
  );
  const pendingByButtonRef = useRef(new Map<string, number>());

  const getTimeoutRef = useRef<number | undefined>(undefined);

  if (state !== "paired" && pendingButtonsState.values.size !== 0) {
    setPendingButtonsState({ connectionEpoch, values: emptyPendingButtons });
  }

  useEffect(() => {
    const invokes = pendingInvokesRef.current;
    const pendingByButton = pendingByButtonRef.current;
    return () => {
      window.clearTimeout(getTimeoutRef.current);
      pendingGetRef.current = null;
      for (const pending of invokes.values()) {
        window.clearTimeout(pending.timeout);
      }
      invokes.clear();
      pendingByButton.clear();
    };
  }, [connectionEpoch, state]);

  useLayoutEffect(() => {
    if (pendingGetRef.current && pendingGetRef.current.catalogRevision !== catalogRevision) {
      window.clearTimeout(getTimeoutRef.current);
      pendingGetRef.current = null;
    }
  }, [catalogRevision]);

  const requestCustomScreen = useCallback(
    (screenId: string) => {
      if (state !== "paired") {
        return;
      }

      const operationId = createLocalId();
      window.clearTimeout(getTimeoutRef.current);
      setDefinitionState((current) => (current?.value?.id === screenId ? current : null));
      if (send({ type: "custom.screen.get", operationId, screenId }) === false) {
        pendingGetRef.current = null;
        setDefinitionState(null);
        setGetResultState({
          catalogRevision,
          connectionEpoch,
          value: {
            type: "custom.screen.get.result",
            operationId,
            succeeded: false,
            code: "VAIR-CUSTOM-SCREEN-SEND-FAILED",
            message: "Could not request the custom screen. Reopen it to try again.",
          },
        });
        return;
      }
      pendingGetRef.current = { catalogRevision, connectionEpoch, operationId, screenId };
      setGetResultState(null);
      getTimeoutRef.current = window.setTimeout(() => {
        if (pendingGetRef.current?.operationId !== operationId) {
          return;
        }
        pendingGetRef.current = null;
        setDefinitionState(null);
        setGetResultState({
          catalogRevision,
          connectionEpoch,
          value: {
            type: "custom.screen.get.result",
            operationId,
            succeeded: false,
            code: "VAIR-CUSTOM-SCREEN-RESPONSE-TIMEOUT",
            message: "The PC did not return the custom screen. Reopen it to try again.",
          },
        });
      }, 15_000);
    },
    [catalogRevision, connectionEpoch, send, state],
  );

  const completeCustomScreenGet = useCallback(
    (result: CustomScreenGetResultMessage) => {
      if (
        pendingGetRef.current?.operationId !== result.operationId ||
        pendingGetRef.current.connectionEpoch !== connectionEpoch ||
        pendingGetRef.current.catalogRevision !== catalogRevision ||
        (result.succeeded && result.screen?.id !== pendingGetRef.current.screenId)
      ) {
        return false;
      }

      pendingGetRef.current = null;
      window.clearTimeout(getTimeoutRef.current);
      setGetResultState({ catalogRevision, connectionEpoch, value: result });
      setDefinitionState({
        catalogRevision,
        connectionEpoch,
        value: result.succeeded && result.screen ? result.screen : null,
      });
      return true;
    },
    [catalogRevision, connectionEpoch],
  );

  const rejectCustomScreenGet = useCallback(
    (operationId: string) => {
      if (
        pendingGetRef.current?.operationId !== operationId ||
        pendingGetRef.current.connectionEpoch !== connectionEpoch ||
        pendingGetRef.current.catalogRevision !== catalogRevision
      ) {
        return false;
      }

      const result: CustomScreenGetResultMessage = {
        type: "custom.screen.get.result",
        operationId,
        succeeded: false,
        code: incompatibleCustomScreenResponseCode,
        message: incompatibleCustomScreenResponseMessage,
      };
      pendingGetRef.current = null;
      window.clearTimeout(getTimeoutRef.current);
      setGetResultState({ catalogRevision, connectionEpoch, value: result });
      setDefinitionState({ catalogRevision, connectionEpoch, value: null });
      return true;
    },
    [catalogRevision, connectionEpoch],
  );

  const completeCustomScreenInvoke = useCallback(
    (result: CustomScreenInvokeResultMessage) => {
      const pending = pendingInvokesRef.current.get(result.operationId);
      if (
        pending?.connectionEpoch !== connectionEpoch ||
        pending.screenId !== result.screenId ||
        pending.buttonId !== result.buttonId
      ) {
        return false;
      }

      window.clearTimeout(pending.timeout);
      pendingInvokesRef.current.delete(result.operationId);
      const remaining = (pendingByButtonRef.current.get(pending.buttonKey) ?? 1) - 1;
      if (remaining > 0) {
        pendingByButtonRef.current.set(pending.buttonKey, remaining);
      } else {
        pendingByButtonRef.current.delete(pending.buttonKey);
        setPendingButtonsState((current) => {
          if (
            current.connectionEpoch !== connectionEpoch ||
            !current.values.has(pending.buttonKey)
          ) {
            return current;
          }
          const next = new Set(current.values);
          next.delete(pending.buttonKey);
          return { connectionEpoch, values: next };
        });
      }
      if (!pending.suppressResult) {
        setInvokeResultState({ connectionEpoch, value: result });
      }
      if (result.code === "stale-screen") {
        setDefinitionState((current) =>
          current?.connectionEpoch === connectionEpoch &&
          current.value?.id === pending.screenId &&
          current.value.revision === pending.screenRevision
            ? null
            : current,
        );
      }
      return !pending.suppressResult;
    },
    [connectionEpoch],
  );

  const invokeCustomScreenButton = useCallback(
    (
      screenId: string,
      screenRevision: string,
      buttonId: string,
      enabled?: boolean,
      suppressResult = false,
    ) => {
      if (state !== "paired") {
        return;
      }

      const operationId = createLocalId();
      const sent = send({
        type: "custom.screen.invoke",
        operationId,
        screenId,
        screenRevision,
        buttonId,
        ...(enabled === undefined ? {} : { enabled }),
      });
      if (sent === false) {
        if (!suppressResult) {
          setInvokeResultState({
            connectionEpoch,
            value: {
              type: "custom.screen.invoke.result",
              operationId,
              screenId,
              buttonId,
              succeeded: false,
              code: "VAIR-CUSTOM-SCREEN-INVOKE-SEND-FAILED",
              message: "Could not send the custom screen action. Try again.",
            },
          });
        }
        return;
      }
      const timeout = window.setTimeout(() => {
        completeCustomScreenInvoke({
          type: "custom.screen.invoke.result",
          operationId,
          screenId,
          buttonId,
          succeeded: false,
          code: "VAIR-CUSTOM-SCREEN-INVOKE-TIMEOUT",
          message: "The PC did not confirm the action. Check the PC before retrying.",
        });
      }, 30_000);
      const buttonKey = screenRevisionPrefix(screenId, screenRevision) + buttonId;
      pendingInvokesRef.current.set(operationId, {
        buttonId,
        buttonKey,
        connectionEpoch,
        screenId,
        screenRevision,
        suppressResult,
        timeout,
      });
      const buttonCount = pendingByButtonRef.current.get(buttonKey) ?? 0;
      pendingByButtonRef.current.set(buttonKey, buttonCount + 1);
      if (buttonCount === 0) {
        setPendingButtonsState((current) => ({
          connectionEpoch,
          values: new Set(current.connectionEpoch === connectionEpoch ? current.values : []).add(
            buttonKey,
          ),
        }));
      }
    },
    [completeCustomScreenInvoke, connectionEpoch, send, state],
  );

  const isCurrentConnection = state === "paired";
  const definition =
    isCurrentConnection &&
    definitionState?.connectionEpoch === connectionEpoch &&
    definitionState.catalogRevision === catalogRevision
      ? definitionState.value
      : null;
  const getResult =
    isCurrentConnection &&
    getResultState?.connectionEpoch === connectionEpoch &&
    getResultState.catalogRevision === catalogRevision
      ? getResultState.value
      : null;
  const invokeResult =
    isCurrentConnection && invokeResultState?.connectionEpoch === connectionEpoch
      ? invokeResultState.value
      : null;
  const pendingButtonIds = useMemo(() => {
    if (
      !definition ||
      !isCurrentConnection ||
      pendingButtonsState.connectionEpoch !== connectionEpoch
    ) {
      return emptyPendingButtons;
    }
    const prefix = screenRevisionPrefix(definition.id, definition.revision);
    const buttonIds = new Set<string>();
    for (const key of pendingButtonsState.values) {
      if (key.startsWith(prefix)) {
        buttonIds.add(key.slice(prefix.length));
      }
    }
    return buttonIds;
  }, [connectionEpoch, definition, isCurrentConnection, pendingButtonsState]);

  return {
    completeCustomScreenGet,
    completeCustomScreenInvoke,
    customScreenDefinition: definition,
    customScreenGetResult: getResult,
    customScreenInvokeResult: invokeResult,
    invokeCustomScreenButton,
    pendingCustomScreenButtonIds: pendingButtonIds,
    rejectCustomScreenGet,
    requestCustomScreen,
  };
}
