import { ClipboardPaste, Keyboard, MousePointer2, Send } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./text-transfer.css";
import {
  canReadTextFromDeviceClipboard,
  readTextFromDeviceClipboard,
} from "../../../foundation/platform/deviceClipboard";
import {
  maxTextTransferLength,
  type TextSendResultMessage,
  type TextTransferTarget,
} from "../../../foundation/protocol/messages";
import type { SavedTextSnippet } from "../../../foundation/settings/textSnippets";
import { InfoButton } from "../../../ui/overlays/InfoButton";
import {
  KeyboardInputModeButtons,
  type KeyboardInputMode,
} from "../keyboard/KeyboardInputModeButtons";
import { SavedTextSnippets } from "./SavedTextSnippets";

const longTextConfirmationThreshold = 2000;

function draftOffsetForTextareaSelection(draft: string, selectionOffset: number): number {
  // The textarea counts CRLF as one character, while the draft preserves both.
  let draftOffset = selectionOffset;
  for (let i = 0; i < draftOffset; i += 1) {
    if (draft[i] === "\r" && draft[i + 1] === "\n") {
      draftOffset += 1;
      i += 1;
    }
  }
  return draftOffset;
}

interface TextTransferModeProps {
  clearAfterSending: boolean;
  clientId: string;
  draft: string;
  leftHandedButtons: boolean;
  onClearAfterSendingChange: (value: boolean) => void;
  onDraftChange: (value: string) => void;
  onPointerButtonClick: (button: "left" | "right") => void;
  onTouchCancel: React.TouchEventHandler<HTMLDivElement>;
  onTouchEnd: React.TouchEventHandler<HTMLDivElement>;
  onTouchMove: React.TouchEventHandler<HTMLDivElement>;
  onTouchStart: React.TouchEventHandler<HTMLDivElement>;
  pending: boolean;
  requestTextTransfer: (text: string, sendEnter?: boolean) => string | null;
  result: TextSendResultMessage | null;
  supported: boolean;
  target?: TextTransferTarget | undefined;
}

