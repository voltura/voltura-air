import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  CornerDownLeft,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SquareX,
} from "lucide-react";
import type {
  AppLaunchActionSummary,
  UrlOpenCapability,
  UrlOpenResultMessage,
} from "../../../foundation/protocol/messages";
import type { RemoteSettings } from "../../../foundation/settings/remoteSettings";
import { RemoteUrlControl } from "./RemoteUrlControl";
import { RemoteButton, type RepeatablePressProps } from "./RemoteButton";

const switcherLongPressMs = 400;
const switcherSlideStepPx = 44;
const KodiRemoteUtilityGrid = lazy(() => import("./KodiRemoteUtilityGrid"));

interface SwitcherPointer {
  id: number;
  currentX: number;
  stepX: number;
  active: boolean;
}

interface RemoteUtilityPanelProps {
  pcId: string;
  sessionId: string;
  showUtilityPanel: boolean;
  appLaunchActions: AppLaunchActionSummary[];
  id: string;
  isConnected: boolean;
  kodiActions?: KodiUtilityActions | undefined;
  onAppLaunch: (actionId: string) => void;
  onUrlOpen: (url: string) => string | null;
  pendingAppLaunchId: string | null;
  pendingUrlOpen: boolean;
  remoteSettings: RemoteSettings;
  sendSpecial: (key: string, modifiers?: string[]) => boolean | void;
  urlOpenCapability?: UrlOpenCapability | undefined;
  urlOpenResult: UrlOpenResultMessage | null;
}

interface KodiUtilityActions {
  onAspectRatio: () => void;
  onFastForward: () => void;
  onNextChapter: () => void;
  onPlayerDetails: () => void;
  onPreviousChapter: () => void;
  onRewind: () => void;
  onSubtitleTrack: () => void;
}

function getAppLaunchLabelClass(label: string): string {
  const length = [...label].length;
  if (length >= 9) {
    return "remote-app-launch-label remote-app-launch-label-long";
  }

  if (length >= 7) {
    return "remote-app-launch-label remote-app-launch-label-medium";
  }

  return "remote-app-launch-label";
}

