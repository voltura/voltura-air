import { getDisplayMode } from "../platform/clientEnvironment";
import { createSpeechSession, type SpeechSession } from "./speechRecognitionSession";

export interface SpeechDestination {
  enabled: () => boolean;
  state: (state: "starting" | "listening" | "paused") => void;
  text: (text: string) => boolean | void;
  error: (message: string) => void;
}

interface SharedDictation {
  session: SpeechSession;
  destination: SpeechDestination | null;
  capturing: boolean;
  ending: boolean;
  startupTimer: ReturnType<typeof setTimeout> | undefined;
  finishMessage: string | null;
  // Results are cumulative. Retain indices only, never paused transcripts.
  finalizedThrough: number;
  observedThrough: number;
  discardThrough: number;
}

let shared: SharedDictation | null = null;
const startupTimeoutMs = 15000;

function clearStartupTimer(current: SharedDictation) {
  clearTimeout(current.startupTimer);
  current.startupTimer = undefined;
}

export function getSpeechRecognition() {
  try {
    const api = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    return typeof api === "function" ? api : undefined;
  } catch {
    return undefined;
  }
}

export function speechRestartGuidance() {
  return getDisplayMode() === "installed"
    ? "Speech input may need a restart. Fully close and reopen the Voltura Air app."
    : "Speech input may need a restart. Fully close and reopen your web browser.";
}

export function pauseSpeechDestination(destination: SpeechDestination) {
  const current = shared;
  if (current?.destination !== destination) {
    return;
  }
  current.destination = null;
  current.discardThrough = Math.max(current.discardThrough, current.observedThrough);
  current.session.record("text-paused");
  destination.state("paused");
}

export function resumeSpeechDestination(destination: SpeechDestination) {
  if (!destination.enabled() || document.visibilityState === "hidden") {
    return;
  }
  if (shared?.ending) {
    destination.state("paused");
    destination.error(speechRestartGuidance());
    return;
  }
  if (shared) {
    if (shared.destination === destination) {
      return;
    }
    if (shared.destination) {
      pauseSpeechDestination(shared.destination);
    }
    shared.destination = destination;
    // Exclude observed paused/interim results even if their final arrives later.
    shared.discardThrough = Math.max(shared.discardThrough, shared.observedThrough);
    shared.session.record("text-resumed");
    destination.state(shared.capturing ? "listening" : "starting");
    return;
  }

  const Api = getSpeechRecognition();
  if (!Api) {
    destination.state("paused");
    return;
  }
  destination.state("starting");
  try {
    const recognition = new Api();
    recognition.continuous = true;
    recognition.interimResults = true;
    const hidden = () => {
      if (document.visibilityState === "hidden" && current.destination) {
        pauseSpeechDestination(current.destination);
      }
    };
    const pageHide = () => {
      if (current.destination) {
        pauseSpeechDestination(current.destination);
      }
      current.ending = true;
      clearStartupTimer(current);
      session.abort();
    };
    const session = createSpeechSession(
      recognition,
      () => {
        clearStartupTimer(current);
        document.removeEventListener("visibilitychange", hidden);
        window.removeEventListener("pagehide", pageHide);
        if (shared === current) {
          shared = null;
        }
        const target = current.destination;
        current.destination = null;
        target?.state("paused");
        if (target) {
          target.error(current.finishMessage ?? speechRestartGuidance());
        }
      },
      () => {
        if (shared === current && !current.ending) {
          markCaptureReady();
        }
      },
    );
    const current: SharedDictation = {
      session,
      destination,
      capturing: false,
      ending: false,
      startupTimer: undefined,
      finishMessage: null,
      finalizedThrough: -1,
      observedThrough: -1,
      discardThrough: -1,
    };
    shared = current;
    const markCaptureReady = () => {
      if (!current.capturing) {
        clearStartupTimer(current);
        current.capturing = true;
        current.destination?.state("listening");
      }
    };
    current.startupTimer = setTimeout(() => {
      if (shared !== current || current.capturing || current.ending) {
        return;
      }
      current.finishMessage = "Speech input did not start. Tap the microphone to retry.";
      current.ending = true;
      session.record("start-timeout");
      session.abort();
    }, startupTimeoutMs);
    recognition.onresult = (event) => {
      if (shared !== current || current.ending) {
        return;
      }
      markCaptureReady();
      const target = current.destination;
      const accepting = target?.enabled() && document.visibilityState !== "hidden";
      if (!accepting && target) {
        pauseSpeechDestination(target);
      }
      current.observedThrough = event.results.length - 1;
      // The browser may withdraw a paused interim even after listening resumes.
      current.discardThrough = accepting
        ? Math.min(current.discardThrough, current.observedThrough)
        : current.observedThrough;
      const start = Math.max(event.resultIndex, current.finalizedThrough + 1);
      for (let index = start; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result) {
          continue;
        }
        session.record(result.isFinal ? "final-result" : "interim-result");
        if (!result.isFinal) {
          continue;
        }
        current.finalizedThrough = index;
        if (!accepting || index <= current.discardThrough) {
          session.record("result-discarded");
          continue;
        }
        const text = result[0]?.transcript?.trim();
        if (text && current.destination === target && target?.enabled()) {
          if (target.text(`${text} `) === false) {
            pauseSpeechDestination(target);
            target.error(
              "Could not send the latest text. Check the draft and reconnect before resuming.",
            );
          }
        }
      }
    };
    recognition.onerror = (event) => {
      if (shared !== current || current.ending) {
        return;
      }
      clearStartupTimer(current);
      session.record("error", event.error);
      const target = current.destination;
      if (target) {
        pauseSpeechDestination(target);
        target.error(
          event.error === "not-allowed" || event.error === "service-not-allowed"
            ? "Microphone access was denied. Allow microphone access and try again."
            : speechRestartGuidance(),
        );
      }
      current.ending = true;
      session.abort();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", pageHide);
    session.start();
  } catch {
    destination.state("paused");
    destination.error(speechRestartGuidance());
  }
}