export function TextTransferMode(props: TextTransferModeProps) {
  const { clearAfterSending, onDraftChange, result } = props;
  const [snippetCopyFeedback, setSnippetCopyFeedback] = useState<{ name: string } | null>(null);
  const [phoneClipboardFeedback, setPhoneClipboardFeedback] = useState<{
    message: string;
    tone: "error" | "success";
  } | null>(null);
  const [phoneClipboardPending, setPhoneClipboardPending] = useState(false);
  const [canPasteFromPhone] = useState(canReadTextFromDeviceClipboard);
  const [isEditing, setIsEditing] = useState(true);
  const [clipboardContext, setClipboardContext] = useState({ clientId: props.clientId, isEditing });
  if (clipboardContext.clientId !== props.clientId || clipboardContext.isEditing !== isEditing) {
    setClipboardContext({ clientId: props.clientId, isEditing });
    setPhoneClipboardPending(false);
    setPhoneClipboardFeedback(null);
  }
  const [keyboardInputMode, setKeyboardInputMode] = useState<KeyboardInputMode>("text");
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const draftRevision = useRef(0);
  const draftRef = useRef(props.draft);
  const mountedRef = useRef(true);
  const phoneClipboardPendingRef = useRef(false);
  const clipboardGenerationRef = useRef(0);
  const editingRef = useRef(isEditing);
  const pendingClearOperation = useRef<{
    operationId: string;
    submittedText: string;
    clearAfterSending: boolean;
    draftRevision: number;
  } | null>(null);
  const target = props.target ?? {
    mode: "focused" as const,
    displayName: "Currently focused application",
    available: props.supported,
  };
  const draftTooLong = props.draft.length > maxTextTransferLength;
  const canSend =
    props.supported &&
    target.available &&
    !props.pending &&
    props.draft.length > 0 &&
    !draftTooLong;
  const clickButtons = props.leftHandedButtons
    ? [
        { label: "Right", button: "right" as const },
        { label: "Left", button: "left" as const },
      ]
    : [
        { label: "Left", button: "left" as const },
        { label: "Right", button: "right" as const },
      ];
  const destinationGuidance =
    target.mode === "focused"
      ? {
          summary: "Destination follows the active PC window.",
          title: "Focused destination",
          description: "Changing focus on the PC before sending changes where the text goes.",
        }
      : target.mode === "clipboard"
        ? {
            summary: "Text is copied for manual paste.",
            title: "Windows clipboard",
            description:
              "Voltura Air does not paste automatically. Open the destination on the PC and paste when ready.",
          }
        : {
            summary: "The PC creates a new item or draft.",
            title: "Managed destination",
            description:
              "Before pasting, Voltura Air verifies that the intended window is in the foreground. If it cannot confirm that, the text stays on the Windows clipboard for manual paste.",
          };

  useEffect(() => {
    mountedRef.current = true;
    const retire = () => {
      clipboardGenerationRef.current += 1;
      phoneClipboardPendingRef.current = false;
      setPhoneClipboardPending(false);
    };
    window.addEventListener("pagehide", retire);
    return () => {
      mountedRef.current = false;
      clipboardGenerationRef.current += 1;
      phoneClipboardPendingRef.current = false;
      window.removeEventListener("pagehide", retire);
    };
  }, []);

  useLayoutEffect(() => {
    clipboardGenerationRef.current += 1;
    phoneClipboardPendingRef.current = false;
    pendingClearOperation.current = null;
  }, [props.clientId]);

  useLayoutEffect(() => {
    editingRef.current = isEditing;
    if (!isEditing) {
      clipboardGenerationRef.current += 1;
      phoneClipboardPendingRef.current = false;
    }
  }, [isEditing]);

  useLayoutEffect(() => {
    draftRef.current = props.draft;
    draftRevision.current += 1;
  }, [props.draft]);

  useEffect(() => {
    const pendingClear = pendingClearOperation.current;
    if (!result || result.operationId !== pendingClear?.operationId) {
      return;
    }

    pendingClearOperation.current = null;
    if (
      result.succeeded &&
      pendingClear.clearAfterSending &&
      props.draft === pendingClear.submittedText &&
      draftRevision.current === pendingClear.draftRevision
    ) {
      setPhoneClipboardFeedback(null);
      onDraftChange("");
    }
  }, [onDraftChange, props.draft, result]);

  useEffect(() => {
    if (!snippetCopyFeedback) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setSnippetCopyFeedback(null);
    }, 1000);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [snippetCopyFeedback]);

  const send = (sendEnter: boolean) => {
    if (
      !canSend ||
      (props.draft.length >= longTextConfirmationThreshold &&
        !window.confirm(
          `Send ${props.draft.length.toLocaleString()} characters to the PC? Check that the correct application has focus before continuing.`,
        ))
    ) {
      return;
    }

    const operationId = props.requestTextTransfer(props.draft, sendEnter);
    if (operationId) {
      pendingClearOperation.current = {
        operationId,
        submittedText: props.draft,
        clearAfterSending,
        draftRevision: draftRevision.current,
      };
    }
  };

  const loadSnippet = (snippet: SavedTextSnippet) => {
    setPhoneClipboardFeedback(null);
    props.onDraftChange(snippet.text);
    setSnippetCopyFeedback({ name: snippet.name });
  };

  const pasteFromPhone = async () => {
    const editor = editorRef.current;
    if (!editor || phoneClipboardPendingRef.current) {
      return;
    }

    const previousFocus = document.activeElement;
    const sourceText = props.draft;
    const sourceRevision = draftRevision.current;
    const selectionStart = editor.selectionStart;
    const selectionEnd = editor.selectionEnd;
    const generation = ++clipboardGenerationRef.current;
    phoneClipboardPendingRef.current = true;
    setPhoneClipboardPending(true);
    setPhoneClipboardFeedback(null);

    const result = await readTextFromDeviceClipboard();
    if (!mountedRef.current || generation !== clipboardGenerationRef.current) {
      return;
    }

    phoneClipboardPendingRef.current = false;
    setPhoneClipboardPending(false);

    if (result.status !== "success") {
      const message =
        result.status === "empty"
          ? "This device's clipboard has no text."
          : result.status === "denied"
            ? "This device did not allow clipboard reading. Try again or use the browser's paste action."
            : "Could not read this device's clipboard. Try again or use the browser's paste action.";
      setPhoneClipboardFeedback({ message, tone: "error" });
      return;
    }

    if (
      draftRevision.current !== sourceRevision ||
      draftRef.current !== sourceText ||
      editor.selectionStart !== selectionStart ||
      editor.selectionEnd !== selectionEnd
    ) {
      setPhoneClipboardFeedback({
        message: "The draft changed. Paste from this device's clipboard again.",
        tone: "error",
      });
      return;
    }

    const draftStart = draftOffsetForTextareaSelection(sourceText, selectionStart);
    const draftEnd = draftOffsetForTextareaSelection(sourceText, selectionEnd);
    const textBeforeCaret = sourceText.slice(0, draftStart) + result.text;
    const nextText = textBeforeCaret + sourceText.slice(draftEnd);
    if (nextText.length > maxTextTransferLength) {
      setPhoneClipboardFeedback({
        message: `Pasting would exceed the ${maxTextTransferLength.toLocaleString()} character limit.`,
        tone: "error",
      });
      return;
    }

    const nextCaret = textBeforeCaret.replaceAll("\r\n", "\n").length;
    const expectedRevision = sourceRevision + (nextText === sourceText ? 0 : 1);
    props.onDraftChange(nextText);
    setPhoneClipboardFeedback({
      message: "Text from this device's clipboard pasted.",
      tone: "success",
    });
    window.requestAnimationFrame(() => {
      const nextEditor = editorRef.current;
      if (
        !nextEditor ||
        (document.activeElement !== previousFocus && document.activeElement !== document.body) ||
        !mountedRef.current ||
        !editingRef.current ||
        generation !== clipboardGenerationRef.current ||
        draftRevision.current !== expectedRevision
      ) {
        return;
      }
      nextEditor.focus({ preventScroll: true });
      nextEditor.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const focusEditor = (inputMode = keyboardInputMode) => {
    setKeyboardInputMode(inputMode);
    setIsEditing(true);
    const editor = editorRef.current;
    if (!editor) {
      return;
    }

    editor.readOnly = false;
    editor.inputMode = inputMode;
    editor.focus({ preventScroll: true });
    window.requestAnimationFrame(() => {
      const currentEditor = editorRef.current;
      if (
        currentEditor !== editor ||
        document.activeElement !== editor ||
        !editingRef.current ||
        currentEditor.inputMode !== inputMode
      ) {
        return;
      }

      currentEditor.inputMode = inputMode;
      currentEditor.focus({ preventScroll: true });
    });
  };

  const useAsTouchpad = () => {
    setIsEditing(false);
    editorRef.current?.blur();
  };

  const stopTouchPropagation: React.TouchEventHandler<HTMLElement> = (event) => {
    event.stopPropagation();
  };

  return (
    <section className="text-transfer-mode">
      <header className="tool-page-header">
        <div>
          <h1>Send text to PC</h1>
          <p>
            {!target.available && props.supported
              ? "Check the text destination on your PC."
              : target.mode === "focused"
                ? "Text will be sent to the currently focused application."
                : target.mode === "clipboard"
                  ? "Text will be copied to the Windows clipboard."
                  : `Text will be sent to ${target.displayName}.`}
          </p>
        </div>
      </header>

      <div className="text-transfer-warning text-transfer-warning-with-info">
        {!target.available && props.supported ? (
          <span role="alert">{target.displayName} is unavailable.</span>
        ) : (
          <span>{destinationGuidance.summary}</span>
        )}
        <InfoButton
          title={destinationGuidance.title}
          description={destinationGuidance.description}
        />
      </div>

      <div className="text-transfer-editor">
        <div className="text-transfer-editor-heading">
          <label htmlFor="text-transfer-draft">Text to send</label>
          {isEditing && canPasteFromPhone && (
            <button
              type="button"
              disabled={phoneClipboardPending}
              onClick={() => {
                void pasteFromPhone();
              }}
            >
              <ClipboardPaste aria-hidden="true" />
              <span>
                {phoneClipboardPending
                  ? "Reading this device's clipboard…"
                  : "Paste from this device's clipboard"}
              </span>
            </button>
          )}
        </div>
        <div
          className={`text-transfer-editor-surface${isEditing ? " is-editing" : ""}${snippetCopyFeedback ? " snippet-copied" : ""}`}
          onContextMenu={(event) => {
            if (!isEditing) {
              event.preventDefault();
            }
          }}
          onTouchCancel={isEditing ? undefined : props.onTouchCancel}
          onTouchEnd={isEditing ? undefined : props.onTouchEnd}
          onTouchMove={isEditing ? undefined : props.onTouchMove}
          onTouchStart={isEditing ? undefined : props.onTouchStart}
        >
          <div className="text-transfer-editor-toolbar">
            <div className="text-transfer-editor-mode segmented-control" aria-label="Text box mode">
              <button
                type="button"
                className={isEditing ? "active" : ""}
                aria-label="Use device keyboard"
                aria-pressed={isEditing}
                onClick={(event) => {
                  event.stopPropagation();
                  focusEditor();
                }}
                onTouchCancel={stopTouchPropagation}
                onTouchEnd={stopTouchPropagation}
                onTouchMove={stopTouchPropagation}
                onTouchStart={stopTouchPropagation}
              >
                <Keyboard aria-hidden="true" />
                {!isEditing && <span>Keyboard</span>}
              </button>
              <button
                type="button"
                className={!isEditing ? "active" : ""}
                aria-label="Touchpad"
                aria-pressed={!isEditing}
                onClick={useAsTouchpad}
                onTouchCancel={stopTouchPropagation}
                onTouchEnd={stopTouchPropagation}
                onTouchMove={stopTouchPropagation}
                onTouchStart={stopTouchPropagation}
              >
                <MousePointer2 aria-hidden="true" />
                {isEditing && <span>Touchpad</span>}
              </button>
            </div>
            {isEditing && (
              <div
                className="text-transfer-keyboard-type"
                onPointerDown={(event) => {
                  event.stopPropagation();
                }}
              >
                <KeyboardInputModeButtons
                  inputMode={keyboardInputMode}
                  onInputModeChange={focusEditor}
                />
              </div>
            )}
          </div>
          {!isEditing && (
            <div className="text-transfer-touchpad-hint" aria-hidden="true">
              <MousePointer2 />
            </div>
          )}
          <textarea
            id="text-transfer-draft"
            ref={editorRef}
            autoCapitalize="sentences"
            inputMode={keyboardInputMode}
            maxLength={maxTextTransferLength}
            aria-invalid={draftTooLong || undefined}
            aria-describedby={draftTooLong ? "text-transfer-draft-limit" : undefined}
            placeholder={isEditing ? "Type or paste text here…" : undefined}
            readOnly={!isEditing}
            value={props.draft}
            onChange={(event) => {
              setPhoneClipboardFeedback(null);
              props.onDraftChange(event.target.value);
            }}
            tabIndex={isEditing ? 0 : -1}
            onPointerDown={(event) => {
              if (!isEditing) {
                event.preventDefault();
              }
            }}
          />
        </div>
        {draftTooLong && (
          <p
            id="text-transfer-draft-limit"
            className="text-transfer-clipboard-feedback error"
            role="alert"
          >
            Shorten the draft before sending. The limit is {maxTextTransferLength.toLocaleString()}{" "}
            UTF-16 units. Some emoji count as more than one.
          </p>
        )}
        {snippetCopyFeedback && (
          <span className="visually-hidden" role="status">
            {snippetCopyFeedback.name} copied to the text box.
          </span>
        )}
        {phoneClipboardFeedback && (
          <p
            className={`text-transfer-clipboard-feedback ${phoneClipboardFeedback.tone}`}
            role={phoneClipboardFeedback.tone === "success" ? "status" : "alert"}
          >
            {phoneClipboardFeedback.message}
          </p>
        )}
      </div>

      {isEditing ? (
        <>
          <div className="text-transfer-actions">
            <button
              type="button"
              disabled={!canSend}
              onClick={() => {
                send(false);
              }}
            >
              <Send aria-hidden="true" />
              <span>{props.pending ? "Waiting for PC…" : "Send text"}</span>
            </button>
            <button
              type="button"
              disabled={!canSend}
              onClick={() => {
                send(true);
              }}
            >
              <span>{props.pending ? "Waiting for PC…" : "Send text + Enter"}</span>
            </button>
          </div>

          <label className="toggle-row text-transfer-clear-setting">
            <span>Clear after sending</span>
            <input
              type="checkbox"
              checked={props.clearAfterSending}
              onChange={(event) => {
                props.onClearAfterSendingChange(event.target.checked);
              }}
            />
          </label>
        </>
      ) : (
        <div
          className="text-transfer-actions text-transfer-pointer-actions"
          aria-label="Mouse buttons"
        >
          {clickButtons.map(({ label, button }) => (
            <button
              key={button}
              type="button"
              onClick={() => {
                props.onPointerButtonClick(button);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {!props.supported && (
        <p className="text-transfer-feedback error" role="alert">
          Update the Windows host to use acknowledged text transfer.
        </p>
      )}
      {props.pending && (
        <p className="text-transfer-feedback pending" role="status">
          Waiting for the PC.
        </p>
      )}
      {!props.pending && props.result && (
        <p
          className={`text-transfer-feedback ${props.result.succeeded ? "success" : "error"}`}
          role={props.result.succeeded ? "status" : "alert"}
        >
          {props.result.message}
        </p>
      )}

      {isEditing && (
        <SavedTextSnippets
          key={props.clientId}
          clientId={props.clientId}
          draft={props.draft}
          onLoadSnippet={loadSnippet}
        />
      )}
    </section>
  );
}
