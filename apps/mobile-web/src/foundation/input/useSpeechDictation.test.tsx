import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resumeSpeechDestination } from "./keepAliveSpeechDictation";
import { useSpeechDictation } from "./useSpeechDictation";
import { getSpeechDiagnostics } from "./speechRecognitionSession";

class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];
  static deferEnd = false;
  static deferStart = false;

  continuous = false;
  interimResults = false;
  lang = "";
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<
          ArrayLike<{ transcript: string } & { isFinal?: boolean }> & { isFinal?: boolean }
        >;
      }) => void)
    | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onaudioend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  abort = vi.fn(() => {
    if (!MockSpeechRecognition.deferEnd) {
      this.onend?.();
    }
  });
  start = vi.fn(() => {
    if (!MockSpeechRecognition.deferStart) {
      this.onstart?.();
      this.onaudiostart?.();
    }
  });
  stop = vi.fn(() => {
    if (!MockSpeechRecognition.deferEnd) {
      this.onend?.();
    }
  });

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }
}

function installMockSpeechRecognition() {
  vi.stubGlobal("SpeechRecognition", MockSpeechRecognition);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(display-mode: browser)",
  }));
}

function DictationHarness({
  active = true,
  onText = vi.fn(),
  sessionKey,
}: { active?: boolean; onText?: (text: string) => void; sessionKey?: number } = {}) {
  const {
    dictationText,
    isListening,
    isStarting,
    speechError,
    speechNotice,
    startSpeech,
    stopSpeech,
  } = useSpeechDictation(onText, active, sessionKey);

  return (
    <>
      <button type="button" onClick={startSpeech}>
        {isListening ? "Listening" : isStarting ? "Starting" : "Start"}
      </button>
      <button type="button" onClick={stopSpeech}>
        Stop
      </button>
      <output data-testid="dictation-draft">{dictationText}</output>
      <output data-testid="speech-error">{speechError ?? ""}</output>
      <output data-testid="speech-notice">{speechNotice ?? ""}</output>
    </>
  );
}

