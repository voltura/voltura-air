import { mediaDiagnostics } from "../../foundation/diagnostics/mediaDiagnostics";
import { AppWindow, LoaderCircle, Maximize2, Minus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { AppsWindowSummary } from "../../foundation/protocol/messages";
import type { AppsPreviewState } from "./useAppsPreviews";

interface Props {
  busy: boolean;
  onActivate: () => void;
  onClose: () => boolean | void;
  onSelect: () => void;
  previewState: AppsPreviewState;
  previewUrl?: string | undefined;
  selected: boolean;
  window: AppsWindowSummary;
}

interface Gesture {
  pointerId: number;
  startX: number;
  startY: number;
  axis: "pending" | "horizontal" | "vertical";
}

const closeThreshold = 72;
const previewSwapDurationMs = 180;

function AppsPreviewImage({ url }: { url: string }) {
  const [displayedUrl, setDisplayedUrl] = useState(url);
  const [readyUrl, setReadyUrl] = useState<string | null>(null);
  const [currentReadyUrl, setCurrentReadyUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [failedIncomingUrl, setFailedIncomingUrl] = useState<string | null>(null);
  const incomingUrl = url === displayedUrl || url === failedIncomingUrl ? null : url;
  const incomingReady = incomingUrl !== null && readyUrl === incomingUrl;

  useEffect(() => {
    if (!incomingReady || !incomingUrl) {
      return;
    }
    const timeout = window.setTimeout(() => {
      setDisplayedUrl((current) => (current === displayedUrl ? incomingUrl : current));
    }, previewSwapDurationMs);
    return () => window.clearTimeout(timeout);
  }, [displayedUrl, incomingReady, incomingUrl]);

  return (
    <span className="apps-preview-images">
      {failedUrl === displayedUrl ? (
        <PreviewFallback state="unavailable" />
      ) : (
        <img
          key={displayedUrl}
          src={displayedUrl}
          alt=""
          className={`apps-preview-image-current${readyUrl === displayedUrl || currentReadyUrl === displayedUrl ? " is-ready" : ""}`}
          draggable={false}
          onError={() => setFailedUrl(displayedUrl)}
          onLoad={() => {
            setCurrentReadyUrl(displayedUrl);
            mediaDiagnostics("Apps previews").firstPicture();
          }}
        />
      )}
      {incomingUrl && (
        <img
          key={incomingUrl}
          src={incomingUrl}
          alt=""
          className={`apps-preview-image-incoming${incomingReady ? " is-ready" : ""}`}
          draggable={false}
          onError={() => setFailedIncomingUrl(incomingUrl)}
          onLoad={() => {
            setReadyUrl(incomingUrl);
            mediaDiagnostics("Apps previews").firstPicture();
          }}
        />
      )}
    </span>
  );
}

function PreviewFallback({ state }: { state: AppsPreviewState }) {
  return (
    <span
      className={`apps-preview-fallback${state === "loading" ? " is-loading" : ""}`}
      aria-hidden="true"
    >
      {state === "loading" ? <LoaderCircle /> : <AppWindow />}
      <small>{state === "loading" ? "Loading preview…" : "Preview unavailable"}</small>
    </span>
  );
}

function showCloseProgress(card: HTMLElement, upwardDistance: number) {
  const distance = Math.max(0, upwardDistance);
  const progress = Math.min(1, distance / closeThreshold);
  card.classList.remove("is-close-committed");
  card.style.setProperty("--apps-close-progress", String(progress));
  card.style.setProperty("--apps-close-offset", `${-distance}px`);
  card.style.setProperty("--apps-close-scale", String(1 - progress * 0.02));
  card.style.setProperty("--apps-close-opacity", String(1 - progress * 0.22));
  card.style.setProperty("--apps-close-cue-offset", `${(1 - progress) * -8}px`);
  card.classList.toggle("is-close-dragging", distance > 0);
}

function commitClose(card: HTMLElement) {
  const currentOffset = Number.parseFloat(
    card.style.getPropertyValue("--apps-close-offset") || "0",
  );
  const offscreenOffset = currentOffset - Math.max(0, card.getBoundingClientRect().bottom) - 24;
  card.classList.remove("is-close-dragging");
  card.classList.add("is-close-committed");
  card.style.setProperty("--apps-close-offset", `${offscreenOffset}px`);
  card.style.setProperty("--apps-close-opacity", "0");
}

export function AppsWindowCard({
  busy,
  onActivate,
  onClose,
  onSelect,
  previewState,
  previewUrl,
  selected,
  window: appWindow,
}: Props) {
  const cardRef = useRef<HTMLElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const suppressClickRef = useRef(false);
  const wasBusyRef = useRef(busy);

  useEffect(() => {
    const cancelGesture = () => {
      if (!gestureRef.current) {
        return;
      }
      gestureRef.current = null;
      suppressClickRef.current = true;
      if (cardRef.current) {
        showCloseProgress(cardRef.current, 0);
      }
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") {
        cancelGesture();
      }
    };
    window.addEventListener("blur", cancelGesture);
    window.addEventListener("pagehide", cancelGesture);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", cancelGesture);
      window.removeEventListener("pagehide", cancelGesture);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);

  useLayoutEffect(() => {
    // A close swipe must belong to one continuously selected, idle card.
    if (gestureRef.current) {
      gestureRef.current = null;
      suppressClickRef.current = true;
      if (cardRef.current) {
        showCloseProgress(cardRef.current, 0);
      }
    }
    if (wasBusyRef.current && !busy && cardRef.current) {
      showCloseProgress(cardRef.current, 0);
    }
    wasBusyRef.current = busy;
  }, [busy, selected, appWindow.windowId]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || gestureRef.current || busy) {
      return;
    }
    suppressClickRef.current = false;
    showCloseProgress(event.currentTarget, 0);
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    try {
      (target ?? event.currentTarget).setPointerCapture?.(event.pointerId);
    } catch {
      // Capture is optional when the browser has already retired the pointer.
    }
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: "pending",
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (gesture.axis === "pending" && Math.hypot(dx, dy) >= 8) {
      gesture.axis = Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
    }
    if (gesture.axis === "vertical") {
      showCloseProgress(event.currentTarget, selected && !busy ? Math.max(0, -dy) : 0);
      event.preventDefault();
    }
  };

  const finishGesture = (event: PointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    gestureRef.current = null;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (gesture.axis === "pending" && Math.hypot(dx, dy) >= 8) {
      gesture.axis = Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
    }
    suppressClickRef.current = gesture.axis !== "pending";
    if (gesture.axis !== "vertical") {
      showCloseProgress(event.currentTarget, 0);
      return;
    }
    if (
      selected &&
      !busy &&
      dy <= -closeThreshold &&
      Math.abs(dy) > Math.abs(dx) * 1.25 &&
      onClose() !== false
    ) {
      commitClose(event.currentTarget);
      return;
    }
    showCloseProgress(event.currentTarget, 0);
  };

  return (
    <article
      ref={cardRef}
      className={`apps-window-card${selected ? " is-selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      onClickCapture={(event) => {
        if (suppressClickRef.current && event.detail > 0) {
          suppressClickRef.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerCancel={(event) => {
        if (gestureRef.current?.pointerId !== event.pointerId) {
          return;
        }
        gestureRef.current = null;
        suppressClickRef.current = true;
        showCloseProgress(event.currentTarget, 0);
      }}
      onLostPointerCapture={(event) => {
        if (gestureRef.current?.pointerId !== event.pointerId) {
          return;
        }
        gestureRef.current = null;
        suppressClickRef.current = true;
        showCloseProgress(event.currentTarget, 0);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishGesture}
    >
      <button
        type="button"
        className="apps-card-main"
        aria-label={
          selected
            ? `Activate ${appWindow.title}`
            : `Select ${appWindow.title}, ${appWindow.applicationName}`
        }
        disabled={busy}
        onClick={selected ? onActivate : onSelect}
      >
        <span className="apps-preview-stage">
          {previewUrl ? (
            <AppsPreviewImage url={previewUrl} />
          ) : (
            <PreviewFallback state={previewState} />
          )}
          {(appWindow.active || appWindow.minimized) && (
            <span className="apps-active-badge">{appWindow.active ? "Active" : "Minimized"}</span>
          )}
          <span className="apps-swipe-close-cue" aria-hidden="true">
            <X />
            Close
          </span>
        </span>
        <span className="apps-card-details">
          <span className="apps-card-copy">
            <strong>{appWindow.title}</strong>
            <span>{appWindow.applicationName}</span>
          </span>
          <span className="apps-activation-hint" aria-hidden="true">
            {appWindow.minimized ? (
              <Minus />
            ) : appWindow.maximizeSupported ? (
              <Maximize2 />
            ) : (
              <AppWindow />
            )}
            <span>
              {appWindow.minimized
                ? "Restore"
                : appWindow.maximizeSupported
                  ? "Open full"
                  : "Focus"}
            </span>
          </span>
        </span>
      </button>
      {selected && (
        <button
          type="button"
          className="apps-close-button"
          aria-label={`Close ${appWindow.title}`}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <X aria-hidden="true" />
        </button>
      )}
    </article>
  );
}
