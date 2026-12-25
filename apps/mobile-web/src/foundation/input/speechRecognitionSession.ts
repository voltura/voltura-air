export type SpeechRecognitionConstructor = new () => SpeechRecognition;

interface SpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  abort: () => void;
  start: () => void;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onaudioend: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

type SpeechEvent =
  | "start-requested"
  | "start-timeout"
  | "started"
  | "audio-start"
  | "audio-end"
  | "speech-start"
  | "interim-result"
  | "final-result"
  | "text-paused"
  | "text-resumed"
  | "result-discarded"
  | "error"
  | "abort-requested"
  | "abort-failed"
  | "end"
  | "end-timeout";

export interface SpeechSession {
  start: () => void;
  abort: () => void;
  record: (event: SpeechEvent, error?: string) => void;
}

let nextSession = 0;
const events: { session: number; event: SpeechEvent; elapsedMs: number; error?: string }[] = [];
const errorCodes = new Set([
  "no-speech",
  "aborted",
  "audio-capture",
  "network",
  "not-allowed",
  "service-not-allowed",
  "bad-grammar",
  "language-not-supported",
  "start-failed",
]);

// Bounded, memory-only metadata. Never store audio, transcripts, or browser messages.
// Included only when the user requests the existing mobile diagnostics export.
export function getSpeechDiagnostics() {
  return { lifecycleVersion: 5, events: events.map((event) => ({ ...event })) };
}

export function createSpeechSession(
  recognition: SpeechRecognition,
  onFinish: () => void,
): SpeechSession {
  const id = ++nextSession;
  const startedAt = performance.now();
  let finished = false;
  let recognitionStarted = false;
  let aborting = false;
  let endTimer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(endTimer);
    recognition.onstart = recognition.onaudiostart = recognition.onaudioend = null;
    recognition.onspeechstart =
      recognition.onresult =
      recognition.onerror =
      recognition.onend =
        null;
    onFinish();
  };
  const session: SpeechSession = {
    start() {
      if (finished || recognitionStarted) {
        return;
      }
      recognitionStarted = true;
      session.record("start-requested");
      try {
        recognition.start();
      } catch {
        recognitionStarted = false;
        recognition.onerror?.({ error: "start-failed" });
        session.abort();
      }
    },
    record(event, error) {
      if (finished) {
        return;
      }
      events.push({
        session: id,
        event,
        elapsedMs: Math.round(performance.now() - startedAt),
        ...(error === undefined ? {} : { error: errorCodes.has(error) ? error : "unknown" }),
      });
      if (events.length > 48) {
        events.shift();
      }
    },
    abort() {
      if (finished || aborting) {
        return;
      }
      aborting = true;
      session.record("abort-requested");
      if (!recognitionStarted) {
        finish();
        return;
      }
      // A browser may omit the end event even after accepting an abort.
      endTimer = setTimeout(() => {
        session.record("end-timeout");
        finish();
      }, 2000);
      try {
        recognition.abort();
      } catch {
        session.record("abort-failed");
        finish();
      }
    },
  };
  recognition.onstart = () => session.record("started");
  recognition.onaudioend = () => session.record("audio-end");
  recognition.onspeechstart = () => session.record("speech-start");
  recognition.onend = () => {
    session.record("end");
    finish();
  };
  return session;
}