export function RemoteUtilityPanel({
  pcId,
  sessionId,
  showUtilityPanel,
  appLaunchActions,
  id,
  isConnected,
  kodiActions,
  onAppLaunch,
  onUrlOpen,
  pendingAppLaunchId,
  pendingUrlOpen,
  remoteSettings,
  sendSpecial,
  urlOpenCapability,
  urlOpenResult,
}: RemoteUtilityPanelProps) {
  const [isSwitcherActive, setIsSwitcherActive] = useState(false);
  const priorSession = useRef(sessionId);
  const switcherHintId = useId();
  const switcherPointerRef = useRef<SwitcherPointer | null>(null);
  const switcherTimerRef = useRef<number | null>(null);
  const ignoreSwitcherClickRef = useRef(false);
  const sendSpecialRef = useRef(sendSpecial);
  useLayoutEffect(() => {
    sendSpecialRef.current = sendSpecial;
  }, [sendSpecial]);

  const clearSwitcherTimer = () => {
    if (switcherTimerRef.current !== null) {
      window.clearTimeout(switcherTimerRef.current);
      switcherTimerRef.current = null;
    }
  };

  const finishSwitcher = (commit: boolean) => {
    clearSwitcherTimer();
    const pointer = switcherPointerRef.current;
    switcherPointerRef.current = null;
    if (!commit) {
      ignoreSwitcherClickRef.current = false;
    }
    if (!pointer?.active) {
      setIsSwitcherActive(false);
      return;
    }

    sendSpecialRef.current(commit ? "Enter" : "Escape");
    setIsSwitcherActive(false);
  };
  const finishSwitcherOnVisibilityChange = useEffectEvent(finishSwitcher);

  useEffect(() => {
    const cancelHiddenSwitcher = () => {
      if (document.visibilityState === "hidden") {
        finishSwitcherOnVisibilityChange(false);
      }
    };

    document.addEventListener("visibilitychange", cancelHiddenSwitcher);
    const cancelSwitcher = () => finishSwitcherOnVisibilityChange(false);
    window.addEventListener("blur", cancelSwitcher);
    window.addEventListener("pagehide", cancelSwitcher);
    return () => {
      document.removeEventListener("visibilitychange", cancelHiddenSwitcher);
      window.removeEventListener("blur", cancelSwitcher);
      window.removeEventListener("pagehide", cancelSwitcher);
      clearSwitcherTimer();
      if (switcherPointerRef.current?.active) {
        sendSpecialRef.current("Escape");
      }
      switcherPointerRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (priorSession.current !== sessionId) {
      // A replacement session must never receive the old switcher's Escape.
      priorSession.current = sessionId;
      clearSwitcherTimer();
      switcherPointerRef.current = null;
      ignoreSwitcherClickRef.current = false;
      setIsSwitcherActive(false);
    } else {
      finishSwitcherOnVisibilityChange(false);
    }
  }, [isConnected, sessionId, showUtilityPanel, remoteSettings.mode]);

  const pressSwitcher = (event: PointerEvent<HTMLButtonElement>) => {
    if (!isConnected || event.button !== 0) {
      return;
    }
    if (switcherPointerRef.current) {
      return;
    }

    event.preventDefault();
    ignoreSwitcherClickRef.current = true;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* Without capture, leaving the button cancels the gesture. */
    }
    clearSwitcherTimer();
    switcherPointerRef.current = {
      id: event.pointerId,
      currentX: event.clientX,
      stepX: event.clientX,
      active: false,
    };
    switcherTimerRef.current = window.setTimeout(() => {
      const pointer = switcherPointerRef.current;
      if (!pointer) {
        return;
      }

      switcherTimerRef.current = null;
      if (sendSpecialRef.current("Tab", ["Control", "Alt"]) === false) {
        ignoreSwitcherClickRef.current = false;
        switcherPointerRef.current = null;
        return;
      }
      pointer.active = true;
      pointer.stepX = pointer.currentX;
      setIsSwitcherActive(true);
    }, switcherLongPressMs);
  };

  const moveSwitcher = (event: PointerEvent<HTMLButtonElement>) => {
    const pointer = switcherPointerRef.current;
    if (pointer?.id !== event.pointerId) {
      return;
    }

    pointer.currentX = event.clientX;
    if (!pointer.active) {
      return;
    }

    event.preventDefault();
    const steps = Math.trunc((event.clientX - pointer.stepX) / switcherSlideStepPx);
    if (steps === 0) {
      return;
    }

    pointer.stepX += steps * switcherSlideStepPx;
    const direction = steps > 0 ? 1 : -1;
    for (let index = 0; index < Math.abs(steps); index += 1) {
      if (direction > 0) {
        sendSpecialRef.current("Tab");
      } else {
        sendSpecialRef.current("Tab", ["Shift"]);
      }
    }
  };

  const releaseSwitcher = (event: PointerEvent<HTMLButtonElement>) => {
    const pointer = switcherPointerRef.current;
    if (pointer?.id !== event.pointerId) {
      return;
    }

    event.preventDefault();
    queueMicrotask(() => {
      ignoreSwitcherClickRef.current = false;
    });
    if (pointer.active) {
      finishSwitcher(true);
    } else {
      clearSwitcherTimer();
      switcherPointerRef.current = null;
      sendSpecialRef.current("Tab", ["Alt"]);
    }
  };

  const cancelSwitcher = (event: PointerEvent<HTMLButtonElement>) => {
    if (switcherPointerRef.current?.id !== event.pointerId) {
      return;
    }

    finishSwitcher(false);
  };

  const switcherPressProps: RepeatablePressProps = {
    onPointerDown: pressSwitcher,
    onPointerMove: moveSwitcher,
    onPointerUp: releaseSwitcher,
    onPointerCancel: cancelSwitcher,
    onLostPointerCapture: cancelSwitcher,
    onPointerLeave: (event) => {
      if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        cancelSwitcher(event);
      }
    },
    onClick: (event) => {
      if (!isConnected || event.detail !== 0 || ignoreSwitcherClickRef.current) {
        ignoreSwitcherClickRef.current = false;
        return;
      }

      sendSpecial("Tab", ["Alt"]);
    },
  };

  return (
    <div id={id} className="remote-section remote-utility-section">
      {kodiActions && (
        <>
          <div className="remote-section-title">
            <span>Kodi</span>
            <small>Playback tools.</small>
          </div>
          <Suspense
            fallback={
              <div
                className="remote-utility-grid remote-kodi-utility-grid"
                aria-label="Kodi tools"
                aria-busy="true"
              />
            }
          >
            <KodiRemoteUtilityGrid actions={kodiActions} />
          </Suspense>
        </>
      )}
      <div className={`remote-section-title${kodiActions ? " remote-helper-section-title" : ""}`}>
        <span>Windows</span>
        <small>Fast helper keys for couch use.</small>
      </div>
      <div className="remote-utility-grid" aria-label="Windows helper controls">
        <RemoteButton
          label="Start or search"
          onClick={() => {
            sendSpecial("Win");
          }}
        >
          <Search aria-hidden="true" />
          <span>Start</span>
        </RemoteButton>
        <RemoteButton
          label="Switch app"
          className={isSwitcherActive ? "remote-switch-app active" : "remote-switch-app"}
          title="Tap for the previous app. Hold and slide to choose an app."
          pressProps={switcherPressProps}
        >
          <span>Switch app</span>
        </RemoteButton>
        <RemoteButton
          label="Task view"
          title="Open Windows Task View"
          onClick={() => {
            sendSpecial("Tab", ["Win"]);
          }}
        >
          <span>Task view</span>
        </RemoteButton>
        {remoteSettings.showWindowHelpers && (
          <>
            <RemoteButton
              label="Show desktop"
              onClick={() => {
                sendSpecial("D", ["Win"]);
              }}
            >
              <Monitor aria-hidden="true" />
              <span>Desktop</span>
            </RemoteButton>
            <RemoteButton
              label="Close focused window"
              onClick={() => {
                sendSpecial("F4", ["Alt"]);
              }}
            >
              <SquareX aria-hidden="true" />
              <span>Close</span>
            </RemoteButton>
            <RemoteButton
              label="Minimize focused window"
              onClick={() => {
                sendSpecial("ArrowDown", ["Win"]);
              }}
            >
              <span>Minimize</span>
            </RemoteButton>
          </>
        )}
      </div>
      {isSwitcherActive && (
        <div id={switcherHintId} className="remote-switcher-hint" role="status" aria-live="polite">
          <strong>Slide left or right to choose</strong>
          <span>Release to open</span>
        </div>
      )}
      <div className="remote-section-title remote-helper-section-title">
        <span>Browser</span>
        <small>Tabs and page controls.</small>
      </div>
      <div className="remote-utility-grid" aria-label="Browser helper controls">
        <RemoteButton
          label="Browser back"
          onClick={() => {
            sendSpecial("BrowserBack");
          }}
        >
          <CornerDownLeft aria-hidden="true" />
          <span>Back</span>
        </RemoteButton>
        {remoteSettings.showBrowserHelpers && (
          <>
            <RemoteButton
              label="New tab"
              onClick={() => {
                sendSpecial("T", ["Control"]);
              }}
            >
              <Plus aria-hidden="true" />
              <span>New tab</span>
            </RemoteButton>
            <RemoteButton
              label="Close tab"
              onClick={() => {
                sendSpecial("W", ["Control"]);
              }}
            >
              <SquareX aria-hidden="true" />
              <span>Close</span>
            </RemoteButton>
            <RemoteButton
              label="Reopen closed tab"
              onClick={() => {
                sendSpecial("T", ["Control", "Shift"]);
              }}
            >
              <RotateCcw aria-hidden="true" />
              <span>Reopen</span>
            </RemoteButton>
            <RemoteButton
              label="Next tab"
              onClick={() => {
                sendSpecial("Tab", ["Control"]);
              }}
            >
              <ArrowRight aria-hidden="true" />
              <span>Next</span>
            </RemoteButton>
            <RemoteButton
              label="Previous tab"
              onClick={() => {
                sendSpecial("Tab", ["Control", "Shift"]);
              }}
            >
              <ArrowLeft aria-hidden="true" />
              <span>Prev tab</span>
            </RemoteButton>
            <RemoteButton
              label="Reload page"
              onClick={() => {
                sendSpecial("R", ["Control"]);
              }}
            >
              <RefreshCw aria-hidden="true" />
              <span>Reload</span>
            </RemoteButton>
          </>
        )}
        <RemoteUrlControl
          key={pcId}
          sessionId={sessionId}
          isConnected={isConnected}
          onUrlOpen={onUrlOpen}
          pendingUrlOpen={pendingUrlOpen}
          urlOpenCapability={urlOpenCapability}
          urlOpenResult={urlOpenResult}
        />
      </div>
      {!kodiActions && appLaunchActions.length > 0 && (
        <>
          <div className="remote-section-title remote-helper-section-title">
            <span>Applications</span>
            <small>Buttons approved on this PC.</small>
          </div>
          <div
            className="remote-utility-grid remote-app-launch-grid"
            aria-label="Application launch controls"
          >
            {appLaunchActions.map((action) => (
              <RemoteButton
                key={action.id}
                label={`Start ${action.label}`}
                disabled={pendingAppLaunchId !== null}
                onClick={() => {
                  onAppLaunch(action.id);
                }}
              >
                <AppWindow aria-hidden="true" />
                <span className={getAppLaunchLabelClass(action.label)}>
                  {pendingAppLaunchId === action.id ? "Starting…" : action.label}
                </span>
              </RemoteButton>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
