import { useId, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type {
  UrlOpenCapability,
  UrlOpenResultMessage,
} from "../../../foundation/protocol/messages";
import { useRefreshHold } from "../../../foundation/pwa/refreshActivity";
import { validateUrlDraft } from "./urlOpenValidation";
import { InfoButton } from "../../../ui/overlays/InfoButton";
import { ModalDialog } from "../../../ui/overlays/ModalDialog";
import { RemoteButton } from "./RemoteButton";

interface RemoteUrlControlProps {
  sessionId: string;
  isConnected: boolean;
  onUrlOpen: (url: string) => string | null;
  pendingUrlOpen: boolean;
  urlOpenCapability: UrlOpenCapability | undefined;
  urlOpenResult: UrlOpenResultMessage | null;
}

export function RemoteUrlControl({
  sessionId,
  isConnected,
  onUrlOpen,
  pendingUrlOpen,
  urlOpenCapability,
  urlOpenResult,
}: RemoteUrlControlProps) {
  const [openedSession, setOpenedSession] = useState<string | null>(null);
  const isUrlDialogOpen = isConnected && openedSession === sessionId;
  if (openedSession !== null && !isUrlDialogOpen) {
    setOpenedSession(null);
  }
  const [urlDraft, setUrlDraft] = useState("");
  const [unsent, setUnsent] = useState(false);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const urlValidationId = useId();
  const urlValidation = validateUrlDraft(urlDraft);
  const visibleUrlOpenResult = urlOpenResult?.operationId === submitted ? urlOpenResult : null;
  if (unsent && visibleUrlOpenResult?.succeeded) {
    setUnsent(false);
  }
  useRefreshHold(isUrlDialogOpen && (pendingUrlOpen || unsent));
  const editDraft = (value: string) => {
    setUrlDraft(value);
    setUnsent(value.trim().length > 0);
    setSubmitted(null);
    setSendFailed(false);
  };
  const closeUrlDialog = () => {
    if (!pendingUrlOpen) {
      setOpenedSession(null);
    }
  };

  return (
    <>
      <RemoteButton
        label="Open URL"
        onClick={() => {
          if (isConnected) {
            setOpenedSession(sessionId);
          }
        }}
      >
        <ExternalLink aria-hidden="true" />
        <span>Open URL</span>
      </RemoteButton>
      {isUrlDialogOpen && (
        <ModalDialog
          actions={
            <>
              {urlOpenCapability?.canOpen && (
                <button
                  type="submit"
                  className="remote-url-dialog-primary"
                  disabled={pendingUrlOpen || !urlValidation.valid}
                >
                  <ExternalLink aria-hidden="true" />
                  <span>
                    {pendingUrlOpen
                      ? "Opening…"
                      : sendFailed || visibleUrlOpenResult?.succeeded === false
                        ? "Retry"
                        : "Open"}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={pendingUrlOpen || urlDraft.length === 0}
                onClick={() => {
                  editDraft("");
                }}
              >
                Clear
              </button>
              <button type="button" onClick={closeUrlDialog} disabled={pendingUrlOpen}>
                Close
              </button>
            </>
          }
          actionsClassName="remote-url-dialog-actions"
          className="remote-url-dialog"
          dismissLabel="Close"
          formClassName="remote-url-dialog-form"
          initialFocusRef={urlInputRef}
          isOpen={isUrlDialogOpen}
          landscapeSize="wide"
          noValidate
          onClose={closeUrlDialog}
          onSubmit={(event) => {
            event.preventDefault();
            if (!pendingUrlOpen && urlOpenCapability?.canOpen && urlValidation.valid) {
              const id = onUrlOpen(urlDraft);
              setSubmitted(id);
              setSendFailed(id === null);
            }
            return false;
          }}
          title="Open URL on PC"
          titleAccessory={
            <InfoButton
              title="Opening URLs on PC"
              size="detailed"
              description="Enter a web address to open once in the PC's default browser. Addresses without a scheme use HTTPS. Only HTTP and HTTPS are supported. Voltura Air does not choose or fall back to a specific browser."
            />
          }
        >
          {!urlOpenCapability && (
            <p className="remote-url-feedback error" role="alert">
              Update the Windows host to open web addresses.
            </p>
          )}
          {urlOpenCapability && !urlOpenCapability.canOpen && (
            <p className="remote-url-feedback error" role="alert">
              Allow URL opening in the PC permissions first.
            </p>
          )}
          {urlOpenCapability?.canOpen && (
            <label>
              <span>Web address</span>
              <input
                ref={urlInputRef}
                id="remote-url-draft"
                name="url"
                type="url"
                inputMode="url"
                autoComplete="url"
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="go"
                spellCheck={false}
                maxLength={2048}
                placeholder="example.com"
                value={urlDraft}
                aria-describedby={
                  !urlValidation.valid && urlDraft.trim() ? urlValidationId : undefined
                }
                aria-invalid={!urlValidation.valid && urlDraft.trim() ? true : undefined}
                onChange={(event) => {
                  editDraft(event.target.value);
                }}
              />
            </label>
          )}
          {urlOpenCapability?.canOpen && !urlValidation.valid && urlDraft.trim() && (
            <p id={urlValidationId} className="remote-url-feedback error" role="alert">
              {urlValidation.message}
            </p>
          )}
          {pendingUrlOpen && (
            <p className="remote-url-feedback pending" role="status">
              Waiting for the PC.
            </p>
          )}
          {urlOpenCapability?.canOpen && !pendingUrlOpen && sendFailed && (
            <p className="remote-url-feedback error" role="alert">
              Could not send the web address. Reconnect and try again.
            </p>
          )}
          {urlOpenCapability?.canOpen && !pendingUrlOpen && visibleUrlOpenResult && (
            <p
              className={`remote-url-feedback ${visibleUrlOpenResult.succeeded ? "success" : "error"}`}
              role={visibleUrlOpenResult.succeeded ? "status" : "alert"}
            >
              {visibleUrlOpenResult.message}
            </p>
          )}
        </ModalDialog>
      )}
    </>
  );
}
