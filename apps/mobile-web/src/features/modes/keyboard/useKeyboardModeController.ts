import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import { liveKeyboardSentinel, toLiveKeyboardValue } from "../../../foundation/input/keyboardDelta";
import type { KeyboardInputMode } from "./KeyboardInputModeButtons";

const repeatStartDelayMs = 400;
const repeatIntervalMs = 55;
let graphemeSegmenter: Intl.Segmenter | undefined;

type RepeatableKey =
  | "Backspace"
  | "Delete"
  | "Enter"
  | "Tab"
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowLeft"
  | "ArrowRight"
  | "Home"
  | "End"
  | "PageUp"
  | "PageDown";
interface KeyboardModeControllerOptions {
  connected?: boolean;
  committedKeyboardTextRef: React.RefObject<string>;
  keyboardTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  liveKeyboard: boolean;
  sendSpecial: (key: string, modifiers?: string[]) => boolean | void;
  sessionKey?: number | undefined;
  setKeyboardText: React.Dispatch<React.SetStateAction<string>>;
  setLiveTyping: (enabled: boolean) => void;
}

export function useKeyboardModeController({
  connected = true,
  committedKeyboardTextRef,
  keyboardTextareaRef,
  liveKeyboard,
  sendSpecial,
  sessionKey,
  setKeyboardText,
  setLiveTyping,
}: KeyboardModeControllerOptions) {
  const repeatTimeoutRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const repeatPointerRef = useRef<number | null>(null);
  const focusFrameRef = useRef<number | null>(null);
  const focusGenerationRef = useRef(0);
  const liveKeyboardRef = useRef(liveKeyboard);
  const sendSpecialRef = useRef(sendSpecial);
  const [keyboardInputMode, setKeyboardInputMode] = useState<KeyboardInputMode>("text");
  const liveTypingId = useId();

  const stopRepeatingKey = useCallback(() => {
    repeatPointerRef.current = null;
    if (repeatTimeoutRef.current !== null) {
      window.clearTimeout(repeatTimeoutRef.current);
      repeatTimeoutRef.current = null;
    }

    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  useEffect(() => {
    const stopOnVisibilityLoss = () => {
      if (document.visibilityState === "hidden") {
        stopRepeatingKey();
      }
    };
    window.addEventListener("blur", stopRepeatingKey);
    window.addEventListener("pagehide", stopRepeatingKey);
    document.addEventListener("visibilitychange", stopOnVisibilityLoss);
    return () => {
      window.removeEventListener("blur", stopRepeatingKey);
      window.removeEventListener("pagehide", stopRepeatingKey);
      document.removeEventListener("visibilitychange", stopOnVisibilityLoss);
    };
  }, [stopRepeatingKey]);

  useLayoutEffect(() => {
    liveKeyboardRef.current = liveKeyboard;
    return stopRepeatingKey;
  }, [connected, liveKeyboard, sessionKey, stopRepeatingKey]);

  useLayoutEffect(() => {
    sendSpecialRef.current = sendSpecial;
  }, [sendSpecial]);

  useLayoutEffect(() => {
    return () => {
      focusGenerationRef.current += 1;
      if (focusFrameRef.current !== null) {
        window.cancelAnimationFrame(focusFrameRef.current);
      }
      focusFrameRef.current = null;
    };
  }, [connected, liveKeyboard, sessionKey]);

  const scheduleFocus = (callback: FrameRequestCallback) => {
    const generation = ++focusGenerationRef.current;
    const invoking = document.activeElement;
    if (focusFrameRef.current !== null) {
      window.cancelAnimationFrame(focusFrameRef.current);
    }
    focusFrameRef.current = window.requestAnimationFrame((time) => {
      focusFrameRef.current = null;
      if (
        generation !== focusGenerationRef.current ||
        (document.activeElement !== invoking &&
          document.activeElement !== keyboardTextareaRef.current)
      ) {
        return;
      }
      callback(time);
    });
  };

  const focusLiveKeyboardTarget = (inputMode = keyboardInputMode) => {
    const textarea = keyboardTextareaRef.current;
    if (!textarea) {
      return;
    }

    textarea.inputMode = inputMode;
    textarea.focus({ preventScroll: true });
    scheduleFocus(() => {
      const currentTextarea = keyboardTextareaRef.current;
      if (!currentTextarea) {
        return;
      }

      currentTextarea.inputMode = inputMode;
      currentTextarea.focus({ preventScroll: true });
      const caretPosition = currentTextarea.value.length;
      currentTextarea.setSelectionRange(caretPosition, caretPosition);
    });
  };

  const handleLiveTypingChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const enabled = event.target.checked;
    if (enabled) {
      focusLiveKeyboardTarget();
    }

    setLiveTyping(enabled);
  };

  const showKeyboardInputMode = (inputMode: KeyboardInputMode) => {
    setKeyboardInputMode(inputMode);
    if (!liveKeyboard) {
      setLiveTyping(true);
    }
    focusLiveKeyboardTarget(inputMode);
  };

  const setBufferedKeyboardText = (nextText: string, caretPosition: number) => {
    const textarea = keyboardTextareaRef.current;
    if (textarea && !liveKeyboard) {
      textarea.value = nextText;
      textarea.setSelectionRange(caretPosition, caretPosition);
    }

    setKeyboardText(nextText);
    committedKeyboardTextRef.current = nextText;

    scheduleFocus(() => {
      const currentTextarea = keyboardTextareaRef.current;
      if (!currentTextarea || liveKeyboard || currentTextarea.value !== nextText) {
        return;
      }

      currentTextarea.focus();
      currentTextarea.setSelectionRange(caretPosition, caretPosition);
    });
  };

  const setLiveKeyboardText = (nextText: string, caretPosition: number) => {
    const value = toLiveKeyboardValue(nextText);
    const caret =
      liveKeyboardSentinel.length + Math.max(0, Math.min(caretPosition, nextText.length));
    const textarea = keyboardTextareaRef.current;
    if (textarea) {
      textarea.value = value;
      textarea.setSelectionRange(caret, caret);
    }
    setKeyboardText(nextText);
    committedKeyboardTextRef.current = nextText;

    scheduleFocus(() => {
      if (!textarea || keyboardTextareaRef.current !== textarea || textarea.value !== value) {
        return;
      }

      textarea.focus({ preventScroll: true });
    });
  };

  const getLiveSelection = (currentText: string) => {
    const textarea = keyboardTextareaRef.current;
    if (!textarea) {
      return { start: currentText.length, end: currentText.length };
    }

    const selectionStart = textarea.selectionStart ?? textarea.value.length;
    const selectionEnd = textarea.selectionEnd ?? selectionStart;
    const start = Math.max(0, Math.min(selectionStart, selectionEnd) - liveKeyboardSentinel.length);
    const end = Math.max(0, Math.max(selectionStart, selectionEnd) - liveKeyboardSentinel.length);
    return {
      start: Math.min(start, currentText.length),
      end: Math.min(end, currentText.length),
    };
  };

  const insertLiveKeyboardText = (text: string) => {
    const currentText = committedKeyboardTextRef.current;
    const { start, end } = getLiveSelection(currentText);
    const nextText = `${currentText.slice(0, start)}${text}${currentText.slice(end)}`;
    setLiveKeyboardText(nextText, start + text.length);
  };

  const applyLiveSpecialKey = (key: RepeatableKey) => {
    const currentText = committedKeyboardTextRef.current;
    const { start, end } = getLiveSelection(currentText);

    if (key === "Backspace") {
      if (start !== end) {
        setLiveKeyboardText(`${currentText.slice(0, start)}${currentText.slice(end)}`, start);
        return;
      }

      if (start > 0) {
        const nextCaret = previousTextBoundary(currentText, start);
        setLiveKeyboardText(
          `${currentText.slice(0, nextCaret)}${currentText.slice(end)}`,
          nextCaret,
        );
      }
      return;
    }

    if (key === "Delete") {
      if (start !== end) {
        setLiveKeyboardText(`${currentText.slice(0, start)}${currentText.slice(end)}`, start);
        return;
      }

      if (end < currentText.length) {
        setLiveKeyboardText(
          `${currentText.slice(0, start)}${currentText.slice(nextTextBoundary(currentText, end))}`,
          start,
        );
      }
      return;
    }

    if (key === "Enter" || key === "Tab") {
      insertLiveKeyboardText(key === "Enter" ? "\n" : "\t");
      return;
    }

    if (key === "Home") {
      setLiveKeyboardText(currentText, getLineStart(currentText, start));
      return;
    }

    if (key === "End") {
      setLiveKeyboardText(currentText, getLineEnd(currentText, end));
      return;
    }

    if (key === "PageUp" || key === "PageDown") {
      setLiveKeyboardText(currentText, key === "PageUp" ? 0 : currentText.length);
      return;
    }

    if (key === "ArrowLeft") {
      setLiveKeyboardText(
        currentText,
        start === end ? previousTextBoundary(currentText, start) : start,
      );
      return;
    }

    if (key === "ArrowRight") {
      setLiveKeyboardText(currentText, start === end ? nextTextBoundary(currentText, end) : end);
      return;
    }

    const nextCaret = getVerticalCaretPosition(currentText, start, key === "ArrowUp" ? -1 : 1);
    setLiveKeyboardText(currentText, nextCaret);
  };

  const applyBufferedSpecialKey = (key: RepeatableKey) => {
    const textarea = keyboardTextareaRef.current;
    if (!textarea) {
      return;
    }

    const value = textarea.value;
    const selectionStart = textarea.selectionStart ?? value.length;
    const selectionEnd = textarea.selectionEnd ?? selectionStart;
    const start = Math.min(selectionStart, selectionEnd);
    const end = Math.max(selectionStart, selectionEnd);

    if (key === "Backspace") {
      if (start !== end) {
        setBufferedKeyboardText(`${value.slice(0, start)}${value.slice(end)}`, start);
        return;
      }

      if (start > 0) {
        const nextCaret = previousTextBoundary(value, start);
        setBufferedKeyboardText(`${value.slice(0, nextCaret)}${value.slice(end)}`, nextCaret);
      }
      return;
    }

    if (key === "Delete") {
      if (start !== end) {
        setBufferedKeyboardText(`${value.slice(0, start)}${value.slice(end)}`, start);
        return;
      }

      if (end < value.length) {
        setBufferedKeyboardText(
          `${value.slice(0, start)}${value.slice(nextTextBoundary(value, end))}`,
          start,
        );
      }
      return;
    }

    if (key === "Enter" || key === "Tab") {
      const insertedText = key === "Enter" ? "\n" : "\t";
      const nextCaret = start + insertedText.length;
      setBufferedKeyboardText(
        `${value.slice(0, start)}${insertedText}${value.slice(end)}`,
        nextCaret,
      );
      return;
    }

    if (key === "Home") {
      setBufferedKeyboardText(value, getLineStart(value, start));
      return;
    }

    if (key === "End") {
      setBufferedKeyboardText(value, getLineEnd(value, end));
      return;
    }

    if (key === "PageUp" || key === "PageDown") {
      setBufferedKeyboardText(value, key === "PageUp" ? 0 : value.length);
      return;
    }

    if (key === "ArrowLeft") {
      setBufferedKeyboardText(value, start === end ? previousTextBoundary(value, start) : start);
      return;
    }

    if (key === "ArrowRight") {
      setBufferedKeyboardText(value, start === end ? nextTextBoundary(value, end) : end);
      return;
    }

    const nextCaret = getVerticalCaretPosition(value, start, key === "ArrowUp" ? -1 : 1);
    setBufferedKeyboardText(value, nextCaret);
  };

  const insertBufferedKeyboardText = (text: string) => {
    const textarea = keyboardTextareaRef.current;
    if (!textarea) {
      return;
    }

    const value = textarea.value;
    const selectionStart = textarea.selectionStart ?? value.length;
    const selectionEnd = textarea.selectionEnd ?? selectionStart;
    const start = Math.min(selectionStart, selectionEnd);
    const end = Math.max(selectionStart, selectionEnd);
    const nextCaret = start + text.length;
    setBufferedKeyboardText(`${value.slice(0, start)}${text}${value.slice(end)}`, nextCaret);
  };

  const pressRepeatableKey = (key: RepeatableKey) => {
    if (liveKeyboardRef.current) {
      if (!connected) {
        return;
      }
      if (sendSpecialRef.current(key) !== false) {
        applyLiveSpecialKey(key);
      }
      return;
    }

    applyBufferedSpecialKey(key);
  };

  const sendSpace = () => {
    if (liveKeyboard) {
      if (!connected) {
        return;
      }
      if (sendSpecial("Space") !== false) {
        insertLiveKeyboardText(" ");
      }
      return;
    }

    insertBufferedKeyboardText(" ");
  };

  const sendShortcut = (key: string, modifiers?: string[]) => {
    if (modifiers) {
      sendSpecial(key, modifiers);
      return;
    }

    sendSpecial(key);
  };

  const getRepeatableKeyProps = (key: RepeatableKey) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) {
        return;
      }

      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // The key remains usable without capture and stops repeating on exit.
      }
      stopRepeatingKey();
      repeatPointerRef.current = event.pointerId;
      pressRepeatableKey(key);
      const button = event.currentTarget;
      const repeat = () => {
        if (!button.isConnected) {
          stopRepeatingKey();
          return;
        }
        pressRepeatableKey(key);
      };
      repeatTimeoutRef.current = window.setTimeout(() => {
        repeatIntervalRef.current = window.setInterval(repeat, repeatIntervalMs);
        repeat();
      }, repeatStartDelayMs);
    },
    onPointerUp: finishRepeatingPointer,
    onPointerCancel: finishRepeatingPointer,
    onPointerLeave: finishRepeatingPointer,
    onLostPointerCapture: finishRepeatingPointer,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      if (event.detail === 0) {
        pressRepeatableKey(key);
      }
    },
  });

  function finishRepeatingPointer(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.pointerId === repeatPointerRef.current) {
      stopRepeatingKey();
    }
  }

  return {
    getRepeatableKeyProps,
    handleLiveTypingChange,
    keyboardInputMode,
    liveTypingId,
    sendShortcut,
    sendSpace,
    showKeyboardInputMode,
  };
}
function getLineStart(value: string, caret: number): number {
  return caret <= 0 ? 0 : value.lastIndexOf("\n", caret - 1) + 1;
}

