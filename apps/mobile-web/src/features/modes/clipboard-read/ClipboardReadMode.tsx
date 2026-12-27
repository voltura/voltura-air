import { ClipboardPaste, Copy, Scissors } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import "./clipboard-read.css";
import {
  canCopyTextToClipboard,
  copyTextToClipboard,
} from "../../../foundation/diagnostics/mobileDiagnostics";
import {
  canWriteDeferredTextToDeviceClipboard,
  writeDeferredTextToDeviceClipboard,
} from "../../../foundation/platform/deviceClipboard";
import type { ClipboardGetResultMessage } from "../../../foundation/protocol/messages";
import type { SavedTextSnippet } from "../../../foundation/settings/textSnippets";
import type { AppToastMessage } from "../../../ui/feedback/AppToast";
import { InfoButton } from "../../../ui/overlays/InfoButton";
import { InfoDialog } from "../../../ui/overlays/InfoDialog";
import { SavedTextSnippets } from "../text-transfer/SavedTextSnippets";

interface ClipboardReadModeProps {
  clientId: string;
  permission: boolean | undefined;
  pending: boolean;
  result: ClipboardGetResultMessage | null;
  text: string;
  onCancelGetTextForDevice: () => void;
  onCopyFeedback: (feedback: AppToastMessage) => void;
  onGetText: () => void;
  onGetTextForDevice: () => Promise<ClipboardGetResultMessage> | null;
  onLoadSnippet: (snippet: SavedTextSnippet) => void;
  onTextChange: (text: string) => void;
}

interface TextSelection {
  clientId: string;
  end: number;
  sourceText: string;
  start: number;
}

