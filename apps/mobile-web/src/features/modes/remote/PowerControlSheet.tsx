import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Coffee,
  LockKeyhole,
  LogOut,
  Monitor,
  MonitorOff,
  Power,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AwakeCapability,
  AwakeResultMessage,
  PowerCapabilities,
  SystemPowerAction,
  SystemPowerResultMessage,
} from "../../../foundation/protocol/messages";
import { HoldToConfirmButton } from "../../../ui/overlays/HoldToConfirmButton";

interface PowerControlSheetProps {
  awake?: AwakeCapability | null;
  awakeResult?: AwakeResultMessage | null;
  capabilities: PowerCapabilities;
  onAwakeChange?: (enabled: boolean) => void;
  onAction: (action: SystemPowerAction) => boolean | void;
  onClose: () => void;
  pendingAction: SystemPowerAction | null;
  pendingAwakeChange?: boolean | null;
  result: SystemPowerResultMessage | null;
}

interface PowerActionDefinition {
  action: SystemPowerAction;
  description: string;
  destructive: boolean;
  label: string;
  requiresConfirmation?: boolean;
  warning?: string;
  Icon: typeof Power;
}

const standardActions: PowerActionDefinition[] = [
  {
    action: "lock",
    label: "Lock PC",
    description: "Lock Windows and keep your apps running.",
    destructive: false,
    Icon: LockKeyhole,
  },
  {
    action: "blackoutDisplay",
    label: "Blackout display",
    description:
      "Cover every screen with black while the PC and Voltura Air stay active. Any mouse or keyboard input restores it.",
    destructive: false,
    Icon: Monitor,
  },
  {
    action: "displayOff",
    label: "Turn off display",
    description:
      "Ask Windows to turn off display output. Some PCs also enter sleep and disconnect Voltura Air.",
    destructive: false,
    requiresConfirmation: true,
    warning:
      "Your PC may enter sleep or Modern Standby. Voltura Air cannot wake it remotely; use a physical keyboard or mouse. Windows may require sign-in after wake.",
    Icon: MonitorOff,
  },
  {
    action: "screenSaver",
    label: "Turn on screen saver",
    description: "Start the screen saver configured in Windows.",
    destructive: false,
    Icon: Sparkles,
  },
];

const destructiveActions: PowerActionDefinition[] = [
  {
    action: "signOut",
    label: "Sign out",
    description: "End this Windows session.",
    warning: "Open apps may prevent sign out or show a save prompt.",
    destructive: true,
    Icon: LogOut,
  },
  {
    action: "restart",
    label: "Restart PC",
    description: "Restart Windows now.",
    warning: "Unsaved work may be lost.",
    destructive: true,
    Icon: RotateCcw,
  },
  {
    action: "shutdown",
    label: "Shut down PC",
    description: "Turn this PC off now.",
    warning: "Unsaved work may be lost.",
    destructive: true,
    Icon: Power,
  },
];

