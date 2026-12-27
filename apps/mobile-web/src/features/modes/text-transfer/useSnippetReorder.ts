import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type MouseEvent,
  type TouchEvent,
} from "react";
import { saveTextSnippets, type SavedTextSnippet } from "../../../foundation/settings/textSnippets";

const snippetLongPressMs = 450;
const snippetDragCancelDistance = 10;
const snippetClickSuppressionMs = 750;

interface SnippetTouchState {
  active: boolean;
  id: string;
  originalSnippets: SavedTextSnippet[];
  snippetsPane: HTMLElement | null;
  lastY: number;
  scrolling: boolean;
  scrollTarget: HTMLElement | null;
  startX: number;
  startY: number;
  timer: number;
  touchId: number;
}

interface UseSnippetReorderOptions {
  clientId: string;
  setSnippets: Dispatch<SetStateAction<SavedTextSnippet[]>>;
  snippets: SavedTextSnippet[];
}

export function useSnippetReorder({ clientId, setSnippets, snippets }: UseSnippetReorderOptions) {
  const [draggingSnippetId, setDraggingSnippetId] = useState<string | null>(null);
  const [snippetDragOffsetY, setSnippetDragOffsetY] = useState(0);
  const [snippetReorderFeedback, setSnippetReorderFeedback] = useState<string | null>(null);
  const snippetsRef = useRef(snippets);
  const snippetDragRef = useRef<SnippetTouchState | null>(null);
  const suppressSnippetClickUntilRef = useRef(0);
  const snippetDragScrollRef = useRef<{ restore: () => void } | null>(null);

  const resetDrag = useCallback(() => {
    const drag = snippetDragRef.current;
    if (!drag) {
      return;
    }
    window.clearTimeout(drag.timer);
    snippetDragRef.current = null;
    if (drag.active) {
      setSnippets((current) => {
        const currentById = new Map(current.map((snippet) => [snippet.id, snippet]));
        const originalIds = new Set(drag.originalSnippets.map((snippet) => snippet.id));
        const restored = drag.originalSnippets.flatMap((snippet) => {
          const latest = currentById.get(snippet.id);
          return latest ? [latest] : [];
        });
        const next = [...restored, ...current.filter((snippet) => !originalIds.has(snippet.id))];
        snippetsRef.current = next;
        return next;
      });
    }
    snippetDragScrollRef.current?.restore();
    snippetDragScrollRef.current = null;
    setDraggingSnippetId(null);
    setSnippetDragOffsetY(0);
    setSnippetReorderFeedback(null);
    suppressSnippetClickUntilRef.current = Date.now() + snippetClickSuppressionMs;
  }, [setSnippets]);

  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") {
        resetDrag();
      }
    };
    window.addEventListener("blur", resetDrag);
    window.addEventListener("pagehide", resetDrag);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", resetDrag);
      window.removeEventListener("pagehide", resetDrag);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [resetDrag]);

  useEffect(() => {
    snippetsRef.current = snippets;
  }, [snippets]);

  useLayoutEffect(() => {
    if (draggingSnippetId) {
      snippetDragScrollRef.current?.restore();
    }
  }, [draggingSnippetId, snippets]);

  useEffect(
    () => () => {
      if (snippetDragRef.current) {
        window.clearTimeout(snippetDragRef.current.timer);
      }
    },
    [],
  );

  const reorderSnippet = (draggedId: string, targetId: string) => {
    if (draggedId === targetId) {
      return;
    }

    setSnippets((current) => {
      const fromIndex = current.findIndex((snippet) => snippet.id === draggedId);
      const toIndex = current.findIndex((snippet) => snippet.id === targetId);
      if (fromIndex < 0 || toIndex < 0) {
        return current;
      }

      const next = [...current];
      const [dragged] = next.splice(fromIndex, 1);
      if (!dragged) {
        return current;
      }
      next.splice(toIndex, 0, dragged);
      snippetsRef.current = next;
      return next;
    });
  };

  const startSnippetLongPress = (event: TouchEvent<HTMLLIElement>, snippet: SavedTextSnippet) => {
    if (event.touches.length !== 1) {
      resetDrag();
      return;
    }
    if (snippetDragRef.current) {
      return;
    }

    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    // A new physical contact is not the synthetic click following the last drag.
    suppressSnippetClickUntilRef.current = 0;
    const mode = event.currentTarget.closest<HTMLElement>(
      ".text-transfer-mode, .clipboard-read-mode",
    );
    const snippetsPane = event.currentTarget.closest<HTMLElement>(".saved-snippets");
    const scrollTarget =
      snippetsPane && snippetsPane.scrollHeight > snippetsPane.clientHeight ? snippetsPane : mode;
    const drag = {
      active: false,
      id: snippet.id,
      originalSnippets: snippetsRef.current,
      snippetsPane,
      lastY: touch.clientY,
      scrolling: false,
      scrollTarget,
      startX: touch.clientX,
      startY: touch.clientY,
      timer: 0,
      touchId: touch.identifier,
    };
    drag.timer = window.setTimeout(() => {
      drag.active = true;
      suppressSnippetClickUntilRef.current = Number.POSITIVE_INFINITY;
      if (mode) {
        const modeTop = mode.scrollTop;
        const snippetsTop = snippetsPane?.scrollTop ?? 0;
        const restore = () => {
          mode.scrollTop = modeTop;
          if (snippetsPane) {
            snippetsPane.scrollTop = snippetsTop;
          }
        };
        snippetDragScrollRef.current = { restore };
      }
      setDraggingSnippetId(snippet.id);
      setSnippetDragOffsetY(0);
      setSnippetReorderFeedback(`Moving ${snippet.name}. Drag up or down, then release.`);
    }, snippetLongPressMs);
    snippetDragRef.current = drag;
  };

  const moveSnippet = (event: TouchEvent<HTMLLIElement>) => {
    const drag = snippetDragRef.current;
    if (!drag) {
      return;
    }

    if (event.touches.length !== 1) {
      resetDrag();
      return;
    }

    const touch = Array.from(event.touches).find(
      (candidate) => candidate.identifier === drag.touchId,
    );
    if (!touch) {
      resetDrag();
      return;
    }

    if (!drag.active) {
      if (
        !drag.scrolling &&
        Math.hypot(touch.clientX - drag.startX, touch.clientY - drag.startY) >
          snippetDragCancelDistance
      ) {
        window.clearTimeout(drag.timer);
        drag.scrolling = true;
      }
      if (drag.scrolling) {
        event.preventDefault();
        event.stopPropagation();
        if (drag.scrollTarget) {
          drag.scrollTarget.scrollTop += drag.lastY - touch.clientY;
        }
        drag.lastY = touch.clientY;
      }
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    snippetDragScrollRef.current?.restore();
    setSnippetDragOffsetY(touch.clientY - drag.startY);
    const targetCard = document
      .elementFromPoint(touch.clientX, touch.clientY)
      ?.closest<HTMLElement>("[data-snippet-id]");
    let targetId = drag.snippetsPane?.contains(targetCard ?? null)
      ? targetCard?.dataset.snippetId
      : undefined;
    if (!targetId && drag.snippetsPane) {
      const cards = Array.from(
        drag.snippetsPane.querySelectorAll<HTMLElement>("[data-snippet-id]"),
      );
      const firstCard = cards[0];
      const lastCard = cards[cards.length - 1];
      if (firstCard && touch.clientY < firstCard.getBoundingClientRect().top) {
        targetId = firstCard.dataset.snippetId;
      } else if (lastCard && touch.clientY > lastCard.getBoundingClientRect().bottom) {
        targetId = lastCard.dataset.snippetId;
      }
    }
    if (targetId && targetId !== drag.id) {
      reorderSnippet(drag.id, targetId);
      drag.startY = touch.clientY;
      setSnippetDragOffsetY(0);
    }
  };

  const finishSnippetDrag = (event: TouchEvent<HTMLLIElement>) => {
    const drag = snippetDragRef.current;
    if (!drag) {
      return;
    }
    if (
      event.changedTouches.length > 0 &&
      !Array.from(event.changedTouches).some((touch) => touch.identifier === drag.touchId)
    ) {
      return;
    }

    window.clearTimeout(drag.timer);
    snippetDragRef.current = null;
    if (!drag.active) {
      if (drag.scrolling) {
        event.preventDefault();
        event.stopPropagation();
        suppressSnippetClickUntilRef.current = Date.now() + snippetClickSuppressionMs;
      }
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    saveTextSnippets(clientId, snippetsRef.current);
    const snippet = snippetsRef.current.find((candidate) => candidate.id === drag.id);
    const position = snippetsRef.current.findIndex((candidate) => candidate.id === drag.id) + 1;
    snippetDragScrollRef.current?.restore();
    snippetDragScrollRef.current = null;
    setDraggingSnippetId(null);
    setSnippetDragOffsetY(0);
    setSnippetReorderFeedback(snippet ? `${snippet.name} moved to position ${position}.` : null);
    suppressSnippetClickUntilRef.current = Date.now() + snippetClickSuppressionMs;
  };

  const cancelSnippetDrag = (event: TouchEvent<HTMLLIElement>) => {
    const drag = snippetDragRef.current;
    if (!drag) {
      return;
    }

    if (
      event.changedTouches.length > 0 &&
      !Array.from(event.changedTouches).some((touch) => touch.identifier === drag.touchId)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    resetDrag();
  };

  const suppressSnippetClick = (event: MouseEvent<HTMLLIElement>) => {
    if (event.detail > 0 && Date.now() < suppressSnippetClickUntilRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return {
    draggingSnippetId,
    cancelSnippetDrag,
    finishSnippetDrag,
    moveSnippet,
    resetDrag,
    snippetDragOffsetY,
    snippetReorderFeedback,
    startSnippetLongPress,
    suppressSnippetClick,
  };
}