function getLineEnd(value: string, caret: number): number {
  const nextLineBreak = value.indexOf("\n", caret);
  return nextLineBreak === -1 ? value.length : nextLineBreak;
}

function getVerticalCaretPosition(value: string, caret: number, direction: -1 | 1): number {
  const currentLineStart = getLineStart(value, caret);
  const currentColumn = caret - currentLineStart;

  if (direction === -1) {
    if (currentLineStart === 0) {
      return caret;
    }

    const previousLineEnd = currentLineStart - 1;
    const previousLineStart = getLineStart(value, previousLineEnd);
    return snapTextBoundary(value, Math.min(previousLineStart + currentColumn, previousLineEnd));
  }

  const currentLineEndIndex = value.indexOf("\n", caret);
  if (currentLineEndIndex === -1) {
    return caret;
  }

  const nextLineStart = currentLineEndIndex + 1;
  const nextLineEndIndex = value.indexOf("\n", nextLineStart);
  const nextLineEnd = nextLineEndIndex === -1 ? value.length : nextLineEndIndex;
  return snapTextBoundary(value, Math.min(nextLineStart + currentColumn, nextLineEnd));
}

function snapTextBoundary(value: string, caret: number): number {
  return (
    findGrapheme(value, caret)?.index ??
    (caret > 0 && (value.codePointAt(caret - 1) ?? 0) > 0xffff ? caret - 1 : caret)
  );
}

function previousTextBoundary(value: string, caret: number): number {
  return snapTextBoundary(value, Math.max(0, caret - 1));
}

function nextTextBoundary(value: string, caret: number): number {
  const part = findGrapheme(value, caret);
  if (part) {
    return part.index + part.segment.length;
  }
  const point = value.codePointAt(caret);
  return point === undefined ? value.length : caret + (point > 0xffff ? 2 : 1);
}

function findGrapheme(value: string, caret: number): Intl.SegmentData | undefined {
  if (typeof Intl.Segmenter !== "function") {
    return undefined;
  }
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return graphemeSegmenter.segment(value).containing(caret);
}
