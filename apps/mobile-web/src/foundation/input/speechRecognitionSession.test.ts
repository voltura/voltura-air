import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeechSession, getSpeechDiagnostics } from "./speechRecognitionSession";

function recognition() {
  const api: Parameters<typeof createSpeechSession>[0] = {
    continuous: true,
    interimResults: true,
    onstart: null,
    onaudiostart: null,
    onaudioend: null,
    onspeechstart: null,
    onresult: null,
    onend: null,
    onerror: vi.fn(),
    start: vi.fn(),
    abort: vi.fn(),
  };
  return api;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("speech session completion", () => {
  it("starts recognition directly without the unsuccessful extra microphone stream", () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const api = recognition();
    const session = createSpeechSession(api, vi.fn());
    session.start();
    session.start();
    expect(api.start).toHaveBeenCalledOnce();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(getSpeechDiagnostics().lifecycleVersion).toBe(5);
  });

  it("releases callbacks once on native end and ignores late shutdown", () => {
    const api = recognition();
    const onFinish = vi.fn();
    const session = createSpeechSession(api, onFinish);
    session.start();
    const end = api.onend;
    end?.();
    end?.();
    session.abort();
    expect(onFinish).toHaveBeenCalledOnce();
    expect(api.abort).not.toHaveBeenCalled();
    expect(api.onresult).toBeNull();
    expect(api.onerror).toBeNull();
    expect(api.onend).toBeNull();
  });

  it("requests abort once, waits for end and clears the deadline", () => {
    vi.useFakeTimers();
    const api = recognition();
    const onFinish = vi.fn();
    const session = createSpeechSession(api, onFinish);
    session.start();
    session.abort();
    session.abort();
    expect(api.abort).toHaveBeenCalledOnce();
    expect(onFinish).not.toHaveBeenCalled();
    api.onend?.();
    expect(onFinish).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases a session if abort never signals end", () => {
    vi.useFakeTimers();
    const api = recognition();
    const onFinish = vi.fn();
    const session = createSpeechSession(api, onFinish);
    session.start();
    session.abort();
    vi.advanceTimersByTime(1999);
    expect(onFinish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFinish).toHaveBeenCalledOnce();
    expect(api.onend).toBeNull();
    expect(getSpeechDiagnostics().events.at(-1)?.event).toBe("end-timeout");
  });

  it("cleans up synchronously if abort throws", () => {
    vi.useFakeTimers();
    const api = recognition();
    api.abort = () => {
      throw new Error("abort failed");
    };
    const onFinish = vi.fn();
    const session = createSpeechSession(api, onFinish);
    session.start();
    session.abort();
    expect(onFinish).toHaveBeenCalledOnce();
    expect(api.onend).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(getSpeechDiagnostics().events.at(-1)?.event).toBe("abort-failed");
  });

  it("finishes a failed start without aborting an unstarted recognizer", () => {
    const api = recognition();
    api.start = () => {
      throw new Error("start failed");
    };
    const error = api.onerror;
    const onFinish = vi.fn();
    const session = createSpeechSession(api, onFinish);
    session.start();
    session.start();
    expect(error).toHaveBeenCalledWith({ error: "start-failed" });
    expect(api.abort).not.toHaveBeenCalled();
    expect(onFinish).toHaveBeenCalledOnce();
  });
});