export function ClipboardReadMode({
  clientId,
  permission,
  pending,
  result,
  text: clipboardText,
  onCancelGetTextForDevice,
  onCopyFeedback,
  onGetText,
  onGetTextForDevice,
  onLoadSnippet,
  onTextChange,
}: ClipboardReadModeProps) {
  const getButtonRef = useRef<HTMLButtonElement>(null);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  // Selection offsets are based on the textarea's normalized line endings.
  const text = clipboardText.replace(/\r\n?/g, "\n");
  const [dismissedErrorResult, setDismissedErrorResult] =
    useState<ClipboardGetResultMessage | null>(null);
  const [areSnippetsVisible, setAreSnippetsVisible] = useState(false);
  const [isCopyAvailable] = useState(canCopyTextToClipboard);
  const [isDeviceCopyAvailable] = useState(canWriteDeferredTextToDeviceClipboard);
  const deviceCopyGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const selectionGenerationRef = useRef(0);
  const pendingCutRef = useRef<{ generation: number; offset: number; text: string } | null>(null);
  const cancelDeviceCopyRef = useRef(onCancelGetTextForDevice);
  useLayoutEffect(() => {
    cancelDeviceCopyRef.current = onCancelGetTextForDevice;
  }, [onCancelGetTextForDevice]);
  const [textSelection, setTextSelection] = useState<TextSelection | null>(null);
  const isAllowed = permission === true;
  if (textSelection && (textSelection.sourceText !== text || textSelection.clientId !== clientId)) {
    setTextSelection(null);
  }
  const hasTextSelection =
    textSelection?.clientId === clientId &&
    textSelection.sourceText === text &&
    textSelection.end > textSelection.start;

  const isErrorDialogOpen = result !== null && !result.succeeded && result !== dismissedErrorResult;

  useLayoutEffect(() => {
    mountedRef.current = true;
    const retire = () => {
      deviceCopyGenerationRef.current += 1;
      selectionGenerationRef.current += 1;
      pendingCutRef.current = null;
      cancelDeviceCopyRef.current();
    };
    window.addEventListener("pagehide", retire);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", retire);
      retire();
    };
  }, [clientId, isAllowed]);

  useLayoutEffect(() => {
    const pendingCut = pendingCutRef.current;
    pendingCutRef.current = null;
    const generation = selectionGenerationRef.current;
    selectionGenerationRef.current += 1;
    if (pendingCut?.text === text && pendingCut.generation === generation) {
      const textArea = textAreaRef.current;
      textArea?.focus({ preventScroll: true });
      textArea?.setSelectionRange(pendingCut.offset, pendingCut.offset);
    }
  }, [text]);

  const closeErrorDialog = () => {
    setDismissedErrorResult(result);
    getButtonRef.current?.focus({ preventScroll: true });
  };

  const selectAllText = () => {
    const textArea = textAreaRef.current;
    if (!textArea) {
      return;
    }

    selectionGenerationRef.current += 1;
    textArea.focus({ preventScroll: true });
    textArea.select();
    setTextSelection({ clientId, start: 0, end: text.length, sourceText: text });
  };

  const recordTextSelection = () => {
    selectionGenerationRef.current += 1;
    const textArea = textAreaRef.current;
    if (!textArea || textArea.selectionStart === textArea.selectionEnd) {
      setTextSelection(null);
      return;
    }

    setTextSelection({
      clientId,
      start: textArea.selectionStart,
      end: textArea.selectionEnd,
      sourceText: text,
    });
  };

  const clearAllText = () => {
    selectionGenerationRef.current += 1;
    setTextSelection(null);
    onTextChange("");
  };

  const cutSelectedText = () => {
    if (!hasTextSelection || !textSelection) {
      return;
    }

    const selectionStart = textSelection.start;
    const nextText = text.slice(0, selectionStart) + text.slice(textSelection.end);
    pendingCutRef.current = {
      generation: ++selectionGenerationRef.current,
      offset: selectionStart,
      text: nextText,
    };
    setTextSelection(null);
    onTextChange(nextText);
  };

  const copySelectedText = async () => {
    if (!hasTextSelection || !textSelection) {
      return;
    }

    const selectionStart = textSelection.start;
    const selectionEnd = textSelection.end;
    const generation = ++selectionGenerationRef.current;
    const previousFocus = document.activeElement;
    const result = await copyTextToClipboard(text.slice(selectionStart, selectionEnd));
    if (!mountedRef.current || selectionGenerationRef.current !== generation) {
      return;
    }
    if (result === "manual") {
      onCopyFeedback({
        message: "Could not copy automatically. Try Copy again or use your browser's copy action.",
        tone: "error",
      });
      return;
    }

    onCopyFeedback({ message: "Selected text copied.", tone: "success" });

    const textArea = textAreaRef.current;
    if (!textArea || document.activeElement !== previousFocus) {
      return;
    }

    textArea.focus({ preventScroll: true });
    textArea.setSelectionRange(selectionStart, selectionEnd);
  };

  const copyPcClipboardToDevice = () => {
    const generation = ++deviceCopyGenerationRef.current;
    const pcClipboardResult = onGetTextForDevice();
    if (!pcClipboardResult) {
      onCopyFeedback({
        message: "Could not request PC clipboard text. Reconnect and try again.",
        tone: "error",
      });
      return;
    }

    const clipboardItemText = pcClipboardResult.then((pcResult) => {
      if (deviceCopyGenerationRef.current !== generation) {
        throw new Error("A newer device clipboard request replaced this request.");
      }

      if (!pcResult.succeeded || typeof pcResult.text !== "string") {
        throw new Error("PC clipboard text was unavailable.");
      }

      return new Blob([pcResult.text], { type: "text/plain" });
    });
    void clipboardItemText.catch(() => undefined);
    const deviceWrite = writeDeferredTextToDeviceClipboard(clipboardItemText);
    void Promise.all([deviceWrite, pcClipboardResult]).then(([copyResult, pcResult]) => {
      if (!mountedRef.current || deviceCopyGenerationRef.current !== generation) {
        return;
      }

      if (!pcResult.succeeded || typeof pcResult.text !== "string") {
        onCopyFeedback({
          message: `Could not get PC clipboard text. ${pcResult.message}`,
          tone: "error",
        });
      } else if (copyResult.status === "copied") {
        onCopyFeedback({
          message: "PC clipboard text is now in this device's clipboard.",
          tone: "success",
        });
      } else {
        onCopyFeedback({
          message:
            copyResult.status === "denied"
              ? "This device did not allow clipboard writing. Try again or use the visible text box."
              : "Could not write PC clipboard text to this device's clipboard. Try again or use the visible text box.",
          tone: "error",
        });
      }
    });
  };

  return (
    <section className={`clipboard-read-mode${areSnippetsVisible ? " snippets-visible" : ""}`}>
      <div className="clipboard-read-main">
        <header className="tool-page-header">
          <div>
            <div className="clipboard-read-title-row">
              <h1>Get text from PC</h1>
              <InfoButton
                description={
                  isDeviceCopyAvailable
                    ? "Get PC clipboard text into the visible box, or explicitly get fresh PC clipboard text directly into this device's clipboard."
                    : "Press the button to fetch the PC's current clipboard text. Voltura Air does not write to this device's clipboard."
                }
                size="detailed"
                title="Get text from PC"
              />
            </div>
            <p>Fetch text from the PC clipboard into this page.</p>
          </div>
        </header>

        {!isAllowed && (
          <p className="clipboard-read-guidance error" role="alert">
            Clipboard access is blocked by the host. Enable the permission in the host settings or
            this device's details.
          </p>
        )}

        <div className="clipboard-read-actions">
          <button
            ref={getButtonRef}
            type="button"
            className="clipboard-read-button"
            disabled={!isAllowed || pending}
            onClick={onGetText}
          >
            <ClipboardPaste aria-hidden="true" />
            <span>
              {pending ? "Getting PC clipboard text…" : "Get PC clipboard text into this box"}
            </span>
          </button>
          {isDeviceCopyAvailable && (
            <button
              type="button"
              className="clipboard-read-button"
              disabled={!isAllowed}
              onClick={copyPcClipboardToDevice}
            >
              <Copy aria-hidden="true" />
              <span>Get PC clipboard text into this device's clipboard</span>
            </button>
          )}
          <button
            type="button"
            className="clipboard-read-button"
            aria-pressed={areSnippetsVisible}
            onClick={() => {
              setAreSnippetsVisible((visible) => !visible);
            }}
          >
            <span>{areSnippetsVisible ? "Hide snippets" : "Show snippets"}</span>
          </button>
        </div>

        <div className="clipboard-read-text">
          <div className="clipboard-read-text-header">
            <label htmlFor="clipboard-read-textarea">Text from PC</label>
            <div className="clipboard-read-text-actions">
              <button type="button" disabled={!text} onClick={clearAllText}>
                Clear All
              </button>
              <button type="button" disabled={!text} onClick={selectAllText}>
                Select All
              </button>
              <button type="button" disabled={!hasTextSelection} onClick={cutSelectedText}>
                <Scissors aria-hidden="true" />
                <span>Cut</span>
              </button>
              {isCopyAvailable && (
                <button
                  type="button"
                  disabled={!hasTextSelection}
                  onClick={() => {
                    void copySelectedText();
                  }}
                >
                  <Copy aria-hidden="true" />
                  <span>Copy selected text</span>
                </button>
              )}
            </div>
          </div>
          <textarea
            ref={textAreaRef}
            id="clipboard-read-textarea"
            aria-label="Text from PC"
            readOnly
            value={text}
            placeholder="Fetched text appears here. Select text to cut or copy it."
            onSelect={recordTextSelection}
          />
        </div>
      </div>

      {areSnippetsVisible && (
        <SavedTextSnippets
          key={clientId}
          clientId={clientId}
          draft={clipboardText}
          initiallyOpen
          onLoadSnippet={onLoadSnippet}
        />
      )}

      {result && !result.succeeded && (
        <InfoDialog
          title="Could not get text from PC"
          description={result.message}
          isOpen={isErrorDialogOpen}
          onClose={closeErrorDialog}
        />
      )}
    </section>
  );
}
