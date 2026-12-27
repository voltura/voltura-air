import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { loadLiveKeyboardDefault, saveLiveKeyboardPreference } from "../settings/appStorage";
import {
  didDeleteLiveKeyboardSentinel,
  fromLiveKeyboardValue,
  getEmptyDeleteMessage,
  getKeyboardDeltaMessages,
} from "./keyboardDelta";
import type { KeyboardSpecialMessage, KeyboardTextMessage } from "../protocol/messages";

export function useKeyboardInput(
  emit: (payload: KeyboardTextMessage | KeyboardSpecialMessage) => boolean | void,
  sessionLive = false,
  buffered?: [string, React.Dispatch<React.SetStateAction<string>>],
  sessionKey?: number,
) {
  const localText = useState("");
  const [liveKeyboard, setLiveKeyboard] = useState(() => sessionLive || loadLiveKeyboardDefault());
  const [keyboardText, setKeyboardText] = !liveKeyboard && buffered ? buffered : localText;
  const committedKeyboardTextRef = useRef(keyboardText);
  const isComposingRef = useRef(false);
  const lastEmptyDeleteRef = useRef<{ key: string; timeStamp: number } | null>(null);
  const keyboardTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const caretFrameRef = useRef<number | null>(null);

  const resetKeyboardInput = useCallback(() => {
    setKeyboardText("");
    committedKeyboardTextRef.current = "";
    isComposingRef.current = false;
    lastEmptyDeleteRef.current = null;
  }, [setKeyboardText]);

  const lastSession = useRef(sessionKey);
  useLayoutEffect(() => {
    if (lastSession.current !== sessionKey) {
      lastSession.current = sessionKey;
      lastEmptyDeleteRef.current = null;
      isComposingRef.current = false;
      if (liveKeyboard) {
        resetKeyboardInput();
      } else {
        committedKeyboardTextRef.current = keyboardText;
      }
    }
  }, [keyboardText, liveKeyboard, resetKeyboardInput, sessionKey]);

  const placeLiveKeyboardCaret = useCallback(() => {
    const textarea = keyboardTextareaRef.current;
    if (!textarea || !liveKeyboard || caretFrameRef.current !== null) {
      return;
    }
    caretFrameRef.current = window.requestAnimationFrame(() => {
      caretFrameRef.current = null;
      if (keyboardTextareaRef.current !== textarea || document.activeElement !== textarea) {
        return;
      }

      const caretPosition = textarea.value.length;
      textarea.setSelectionRange(caretPosition, caretPosition);
    });
  }, [liveKeyboard]);

  useEffect(() => {
    if (liveKeyboard) {
      placeLiveKeyboardCaret();
    }
    return () => {
      if (caretFrameRef.current !== null) {
        window.cancelAnimationFrame(caretFrameRef.current);
        caretFrameRef.current = null;
      }
    };
  }, [liveKeyboard, placeLiveKeyboardCaret]);

  const setLiveTyping = (enabled: boolean) => {
    if (sessionLive) {
      return;
    }
    if (buffered && enabled !== liveKeyboard) {
      const [, setNextText] = enabled ? localText : buffered;
      setNextText(keyboardText);
      setKeyboardText("");
    }
    setLiveKeyboard(enabled);
    saveLiveKeyboardPreference(enabled);
    committedKeyboardTextRef.current = keyboardText;
  };

  const onKeyboardTextChange = (next: string, inputType?: string) => {
    if (liveKeyboard && didDeleteLiveKeyboardSentinel(keyboardText, next)) {
      emit({ type: "keyboard.special", key: "Backspace" });
      setKeyboardText("");
      committedKeyboardTextRef.current = "";
      placeLiveKeyboardCaret();
      return;
    }

    const normalizedNext = liveKeyboard ? fromLiveKeyboardValue(next) : next;
    setKeyboardText(normalizedNext);

    if (!liveKeyboard) {
      committedKeyboardTextRef.current = normalizedNext;
      return;
    }

    if (isComposingRef.current) {
      return;
    }

    const textarea = keyboardTextareaRef.current;
    const caretAtEnd = !textarea || textarea.selectionEnd === textarea.value.length;
    let sent = false;
    for (const message of getKeyboardDeltaMessages(
      committedKeyboardTextRef.current,
      normalizedNext,
      caretAtEnd,
      inputType,
    )) {
      if (emit(message) === false) {
        // After partial delivery the previous tail is no longer a safe edit baseline.
        if (sent) {
          resetKeyboardInput();
        } else {
          setKeyboardText(committedKeyboardTextRef.current);
        }
        return;
      }
      sent = true;
    }
    committedKeyboardTextRef.current = normalizedNext;
  };

  const sendEmptyDelete = (inputTypeOrKey: string, timeStamp: number) => {
    if (!liveKeyboard || isComposingRef.current) {
      return false;
    }

    const message = getEmptyDeleteMessage(inputTypeOrKey, keyboardText);
    if (!message) {
      return false;
    }

    const previous = lastEmptyDeleteRef.current;
    if (
      inputTypeOrKey !== message.key &&
      previous?.key === message.key &&
      Math.abs(timeStamp - previous.timeStamp) < 40
    ) {
      lastEmptyDeleteRef.current = null;
      return true;
    }

    lastEmptyDeleteRef.current =
      inputTypeOrKey === message.key ? { key: message.key, timeStamp } : null;
    emit(message);
    return true;
  };

  return {
    committedKeyboardTextRef,
    isComposingRef,
    keyboardText,
    keyboardTextareaRef,
    liveKeyboard,
    onKeyboardTextChange,
    placeLiveKeyboardCaret,
    resetKeyboardInput,
    sendEmptyDelete,
    setKeyboardText,
    setLiveTyping,
  };
}
