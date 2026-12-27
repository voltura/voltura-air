import {
  AppWindow,
  ArrowLeft,
  LoaderCircle,
  Maximize2,
  MousePointer2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PcProfile } from "../../foundation/connection/pcProfiles";
import { subscribeAppsResults } from "../../foundation/connection/appsResultBus";
import type { ConnectionState } from "../../foundation/connection/connectionTypes";
import { createLocalId } from "../../foundation/identity/localId";
import type {
  AppLaunchActionSummary,
  AppLaunchResultMessage,
  AppsCapability,
  AppsListResultMessage,
  AppsWindowSummary,
  ClientMessage,
} from "../../foundation/protocol/messages";
import { AppsWindowCard } from "./AppsWindowCard";
import { useAppsPreviews } from "./useAppsPreviews";
import "./apps.css";

interface Props {
  activePc: PcProfile;
  appLaunchActions: AppLaunchActionSummary[];
  appLaunchResult: AppLaunchResultMessage | null;
  capability: AppsCapability;
  clientId: string;
  onAppLaunch: (actionId: string) => void;
  onBack: () => void;
  onFeedback: (message: string, tone: "success" | "error" | "pending") => void;
  onOpenTrackpad: () => void;
  pendingAppLaunchId: string | null;
  send: (message: ClientMessage) => boolean | void;
  state: ConnectionState;
  supportsRemoteLaunch: boolean;
}

const initialPreviewWaitMs = 180;

function findNearestCarouselCard(carousel: HTMLElement) {
  const center = carousel.scrollLeft + carousel.clientWidth / 2;
  let nearestCard: HTMLElement | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const card of carousel.querySelectorAll<HTMLElement>("[data-app-index]")) {
    const distance = Math.abs(card.offsetLeft + card.clientWidth / 2 - center);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestCard = card;
    }
  }
  return nearestCard;
}

function updateCarouselCardFocus(carousel: HTMLElement) {
  const center = carousel.scrollLeft + carousel.clientWidth / 2;
  for (const card of carousel.querySelectorAll<HTMLElement>("[data-app-index]")) {
    const distance = Math.abs(card.offsetLeft + card.clientWidth / 2 - center);
    const focusDistance = Math.max(card.clientWidth * 1.8, 1);
    const focus = Math.max(0, 1 - distance / focusDistance);
    card.style.setProperty("--apps-card-focus", focus.toFixed(3));
  }
}

function normalizeCarouselLoop(carousel: HTMLElement, nearestCard: HTMLElement | null) {
  if (nearestCard?.dataset.appLoopClone !== "true") {
    return nearestCard;
  }
  const logicalIndex = nearestCard.dataset.appIndex;
  const canonicalCard = carousel.querySelector<HTMLElement>(
    `[data-app-index="${logicalIndex}"][data-app-canonical="true"]`,
  );
  if (!canonicalCard) {
    return nearestCard;
  }
  carousel.scrollLeft += canonicalCard.offsetLeft - nearestCard.offsetLeft;
  return canonicalCard;
}

function preserveWindowOrder(
  previousWindows: AppsWindowSummary[],
  nextWindows: AppsWindowSummary[],
) {
  const nextById = new Map(nextWindows.map((window) => [window.windowId, window]));
  const orderedWindows = previousWindows.flatMap((window) => {
    const nextWindow = nextById.get(window.windowId);
    if (!nextWindow) {
      return [];
    }
    nextById.delete(window.windowId);
    return [nextWindow];
  });
  for (const window of nextWindows) {
    if (nextById.delete(window.windowId)) {
      orderedWindows.push(window);
    }
  }
  return orderedWindows;
}

function findWindowAfterRefresh(windows: AppsWindowSummary[], target: AppsWindowSummary) {
  const identityIndex = windows.findIndex((window) => window.windowId === target.windowId);
  return identityIndex >= 0
    ? identityIndex
    : windows.findIndex(
        (window) =>
          window.title === target.title && window.applicationName === target.applicationName,
      );
}

export function AppsWorkspace(props: Props) {
  // A fresh grant needs a fresh list before a window can be controlled.
  const available = props.state === "paired" && props.capability.canUse;
  return <AppsSession key={available ? "available" : "unavailable"} {...props} />;
}

