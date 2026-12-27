import { useLayoutEffect, useRef, useState } from "react";
import type { TextSendResultMessage } from "../../foundation/protocol/messages";
import { useRefreshHold } from "../../foundation/pwa/refreshActivity";

interface TransferEditor {
  clientId: string;
  draft: string;
  onDraftChange: (text: string) => void;
  clearAfterSending: boolean;
  requestTextTransfer: (text: string, sendEnter?: boolean) => string | null;
  result: TextSendResultMessage | null;
}

// Keep the acknowledgement with the draft, even while the editor is off screen.
export function useDraftSubmission(
  {
    clientId,
    draft,
    onDraftChange,
    clearAfterSending,
    requestTextTransfer,
    result,
  }: TransferEditor,
  connectionEpoch?: number,
) {
  const pendingClear = useRef<string | null>(null);
  useLayoutEffect(() => {
    pendingClear.current = null;
  }, [clientId, connectionEpoch, draft]);
  useLayoutEffect(() => {
    if (!result || result.operationId !== pendingClear.current) {
      return;
    }
    pendingClear.current = null;
    if (result.succeeded) {
      onDraftChange("");
    }
  }, [onDraftChange, result]);
  return (text: string, sendEnter?: boolean) => {
    const id = requestTextTransfer(text, sendEnter);
    if (id) {
      pendingClear.current = clearAfterSending && text === draft ? id : null;
    }
    return id;
  };
}

export function useModeDrafts(
  connection: {
    clientId: string;
    activePc: { id: string } | null;
    connectionEpoch: number;
    requestTextTransfer: TransferEditor["requestTextTransfer"];
    textTransferResult: TextSendResultMessage | null;
  },
  clearAfterSending: boolean,
) {
  const keyboard = useState("");
  const dictation = useState("");
  const [draft, onDraftChange] = useState("");
  const pc = connection.activePc?.id;
  const [owner, setOwner] = useState({ client: connection.clientId, pc });
  if (owner.client !== connection.clientId || owner.pc !== pc) {
    setOwner({ client: connection.clientId, pc });
    keyboard[1]("");
    dictation[1]("");
    onDraftChange("");
  }
  useRefreshHold(Boolean(draft || dictation[0] || keyboard[0]));
  const requestTextTransfer = useDraftSubmission(
    {
      clientId: connection.clientId,
      draft,
      onDraftChange,
      clearAfterSending,
      requestTextTransfer: connection.requestTextTransfer,
      result: connection.textTransferResult,
    },
    connection.connectionEpoch,
  );
  return { keyboard, dictation, draft, onDraftChange, requestTextTransfer };
}