afterEach(() => {
  cleanup();
  MockSpeechRecognition.instances.forEach((recognition) => recognition.onend?.());
  vi.useRealTimers();
  MockSpeechRecognition.instances = [];
  MockSpeechRecognition.deferEnd = false;
  MockSpeechRecognition.deferStart = false;
  vi.unstubAllGlobals();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

function final(text: string) {
  return Object.assign([{ transcript: text }], { isFinal: true });
}

describe("keep-alive dictation", () => {
  it("requires a new Listen gesture before sending into a replacement paired connection", () => {
    installMockSpeechRecognition();
    const original = vi.fn();
    const replacement = vi.fn();
    const view = render(<DictationHarness onText={original} sessionKey={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const native = MockSpeechRecognition.instances[0]!;
    const first = final("first");
    act(() => native.onresult?.({ resultIndex: 0, results: [first] }));
    view.rerender(<DictationHarness onText={replacement} sessionKey={2} />);
    const paused = final("paused");
    act(() => native.onresult?.({ resultIndex: 1, results: [first, paused] }));
    expect(original).toHaveBeenCalledExactlyOnceWith("first ");
    expect(replacement).not.toHaveBeenCalled();
    expect(screen.getByTestId("dictation-draft").textContent).toBe("first ");

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    act(() => native.onresult?.({ resultIndex: 2, results: [first, paused, final("resumed")] }));
    expect(replacement).toHaveBeenCalledExactlyOnceWith("resumed ");
    expect(MockSpeechRecognition.instances).toHaveLength(1);
  });

  it("only publishes a listening transition once across interim and final results", () => {
    installMockSpeechRecognition();
    const destination = { enabled: () => true, state: vi.fn(), text: vi.fn(), error: vi.fn() };
    resumeSpeechDestination(destination);
    const native = MockSpeechRecognition.instances[0]!;
    const interim = Object.assign([{ transcript: "working" }], { isFinal: false });
    native.onresult?.({ resultIndex: 0, results: [interim] });
    native.onresult?.({ resultIndex: 0, results: [final("done")] });
    expect(destination.state.mock.calls).toEqual([["starting"], ["listening"]]);
    expect(destination.text).toHaveBeenCalledExactlyOnceWith("done ");
  });

  it("keeps one recognizer across pause and both page-switch directions", () => {
    installMockSpeechRecognition();
    const view = render(<DictationHarness key="assistant" />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const native = MockSpeechRecognition.instances[0]!;
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    for (const key of ["dictation", "assistant-again"]) {
      view.rerender(<DictationHarness key={key} />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
    }
    expect(MockSpeechRecognition.instances).toHaveLength(1);
    expect(native.start).toHaveBeenCalledOnce();
    expect(native.stop).not.toHaveBeenCalled();
    expect(native.abort).not.toHaveBeenCalled();
  });

  it("discards paused words and delayed final revisions without replaying old results", () => {
    installMockSpeechRecognition();
    const onText = vi.fn();
    render(<DictationHarness onText={onText} />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const native = MockSpeechRecognition.instances[0]!;
    const first = final("first");
    const paused = Object.assign([{ transcript: "private" }], { isFinal: false });
    act(() => native.onresult?.({ resultIndex: 0, results: [first] }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    act(() => native.onresult?.({ resultIndex: 1, results: [first, paused] }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    act(() => native.onresult?.({ resultIndex: 1, results: [first, final("private")] }));
    const resumed = [first, final("private"), final("resumed")];
    act(() => native.onresult?.({ resultIndex: 2, results: resumed }));
    act(() => native.onresult?.({ resultIndex: 0, results: resumed }));
    expect(onText.mock.calls).toEqual([["first "], ["resumed "]]);
    expect(getSpeechDiagnostics().events).toContainEqual(
      expect.objectContaining({ event: "result-discarded" }),
    );
    expect(JSON.stringify(getSpeechDiagnostics())).not.toContain("private");
  });

  it.each(["before", "after"])(
    "delivers new speech when a paused interim is withdrawn %s resume",
    (timing) => {
      installMockSpeechRecognition();
      const onText = vi.fn();
      render(<DictationHarness onText={onText} />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      const native = MockSpeechRecognition.instances[0]!;
      const first = final("first");
      act(() => native.onresult?.({ resultIndex: 0, results: [first] }));

      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      const withdrawn = Object.assign([{ transcript: "paused" }], { isFinal: false });
      act(() => native.onresult?.({ resultIndex: 1, results: [first, withdrawn] }));
      const withdraw = () => act(() => native.onresult?.({ resultIndex: 1, results: [first] }));
      if (timing === "before") {
        withdraw();
      }
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      if (timing === "after") {
        withdraw();
      }
      act(() => native.onresult?.({ resultIndex: 1, results: [first, final("resumed")] }));

      expect(onText.mock.calls).toEqual([["first "], ["resumed "]]);
    },
  );

  it.each(["disable", "hide", "unmount"])(
    "detaches delivery without killing capture on %s",
    (action) => {
      installMockSpeechRecognition();
      const onText = vi.fn();
      const view = render(<DictationHarness onText={onText} />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      const native = MockSpeechRecognition.instances[0]!;
      if (action === "disable") {
        view.rerender(<DictationHarness active={false} onText={onText} />);
      }
      if (action === "unmount") {
        view.unmount();
      }
      if (action === "hide") {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        fireEvent(document, new Event("visibilitychange"));
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        fireEvent(document, new Event("visibilitychange"));
      }
      act(() => native.onresult?.({ resultIndex: 0, results: [final("ignored")] }));
      expect(onText).not.toHaveBeenCalled();
      expect(native.abort).not.toHaveBeenCalled();
      expect(native.stop).not.toHaveBeenCalled();
    },
  );

  it.each(["browser", "installed"])(
    "shows conditional %s restart guidance after 15 seconds",
    (mode) => {
      vi.useFakeTimers();
      installMockSpeechRecognition();
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches:
          query ===
          (mode === "installed" ? "(display-mode: standalone)" : "(display-mode: browser)"),
      }));
      render(<DictationHarness />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      act(() => {
        vi.advanceTimersByTime(14999);
      });
      expect(screen.getByTestId("speech-notice").textContent).toBe("");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByTestId("speech-notice").textContent).toContain(
        "If you have been speaking",
      );
      expect(screen.getByTestId("speech-notice").textContent).toContain(
        mode === "installed" ? "Voltura Air app" : "web browser",
      );
      const native = MockSpeechRecognition.instances[0]!;
      act(() => native.onresult?.({ resultIndex: 0, results: [final("working")] }));
      expect(screen.getByTestId("speech-notice").textContent).toBe("");
      act(() => {
        vi.advanceTimersByTime(15000);
      });
      expect(screen.getByTestId("speech-notice").textContent).not.toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      expect(screen.getByTestId("speech-notice").textContent).toBe("");
      act(() => {
        vi.advanceTimersByTime(15000);
      });
      expect(screen.getByTestId("speech-notice").textContent).toBe("");
    },
  );

  it("clears a native start that never responds and allows a microphone retry", () => {
    vi.useFakeTimers();
    installMockSpeechRecognition();
    MockSpeechRecognition.deferStart = true;
    MockSpeechRecognition.deferEnd = true;
    render(<DictationHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    act(() => {
      vi.advanceTimersByTime(15000);
      MockSpeechRecognition.instances[0]!.onaudiostart?.();
    });
    expect(screen.getByRole("button", { name: "Starting" })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(MockSpeechRecognition.instances[0]!.onend).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(MockSpeechRecognition.instances[0]!.onend).toBeNull();
    expect(screen.getByTestId("speech-error").textContent).toBe(
      "Speech input did not start. Tap the microphone to retry.",
    );
    expect(MockSpeechRecognition.instances[0]!.abort).toHaveBeenCalledOnce();

    MockSpeechRecognition.deferStart = false;
    MockSpeechRecognition.deferEnd = false;
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(MockSpeechRecognition.instances).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Listening" })).toBeTruthy();
  });

  it("aborts on pagehide and ignores old speech callbacks after returning", () => {
    vi.useFakeTimers();
    installMockSpeechRecognition();
    MockSpeechRecognition.deferEnd = true;
    const onText = vi.fn();
    render(<DictationHarness onText={onText} />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const previous = MockSpeechRecognition.instances[0]!;
    const lateResult = previous.onresult!;
    const lateEnd = previous.onend!;
    fireEvent(window, new Event("pagehide"));
    expect(previous.abort).toHaveBeenCalledOnce();
    act(() => {
      lateResult({ resultIndex: 0, results: [final("before")] });
      vi.advanceTimersByTime(2000);
    });
    expect(previous.onresult).toBeNull();
    fireEvent(window, new Event("pageshow"));
    expect(MockSpeechRecognition.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    act(() => {
      lateResult({ resultIndex: 0, results: [final("after")] });
      lateEnd();
      MockSpeechRecognition.instances[1]!.onresult?.({ resultIndex: 0, results: [final("fresh")] });
    });
    expect(onText).toHaveBeenCalledOnce();
    expect(onText).toHaveBeenCalledWith("fresh ");
    expect(screen.getByRole("button", { name: "Listening" })).toBeTruthy();
  });

  it("cancels the inactivity warning when hidden and requires an explicit resume", () => {
    vi.useFakeTimers();
    installMockSpeechRecognition();
    render(<DictationHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));
    act(() => {
      vi.advanceTimersByTime(20000);
    });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.getByTestId("speech-notice").textContent).toBe("");
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  });

  it("releases listeners on native end and preserves specific permission errors", () => {
    installMockSpeechRecognition();
    render(<DictationHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    act(() => MockSpeechRecognition.instances[0]!.onerror?.({ error: "not-allowed" }));
    expect(screen.getByTestId("speech-error").textContent).toContain(
      "Microphone access was denied",
    );
    expect(MockSpeechRecognition.instances[0]!.onend).toBeNull();
    expect(MockSpeechRecognition.instances).toHaveLength(1);
  });
});

it("keeps manual entry available when the browser blocks speech detection", () => {
  const original = Object.getOwnPropertyDescriptor(window, "SpeechRecognition");
  Object.defineProperty(window, "SpeechRecognition", {
    configurable: true,
    get() {
      throw new DOMException("Unavailable", "SecurityError");
    },
  });
  try {
    render(<DictationHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByTestId("dictation-draft")).toBeTruthy();
  } finally {
    if (original) {
      Object.defineProperty(window, "SpeechRecognition", original);
    } else {
      Reflect.deleteProperty(window, "SpeechRecognition");
    }
  }
});

it("retains and reports refused automatic dictation instead of continuing silently", () => {
  installMockSpeechRecognition();
  const onText = vi.fn().mockReturnValue(false);
  render(<DictationHarness onText={onText} />);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  const native = MockSpeechRecognition.instances[0]!;
  act(() => native.onresult?.({ resultIndex: 0, results: [final("first")] }));
  expect(screen.getByTestId("dictation-draft").textContent).toBe("first ");
  expect(screen.getByTestId("speech-error").textContent).toMatch(/could not send/iu);
  expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  expect(native.abort).not.toHaveBeenCalled();
});

it("recovers if native capture has ended and the service never ends", () => {
  vi.useFakeTimers();
  installMockSpeechRecognition();
  const onText = vi.fn();
  render(<DictationHarness onText={onText} />);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  const native = MockSpeechRecognition.instances[0]!;
  act(() => native.onaudioend?.());
  act(() => native.onresult?.({ resultIndex: 0, results: [final("last")] }));
  expect(onText).toHaveBeenCalledWith("last ");
  act(() => {
    vi.advanceTimersByTime(17_001);
  });
  expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  expect(screen.getByTestId("speech-error").textContent).toMatch(/restart/iu);
});

it("can report a service failure even without display mode queries", () => {
  installMockSpeechRecognition();
  vi.stubGlobal("matchMedia", undefined);
  render(<DictationHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  act(() => MockSpeechRecognition.instances[0]?.onerror?.({ error: "network" }));
  expect(screen.getByTestId("speech-error").textContent).toMatch(/restart/iu);
});

it("cancels the audio end deadline if audio starts again", () => {
  vi.useFakeTimers();
  installMockSpeechRecognition();
  render(<DictationHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  const native = MockSpeechRecognition.instances[0]!;
  act(() => native.onaudioend?.());
  act(() => native.onaudiostart?.());
  act(() => {
    vi.advanceTimersByTime(17_001);
  });
  expect(native.abort).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Listening" })).toBeTruthy();
});