function AppsSession({
  activePc,
  appLaunchActions,
  appLaunchResult,
  capability,
  clientId,
  onAppLaunch,
  onBack,
  onFeedback,
  onOpenTrackpad,
  pendingAppLaunchId,
  send,
  state,
  supportsRemoteLaunch,
}: Props) {
  const [windows, setWindows] = useState<AppsWindowSummary[]>([]);
  const [revision, setRevision] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [hasCompletedInitialList, setHasCompletedInitialList] = useState(false);
  const [hasPresentedInitialDeck, setHasPresentedInitialDeck] = useState(false);
  const [initialPreviewWaitExpired, setInitialPreviewWaitExpired] = useState(false);
  const [closing, setClosing] = useState(false);
  const [launcherExpanded, setLauncherExpanded] = useState(false);
  const [pendingWindowId, setPendingWindowId] = useState<string | null>(null);
  const [message, setMessage] = useState("Choose an open application on your PC.");
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const selectionFrameRef = useRef<number | null>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const resizeReleaseFrameRef = useRef<number | null>(null);
  const scrollSettleTimeoutRef = useRef<number | null>(null);
  const scrollSelectionSuppressedRef = useRef(false);
  const selectedIndexRef = useRef(selectedIndex);
  const hasCompletedInitialListRef = useRef(false);
  const listOperationRef = useRef<{ operationId: string; manualRefresh: boolean } | null>(null);
  const pageHiddenRef = useRef(false);
  const listTimeoutRef = useRef<number | undefined>(undefined);
  const actionTimeoutRef = useRef<number | undefined>(undefined);
  const actionOperationRef = useRef<{
    operationId: string;
    type: "activate" | "close";
    target: AppsWindowSummary;
    awaitingResult: boolean;
  } | null>(null);
  const launchedActionRef = useRef<string | null>(null);
  const launchRefreshRef = useRef<number | undefined>(undefined);
  const isListOperationPending = useCallback(
    (operationId: string) => listOperationRef.current?.operationId === operationId,
    [],
  );
  const {
    acceptPreviewOffer,
    closePreview,
    completePreviewAnswer,
    ownsPreview,
    previewConnectionUnavailable,
    previewStates,
    previewUrls,
    reconcilePreviewUrls,
    refreshPreview,
  } = useAppsPreviews({
    activePc,
    capability,
    clientId,
    isListOperationPending,
    revision,
    selectedIndex,
    send,
    setMessage,
    state,
    windows,
  });
  const initialSelectedWindow = hasCompletedInitialList ? windows[selectedIndex] : undefined;
  const initialPreviewPending = Boolean(
    revision &&
    capability.previewAvailable &&
    !previewConnectionUnavailable &&
    initialSelectedWindow?.previewSupported &&
    !previewUrls.has(initialSelectedWindow.windowId) &&
    previewStates.get(initialSelectedWindow.windowId) !== "unavailable",
  );
  const unavailableMessage =
    state !== "paired"
      ? "Reconnect to the PC to use Apps."
      : !capability.enabled
        ? "Apps is unavailable on this PC."
        : !capability.permissionGranted || !capability.canUse
          ? "Control open applications is blocked for this device."
          : null;
  const initialPresentationReady =
    unavailableMessage === null &&
    hasCompletedInitialList &&
    (!initialPreviewPending || initialPreviewWaitExpired);
  const showInitialLoading = !hasPresentedInitialDeck && !initialPresentationReady;
  const showLoadingCard =
    unavailableMessage === null && (showInitialLoading || closing || refreshing);
  const carouselVisible = unavailableMessage === null && !showLoadingCard && !launcherExpanded;

  useEffect(() => {
    if (!initialPresentationReady || hasPresentedInitialDeck) {
      return;
    }
    const frame = requestAnimationFrame(() => setHasPresentedInitialDeck(true));
    return () => cancelAnimationFrame(frame);
  }, [hasPresentedInitialDeck, initialPresentationReady]);

  useEffect(() => {
    if (hasPresentedInitialDeck || !initialPreviewPending || initialPreviewWaitExpired) {
      return;
    }
    const timeout = window.setTimeout(
      () => setInitialPreviewWaitExpired(true),
      initialPreviewWaitMs,
    );
    return () => window.clearTimeout(timeout);
  }, [hasPresentedInitialDeck, initialPreviewPending, initialPreviewWaitExpired]);

  const requestList = useCallback(
    (quiet = false) => {
      if (state !== "paired" || !capability.canUse) {
        window.clearTimeout(listTimeoutRef.current);
        window.clearTimeout(actionTimeoutRef.current);
        listOperationRef.current = null;
        actionOperationRef.current = null;
        setLoading(false);
        setRefreshing(false);
        setPendingWindowId(null);
        setClosing(false);
        return;
      }
      if (
        listOperationRef.current ||
        pageHiddenRef.current ||
        document.visibilityState === "hidden"
      ) {
        return;
      }
      window.clearTimeout(launchRefreshRef.current);
      const operationId = createLocalId();
      const isManualRefresh = !quiet && hasCompletedInitialListRef.current;
      listOperationRef.current = { operationId, manualRefresh: isManualRefresh };
      window.clearTimeout(listTimeoutRef.current);
      const failList = (message: string) => {
        if (listOperationRef.current?.operationId !== operationId) {
          return;
        }
        window.clearTimeout(listTimeoutRef.current);
        listOperationRef.current = null;
        hasCompletedInitialListRef.current = true;
        setHasCompletedInitialList(true);
        setLoading(false);
        setRefreshing(false);
        if (!actionOperationRef.current?.awaitingResult) {
          actionOperationRef.current = null;
          setClosing(false);
          setPendingWindowId(null);
        }
        setMessage(message);
      };
      listTimeoutRef.current = window.setTimeout(
        () => failList("The PC did not return its applications. Use Refresh to try again."),
        15_000,
      );
      setLoading(true);
      setRefreshing(isManualRefresh);
      if (!quiet && !isManualRefresh) {
        setMessage("Checking open applications…");
      }
      if (send({ type: "apps.list", operationId }) === false) {
        failList("Could not request open applications. Use Refresh to try again.");
      }
    },
    [capability.canUse, send, state],
  );

  const handleListResult = useCallback(
    (result: AppsListResultMessage) => {
      const operation = listOperationRef.current;
      if (operation?.operationId !== result.operationId) {
        return;
      }
      listOperationRef.current = null;
      window.clearTimeout(listTimeoutRef.current);
      setLoading(false);
      setRefreshing(false);
      setClosing(false);
      hasCompletedInitialListRef.current = true;
      setHasCompletedInitialList(true);
      if (!result.succeeded || !result.revision) {
        if (!actionOperationRef.current?.awaitingResult) {
          actionOperationRef.current = null;
          setPendingWindowId(null);
        }
        setRevision(null);
        setWindows([]);
        setMessage(result.message);
        closePreview();
        return;
      }

      window.clearTimeout(actionTimeoutRef.current);
      const nextWindows = preserveWindowOrder(windows, result.windows);
      const selectedWindow = windows[selectedIndex];
      const pendingAction = actionOperationRef.current;
      const nextSelectedIndex = selectedWindow
        ? findWindowAfterRefresh(nextWindows, selectedWindow)
        : -1;
      const activeIndex = nextWindows.findIndex((window) => window.active);
      const resolvedSelectedIndex = launcherExpanded
        ? nextWindows.length
        : nextSelectedIndex >= 0
          ? nextSelectedIndex
          : Math.max(0, activeIndex);
      setWindows(nextWindows);
      setRevision(result.revision);
      setPendingWindowId(null);
      selectedIndexRef.current = resolvedSelectedIndex;
      setSelectedIndex(resolvedSelectedIndex);
      const eligibleIds = nextWindows
        .filter((window) => window.previewSupported)
        .map((window) => window.windowId);
      reconcilePreviewUrls(eligibleIds, operation.manualRefresh);
      if (
        pendingAction?.type === "activate" &&
        eligibleIds.includes(pendingAction.target.windowId)
      ) {
        refreshPreview(pendingAction.target.windowId);
      }
      if (pendingAction?.type === "close") {
        const stillOpen = nextWindows.some(
          (window) => window.windowId === pendingAction.target.windowId,
        );
        setMessage(
          stillOpen
            ? "Check the PC for a save or confirmation prompt."
            : nextWindows.length === 0
              ? "No application windows are open on this PC."
              : "Tap the centered card to activate it. Swipe up or use Close to close it.",
        );
      } else {
        setMessage(
          nextWindows.length === 0
            ? "No application windows are open on this PC."
            : "Tap the centered card to activate it. Swipe up or use Close to close it.",
        );
      }
      actionOperationRef.current = null;
    },
    [closePreview, launcherExpanded, reconcilePreviewUrls, refreshPreview, selectedIndex, windows],
  );

  useEffect(() => {
    const timeout = window.setTimeout(requestList, 0);
    return () => window.clearTimeout(timeout);
  }, [requestList]);

  useEffect(
    () => () => {
      window.clearTimeout(listTimeoutRef.current);
      window.clearTimeout(launchRefreshRef.current);
      window.clearTimeout(actionTimeoutRef.current);
    },
    [],
  );

  useEffect(() => {
    const retirePendingOperations = () => {
      launchedActionRef.current = null;
      window.clearTimeout(listTimeoutRef.current);
      window.clearTimeout(launchRefreshRef.current);
      window.clearTimeout(actionTimeoutRef.current);
      listOperationRef.current = null;
      actionOperationRef.current = null;
      setLoading(false);
      setRefreshing(false);
      setPendingWindowId(null);
      setClosing(false);
    };
    const visibilityChange = () => {
      if (document.visibilityState === "hidden") {
        retirePendingOperations();
        return;
      }
      requestList(true);
    };
    const onPageHide = () => {
      pageHiddenRef.current = true;
      retirePendingOperations();
    };
    const onPageShow = () => {
      if (pageHiddenRef.current) {
        pageHiddenRef.current = false;
        requestList(true);
      }
    };
    document.addEventListener("visibilitychange", visibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", visibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [requestList]);

  useEffect(() => {
    return subscribeAppsResults((result) => {
      if (result.type === "apps.list.result") {
        handleListResult(result);
      } else if (result.type === "apps.preview.offer") {
        void acceptPreviewOffer(result);
      } else if (result.type === "apps.preview.ended") {
        if (ownsPreview(result.previewId)) {
          closePreview(false);
          setMessage(result.message);
        }
      } else if (result.type === "apps.activate.result" || result.type === "apps.close.result") {
        const pending = actionOperationRef.current;
        if (
          pending?.operationId !== result.operationId ||
          !pending.awaitingResult ||
          pending.target.windowId !== result.windowId ||
          result.type !==
            (pending.type === "activate" ? "apps.activate.result" : "apps.close.result")
        ) {
          return;
        }
        window.clearTimeout(actionTimeoutRef.current);
        setPendingWindowId(null);
        if (!result.succeeded) {
          actionOperationRef.current = null;
          setClosing(false);
          if (result.code === "stale-window") {
            const staleIndex = windows.findIndex(
              (window) => window.windowId === pending.target.windowId,
            );
            if (staleIndex >= 0) {
              const nextWindows = windows.filter((_, index) => index !== staleIndex);
              const nextIndex = Math.min(staleIndex, nextWindows.length);
              setWindows(nextWindows);
              selectedIndexRef.current = nextIndex;
              setSelectedIndex(nextIndex);
            }
            requestList(true);
            return;
          }
          setMessage(result.message);
          onFeedback(result.message, "error");
          return;
        }
        if (result.type === "apps.activate.result") {
          setWindows((currentWindows) =>
            currentWindows.map((window) =>
              window.windowId === result.windowId
                ? { ...window, active: true, minimized: false }
                : window.active
                  ? { ...window, active: false }
                  : window,
            ),
          );
        }
        pending.awaitingResult = false;
        listOperationRef.current = null;
        requestList(true);
      } else if (result.type === "apps.preview.answer.result") {
        completePreviewAnswer(result);
      }
    });
  }, [
    acceptPreviewOffer,
    closePreview,
    completePreviewAnswer,
    handleListResult,
    onFeedback,
    ownsPreview,
    requestList,
    windows,
  ]);

  useEffect(() => {
    const launchedAction = launchedActionRef.current;
    if (!launchedAction || appLaunchResult?.actionId !== launchedAction) {
      return;
    }
    launchedActionRef.current = null;
    if (!appLaunchResult.succeeded) {
      return;
    }
    window.clearTimeout(launchRefreshRef.current);
    launchRefreshRef.current = window.setTimeout(() => requestList(true), 800);
  }, [appLaunchResult, requestList]);

  const scrollToIndex = useCallback((index: number, smooth = true) => {
    const carousel = carouselRef.current;
    const card = carousel?.querySelector<HTMLElement>(
      `[data-app-index="${index}"][data-app-canonical="true"]`,
    );
    if (!carousel || !card) {
      return;
    }
    const behavior =
      smooth &&
      (typeof window.matchMedia !== "function" ||
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        ? "smooth"
        : "auto";
    carousel.scrollTo({
      left: card.offsetLeft - (carousel.clientWidth - card.clientWidth) / 2,
      behavior,
    });
    if (behavior === "auto") {
      updateCarouselCardFocus(carousel);
    }
  }, []);

  const recenterSelectedCard = useCallback(() => {
    scrollSelectionSuppressedRef.current = true;
    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = null;
    }
    if (resizeReleaseFrameRef.current !== null) {
      cancelAnimationFrame(resizeReleaseFrameRef.current);
    }
    scrollToIndex(selectedIndexRef.current, false);
    resizeReleaseFrameRef.current = requestAnimationFrame(() => {
      resizeReleaseFrameRef.current = requestAnimationFrame(() => {
        resizeReleaseFrameRef.current = null;
        scrollSelectionSuppressedRef.current = false;
      });
    });
  }, [scrollToIndex]);

  useEffect(() => {
    if (carouselVisible && revision) {
      recenterSelectedCard();
    }
  }, [carouselVisible, recenterSelectedCard, revision, windows.length]);

  useEffect(() => {
    if (!carouselVisible) {
      return;
    }
    const carousel = carouselRef.current;
    if (!carousel || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current);
      }
      resizeFrameRef.current = requestAnimationFrame(() => {
        resizeFrameRef.current = null;
        recenterSelectedCard();
      });
    });
    observer.observe(carousel);
    return () => observer.disconnect();
  }, [carouselVisible, recenterSelectedCard]);

  useEffect(
    () => () => {
      if (selectionFrameRef.current !== null) {
        cancelAnimationFrame(selectionFrameRef.current);
      }
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current);
      }
      if (resizeReleaseFrameRef.current !== null) {
        cancelAnimationFrame(resizeReleaseFrameRef.current);
      }
      if (scrollSettleTimeoutRef.current !== null) {
        window.clearTimeout(scrollSettleTimeoutRef.current);
      }
      scrollSelectionSuppressedRef.current = false;
    },
    [],
  );

  const onCarouselScroll = () => {
    if (scrollSelectionSuppressedRef.current || selectionFrameRef.current !== null) {
      return;
    }
    if (scrollSettleTimeoutRef.current !== null) {
      window.clearTimeout(scrollSettleTimeoutRef.current);
    }
    scrollSettleTimeoutRef.current = window.setTimeout(() => {
      scrollSettleTimeoutRef.current = null;
      const carousel = carouselRef.current;
      if (carousel) {
        updateCarouselCardFocus(carousel);
      }
      const nearestCard = carousel
        ? normalizeCarouselLoop(carousel, findNearestCarouselCard(carousel))
        : null;
      if (!carousel || !nearestCard) {
        return;
      }
      updateCarouselCardFocus(carousel);
      const nearestIndex = Number(nearestCard.dataset.appIndex ?? 0);
      if (nearestIndex !== selectedIndexRef.current) {
        selectedIndexRef.current = nearestIndex;
        setSelectedIndex(nearestIndex);
      }
      const centeredScrollLeft =
        nearestCard.offsetLeft - (carousel.clientWidth - nearestCard.clientWidth) / 2;
      if (Math.abs(carousel.scrollLeft - centeredScrollLeft) > 1) {
        carousel.scrollTo({ left: centeredScrollLeft, behavior: "smooth" });
      }
    }, 120);
    selectionFrameRef.current = requestAnimationFrame(() => {
      selectionFrameRef.current = null;
      if (scrollSelectionSuppressedRef.current) {
        return;
      }
      const carousel = carouselRef.current;
      if (!carousel) {
        return;
      }
      const nearestCard = findNearestCarouselCard(carousel);
      updateCarouselCardFocus(carousel);
      const nearestIndex = Number(nearestCard?.dataset.appIndex ?? 0);
      if (nearestIndex !== selectedIndexRef.current) {
        selectedIndexRef.current = nearestIndex;
        setSelectedIndex(nearestIndex);
      }
    });
  };

  const prepareCarouselGesture = () => {
    const carousel = carouselRef.current;
    if (!carousel) {
      return;
    }
    if (scrollSettleTimeoutRef.current !== null) {
      window.clearTimeout(scrollSettleTimeoutRef.current);
      scrollSettleTimeoutRef.current = null;
    }
    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = null;
    }
    const nearestCard = normalizeCarouselLoop(carousel, findNearestCarouselCard(carousel));
    if (!nearestCard) {
      return;
    }
    updateCarouselCardFocus(carousel);
    const nearestIndex = Number(nearestCard.dataset.appIndex ?? 0);
    if (nearestIndex !== selectedIndexRef.current) {
      selectedIndexRef.current = nearestIndex;
      setSelectedIndex(nearestIndex);
    }
  };

  const runWindowAction = (type: "activate" | "close", targetWindow: AppsWindowSummary) => {
    if (
      !revision ||
      actionOperationRef.current ||
      listOperationRef.current ||
      unavailableMessage !== null ||
      pageHiddenRef.current ||
      document.visibilityState === "hidden"
    ) {
      return false;
    }
    const operationId = createLocalId();
    actionOperationRef.current = { operationId, type, target: targetWindow, awaitingResult: true };
    window.clearTimeout(actionTimeoutRef.current);
    const failAction = (message: string) => {
      if (actionOperationRef.current?.operationId !== operationId) {
        return;
      }
      window.clearTimeout(actionTimeoutRef.current);
      actionOperationRef.current = null;
      setPendingWindowId(null);
      setClosing(false);
      setMessage(message);
      onFeedback(message, "error");
    };
    actionTimeoutRef.current = window.setTimeout(() => {
      failAction(
        "The PC did not confirm the application action. Check the PC, then refresh before retrying.",
      );
    }, 30_000);
    setPendingWindowId(targetWindow.windowId);
    setClosing(type === "close");
    const sent = send({
      type: type === "close" ? "apps.close" : "apps.activate",
      operationId,
      revision,
      windowId: targetWindow.windowId,
    });
    if (sent === false) {
      failAction("Could not send the application action. Reconnect and try again.");
      return false;
    }
    return true;
  };

  const loadingCardText = closing ? "Closing…" : refreshing ? "Refreshing…" : "Loading…";
  const openCardIndex = windows.length;
  const carouselCardCount = openCardIndex + 1;
  const canonicalCarouselCards = Array.from({ length: carouselCardCount }, (_, logicalIndex) => ({
    key: logicalIndex === openCardIndex ? "open" : windows[logicalIndex]!.windowId,
    logicalIndex,
    loopClone: false,
  }));
  let carouselCards = canonicalCarouselCards;
  if (windows.length > 1) {
    carouselCards = [
      ...canonicalCarouselCards.map((card) => ({
        ...card,
        key: `loop-start-${card.key}`,
        loopClone: true,
      })),
      ...canonicalCarouselCards,
      ...canonicalCarouselCards.map((card) => ({
        ...card,
        key: `loop-end-${card.key}`,
        loopClone: true,
      })),
    ];
  }

  const launchApp = (actionId: string) => {
    if (
      unavailableMessage !== null ||
      pageHiddenRef.current ||
      document.visibilityState === "hidden"
    ) {
      return;
    }
    launchedActionRef.current = actionId;
    onAppLaunch(actionId);
  };

  const launcherGrid =
    supportsRemoteLaunch && appLaunchActions.length > 0 ? (
      <div className="apps-launch-grid" aria-label="Application launcher">
        {appLaunchActions.map((action) => (
          <button
            key={action.id}
            type="button"
            disabled={pendingAppLaunchId !== null}
            onClick={() => launchApp(action.id)}
          >
            <AppWindow aria-hidden="true" />
            <span>{pendingAppLaunchId === action.id ? "Starting…" : action.label}</span>
          </button>
        ))}
      </div>
    ) : (
      <p className="apps-launch-unavailable">App launching is not enabled on this PC.</p>
    );

  return (
    <section
      className="apps-workspace"
      aria-labelledby="apps-title"
      aria-busy={loading || showLoadingCard}
    >
      <header className="apps-header">
        <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
        </button>
        <div>
          <h2 id="apps-title">Apps</h2>
          <p>Open applications on your PC</p>
        </div>
        <div className="apps-header-actions">
          <button
            type="button"
            className="icon-button"
            aria-label="Open Trackpad"
            title="Open Trackpad"
            onClick={onOpenTrackpad}
          >
            <MousePointer2 aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Refresh applications"
            disabled={loading || unavailableMessage !== null}
            onClick={() => requestList()}
          >
            <RefreshCw className={loading ? "apps-refreshing" : undefined} aria-hidden="true" />
          </button>
        </div>
      </header>

      {unavailableMessage ? (
        <div className="apps-empty-state" role="status">
          <AppWindow aria-hidden="true" />
          <p>{unavailableMessage}</p>
        </div>
      ) : showLoadingCard ? (
        <>
          <div
            className="apps-carousel apps-loading-carousel"
            role="status"
            aria-label={
              closing
                ? "Closing application"
                : refreshing
                  ? "Refreshing applications"
                  : "Loading open applications"
            }
          >
            <div className="apps-carousel-item">
              <article className="apps-window-card apps-loading-card is-selected">
                <span className="apps-loading-content" aria-hidden="true">
                  <LoaderCircle className="apps-loading-spinner" />
                  <span className="apps-loading-text">{loadingCardText}</span>
                </span>
              </article>
            </div>
          </div>
          <p className="apps-status" role="status">
            {message}
          </p>
        </>
      ) : launcherExpanded ? (
        <>
          <section className="apps-launcher-panel" aria-labelledby="apps-launcher-title">
            <header className="apps-launcher-panel-header">
              <span className="apps-open-icon" aria-hidden="true">
                <Plus />
              </span>
              <div>
                <strong id="apps-launcher-title">Open app</strong>
                <span>Approved shortcuts on this PC</span>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Close application launcher"
                onClick={() => {
                  setLauncherExpanded(false);
                }}
              >
                <X aria-hidden="true" />
              </button>
            </header>
            <div className="apps-launcher-scroll">{launcherGrid}</div>
          </section>
          <p className="apps-status" role="status">
            {message}
          </p>
        </>
      ) : (
        <>
          <div
            ref={carouselRef}
            className="apps-carousel"
            aria-label="Open applications"
            onScroll={onCarouselScroll}
            onTouchStart={prepareCarouselGesture}
          >
            {carouselCards.map(({ key, logicalIndex, loopClone }) => {
              const window = windows[logicalIndex];
              return (
                <div
                  key={key}
                  className="apps-carousel-item"
                  data-app-index={logicalIndex}
                  data-app-canonical={loopClone ? undefined : "true"}
                  data-app-loop-clone={loopClone ? "true" : undefined}
                  aria-hidden={loopClone ? "true" : undefined}
                  inert={loopClone ? true : undefined}
                >
                  {window ? (
                    <AppsWindowCard
                      busy={loading || pendingWindowId !== null}
                      onActivate={() => runWindowAction("activate", window)}
                      onClose={() => runWindowAction("close", window)}
                      onSelect={() => scrollToIndex(logicalIndex)}
                      previewState={
                        capability.previewAvailable &&
                        window.previewSupported &&
                        !previewConnectionUnavailable
                          ? (previewStates.get(window.windowId) ?? "loading")
                          : "unavailable"
                      }
                      previewUrl={previewUrls.get(window.windowId)}
                      selected={!loopClone && selectedIndex === logicalIndex}
                      window={window}
                    />
                  ) : (
                    <article
                      className={`apps-window-card apps-open-card${!loopClone && selectedIndex === openCardIndex ? " is-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="apps-open-card-main"
                        aria-label="Open application launcher"
                        onClick={() => {
                          selectedIndexRef.current = openCardIndex;
                          setSelectedIndex(openCardIndex);
                          setLauncherExpanded(true);
                        }}
                      >
                        <span className="apps-open-card-heading">
                          <span className="apps-open-icon" aria-hidden="true">
                            <Plus />
                          </span>
                          <span>
                            <strong>Open app</strong>
                            <span>Approved shortcuts on this PC</span>
                          </span>
                        </span>
                        <span className="apps-open-card-action" aria-hidden="true">
                          <Maximize2 />
                          View available apps
                        </span>
                      </button>
                    </article>
                  )}
                </div>
              );
            })}
          </div>
          <p className="apps-status" role="status">
            {message}
          </p>
        </>
      )}
    </section>
  );
}