export function PowerControlSheet({
  awake = null,
  awakeResult = null,
  capabilities,
  onAction,
  onAwakeChange = () => {
    /* Optional host capability. */
  },
  onClose,
  pendingAction: pendingRequest,
  pendingAwakeChange = null,
  result,
}: PowerControlSheetProps) {
  const [pendingDefinition, setPendingAction] = useState<PowerActionDefinition | null>(null);
  const pendingAction =
    pendingDefinition && capabilities[pendingDefinition.action] ? pendingDefinition : null;
  if (pendingDefinition && !pendingAction) {
    setPendingAction(null);
  }
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const previousAction = useRef<SystemPowerAction | null>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => {
      if (previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useLayoutEffect(() => {
    const action = previousAction.current;
    previousAction.current = pendingAction?.action ?? null;
    if (pendingAction) {
      // Keep focus on a safe action when the originating row disappears.
      dialogRef.current?.querySelector<HTMLButtonElement>(".power-confirm-cancel")?.focus();
    } else if (action) {
      const row = dialogRef.current?.querySelector<HTMLButtonElement>(
        `[data-power-action="${action}"]:not(:disabled)`,
      );
      (row ?? closeButtonRef.current)?.focus();
    }
  }, [pendingAction]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Tab") {
        const buttons = [
          ...(dialogRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ??
            []),
        ];
        const first = buttons[0],
          last = buttons.at(-1);
        if (
          first &&
          last &&
          (!dialogRef.current?.contains(document.activeElement) ||
            (event.shiftKey ? document.activeElement === first : document.activeElement === last))
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (pendingAction) {
          setPendingAction(null);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, pendingAction]);

  const chooseAction = (definition: PowerActionDefinition) => {
    if (pendingRequest !== null || !capabilities[definition.action]) {
      return;
    }

    if (definition.destructive || definition.requiresConfirmation) {
      setPendingAction(definition);
      return;
    }

    const accepted = onAction(definition.action);
    if (accepted !== false && definition.action === "blackoutDisplay") {
      onClose();
    }
  };

  return (
    <div className="power-sheet-layer">
      <button
        className="power-sheet-scrim"
        type="button"
        aria-label="Close power and session controls"
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className="power-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="power-sheet-title"
      >
        <header className="power-sheet-header">
          <div>
            <span className="power-sheet-eyebrow">Windows controls</span>
            <h2 id="power-sheet-title">
              {pendingAction ? pendingAction.label : "Power & session"}
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            className="power-sheet-close"
            type="button"
            aria-label="Close power and session controls"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </button>
        </header>

        {pendingAction ? (
          <PowerConfirmation
            key={pendingRequest ?? "ready"}
            blockedByPending={pendingRequest !== null}
            definition={pendingAction}
            onCancel={() => {
              setPendingAction(null);
            }}
            onConfirm={() => {
              if (pendingRequest !== null || !capabilities[pendingAction.action]) {
                setPendingAction(null);
                return;
              }
              if (onAction(pendingAction.action) === false) {
                setPendingAction(null);
              } else {
                onClose();
              }
            }}
          />
        ) : (
          <div className="power-sheet-content">
            <div className="power-action-list" aria-label="Power and session actions">
              {awake && (
                <button
                  className="power-action-row"
                  type="button"
                  disabled={!awake.canControl || pendingAwakeChange !== null}
                  onClick={() => {
                    onAwakeChange(!awake.active);
                  }}
                >
                  <span className="power-action-icon">
                    <Coffee aria-hidden="true" />
                  </span>
                  <span className="power-action-copy">
                    <strong>Keep awake</strong>
                    <small>
                      {pendingAwakeChange !== null
                        ? "Waiting for the PC…"
                        : !awake.canControl
                          ? "Disabled by the host."
                          : awake.active
                            ? "On. Tap to use the selected Windows power plan."
                            : "Off. Tap to keep the PC awake using the host screen setting."}
                    </small>
                  </span>
                  <span
                    className={`awake-state-pill ${awake.active ? "on" : "off"}`}
                    aria-label={`Keep awake is ${awake.active ? "on" : "off"}`}
                  >
                    {awake.active ? "ON" : "OFF"}
                  </span>
                </button>
              )}
              {standardActions
                .filter(
                  (definition) =>
                    definition.action !== "screenSaver" || capabilities.screenSaverAvailable,
                )
                .map((definition) => (
                  <PowerActionRow
                    key={definition.action}
                    blockedByPending={pendingRequest !== null}
                    definition={definition}
                    disabledReason={getDisabledReason(definition, capabilities)}
                    pending={pendingRequest === definition.action}
                    onChoose={chooseAction}
                  />
                ))}
            </div>

            <div className="power-destructive-group">
              <div className="power-group-heading">
                <ShieldAlert aria-hidden="true" />
                <span>Session-ending actions</span>
              </div>
              <div className="power-action-list">
                {destructiveActions.map((definition) => (
                  <PowerActionRow
                    key={definition.action}
                    blockedByPending={pendingRequest !== null}
                    definition={definition}
                    enabled={capabilities[definition.action]}
                    pending={pendingRequest === definition.action}
                    onChoose={chooseAction}
                  />
                ))}
              </div>
            </div>
            {pendingRequest && (
              <div className="power-action-feedback pending" role="status">
                Waiting for the PC to respond…
              </div>
            )}
            {pendingAwakeChange !== null && (
              <div className="power-action-feedback pending" role="status">
                Waiting for the PC to respond…
              </div>
            )}
            {awakeResult && (
              <div
                className={`power-action-feedback ${awakeResult.succeeded ? "success" : "error"}`}
                role={awakeResult.succeeded ? "status" : "alert"}
              >
                {awakeResult.message}
              </div>
            )}
            {result && (
              <div
                className={`power-action-feedback ${result.succeeded ? "success" : "error"}`}
                role={result.succeeded ? "status" : "alert"}
              >
                {result.message}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function getDisabledReason(
  definition: PowerActionDefinition,
  capabilities: PowerCapabilities,
): string | null {
  if (!capabilities[definition.action]) {
    return "Disabled by the host.";
  }

  if (definition.action === "lock" && capabilities.lockAvailability === "disabledByPolicy") {
    return "Disabled in Windows. Open Voltura Air on the PC to enable it.";
  }

  if (definition.action === "lock" && capabilities.lockAvailability === "unavailable") {
    return "The PC could not check whether Windows locking is available.";
  }

  return null;
}

function PowerActionRow({
  blockedByPending = false,
  definition,
  enabled,
  disabledReason,
  pending = false,
  onChoose,
}: {
  blockedByPending?: boolean;
  definition: PowerActionDefinition;
  enabled?: boolean;
  disabledReason?: string | null;
  pending?: boolean;
  onChoose: (definition: PowerActionDefinition) => void;
}) {
  const { Icon } = definition;
  const isEnabled = !blockedByPending && !pending && (enabled ?? disabledReason === null);
  return (
    <button
      className={`power-action-row ${definition.destructive ? "destructive" : ""}`}
      type="button"
      data-power-action={definition.action}
      disabled={!isEnabled}
      onClick={() => {
        onChoose(definition);
      }}
    >
      <span className="power-action-icon">
        <Icon aria-hidden="true" />
      </span>
      <span className="power-action-copy">
        <strong>{definition.label}</strong>
        <small>
          {pending
            ? "Waiting for the PC…"
            : blockedByPending
              ? "Wait for the current power request to finish."
              : isEnabled
                ? definition.description
                : (disabledReason ?? "Disabled by the host.")}
        </small>
      </span>
      {definition.destructive && isEnabled && <span className="power-action-safety">Hold</span>}
    </button>
  );
}

function PowerConfirmation({
  blockedByPending,
  definition,
  onCancel,
  onConfirm,
}: {
  blockedByPending: boolean;
  definition: PowerActionDefinition;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="power-confirmation">
      <div className="power-confirmation-icon">
        <definition.Icon aria-hidden="true" />
      </div>
      <p>{definition.warning}</p>
      <HoldToConfirmButton
        disabled={blockedByPending}
        label={definition.label}
        onConfirm={onConfirm}
      />
      <button className="power-confirm-cancel" type="button" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
