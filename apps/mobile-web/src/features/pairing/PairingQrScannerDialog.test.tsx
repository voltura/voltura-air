import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQrDecoderSession } from "../../foundation/pairing/qrCode";
import { PairingQrScannerDialog } from "./PairingQrScannerDialog";
import { canUseLivePairingQrScanner } from "./pairingQrCapability";

vi.mock("../../foundation/pairing/qrCode", () => ({
  createQrDecoderSession: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function fakeStream() {
  const listeners = new Map<string, EventListener>();
  const track = {
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      listeners.set(type, listener);
    }),
    removeEventListener: vi.fn((type: string) => {
      listeners.delete(type);
    }),
    stop: vi.fn(),
  } as unknown as MediaStreamTrack;
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return { listeners, stream, track };
}

describe("PairingQrScannerDialog", () => {
  const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(
      HTMLMediaElement.HAVE_CURRENT_DATA,
    );
    vi.mocked(createQrDecoderSession).mockReturnValue({
      decode: vi.fn(() => new Promise<string | null>(() => undefined)),
      dispose: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalMediaDevices) {
      Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
    } else {
      Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("requires HTTPS and the camera API without identifying the browser", () => {
    const mediaDevices = { getUserMedia: vi.fn() } as unknown as MediaDevices;
    expect(canUseLivePairingQrScanner("https:", mediaDevices)).toBe(true);
    expect(canUseLivePairingQrScanner("http:", mediaDevices)).toBe(false);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    expect(canUseLivePairingQrScanner("https:")).toBe(false);
  });

  it("supports photo mode with a restricted camera capability getter", () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      get() {
        throw new DOMException("Unavailable", "SecurityError");
      },
    });
    expect(canUseLivePairingQrScanner("https:")).toBe(false);
    expect(canUseLivePairingQrScanner("http:")).toBe(false);
  });

  function preview() {
    vi.useFakeTimers();
    const camera = fakeStream();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(camera.stream) },
    });
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(480);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const accept = vi.fn(() => true),
      fallback = vi.fn(),
      dispose = vi.fn(),
      decode = vi.fn().mockResolvedValue("offline");
    vi.mocked(createQrDecoderSession).mockReturnValue({ decode, dispose });
    render(<PairingQrScannerDialog attemptId={27} onAccept={accept} onFallback={fallback} />);
    const video = screen.getByLabelText<HTMLVideoElement>("Camera view for pairing QR code");
    return { camera, video, accept, fallback, dispose, decode };
  }

  it.each(["callback registration", "frame metrics"])(
    "continues on the playback clock after %s fails",
    async (mode) => {
      const { video, camera, accept } = preview();
      const unavailable = () => {
        throw new DOMException("Unsupported", "NotSupportedError");
      };
      if (mode === "callback registration") {
        video.requestVideoFrameCallback = unavailable;
        video.cancelVideoFrameCallback = vi.fn();
      } else {
        Object.defineProperty(video, "requestVideoFrameCallback", { value: undefined });
        video.getVideoPlaybackQuality = unavailable;
      }
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(accept).toHaveBeenCalledOnce();
      expect(camera.track.stop).toHaveBeenCalledOnce();
    },
  );

  it.each(["dispose", "stop", "callback"])(
    "finishes scanner cleanup and photo handoff after a failed %s",
    async (mode) => {
      const { camera, video, fallback, dispose } = preview();
      const fail = () => {
        throw new DOMException("Already gone", "InvalidStateError");
      };
      const stop = vi.fn();
      video.requestVideoFrameCallback = () => 12;
      video.cancelVideoFrameCallback = mode === "callback" ? fail : vi.fn();
      if (mode === "stop") {
        const first = { stop: fail } as unknown as MediaStreamTrack;
        camera.stream.getTracks = () => [first, camera.track];
      }
      if (mode === "dispose") {
        dispose.mockImplementation(fail);
      }
      camera.track.stop = stop;
      await act(() => vi.advanceTimersByTimeAsync(100));
      fireEvent.click(screen.getByRole("button", { name: "Take photo instead" }));
      expect(stop).toHaveBeenCalledOnce();
      expect(dispose).toHaveBeenCalledOnce();
      expect(video.srcObject).toBeNull();
      expect(fallback).toHaveBeenCalledWith(27, expect.any(String), true);
    },
  );

  it("does not request the camera when opened while the document is already hidden", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    const fallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={30} onAccept={vi.fn()} onFallback={fallback} />);
    await waitFor(() => expect(fallback).toHaveBeenCalledOnce());
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("releases an already-ended camera track instead of waiting for frames forever", async () => {
    const owned = fakeStream();
    Object.defineProperty(owned.track, "readyState", { value: "ended" });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(owned.stream) },
    });
    const fallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={31} onAccept={vi.fn()} onFallback={fallback} />);
    await waitFor(() => expect(fallback).toHaveBeenCalledOnce());
    expect(owned.track.stop).toHaveBeenCalledOnce();
    expect(createQrDecoderSession).not.toHaveBeenCalled();
  });

  it("requests only the preferred rear video camera and stops a late grant after unmount", async () => {
    const camera = deferred<MediaStream>();
    const getUserMedia = vi.fn(() => camera.promise);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    const owned = fakeStream();
    const view = render(
      <PairingQrScannerDialog attemptId={7} onAccept={vi.fn()} onFallback={vi.fn()} />,
    );

    await waitFor(() =>
      expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      }),
    );
    view.unmount();
    camera.resolve(owned.stream);

    await waitFor(() => {
      expect(owned.track.stop).toHaveBeenCalledOnce();
    });
    expect(createQrDecoderSession).not.toHaveBeenCalled();
  });

  it("requests the physical camera once when React replays the scanner effect", async () => {
    const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => undefined));
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    render(
      <StrictMode>
        <PairingQrScannerDialog attemptId={8} onAccept={vi.fn()} onFallback={vi.fn()} />
      </StrictMode>,
    );
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  });

  it("turns permission rejection into photo fallback without opening the picker", async () => {
    const getUserMedia = vi.fn(() => Promise.reject(new DOMException("Denied", "NotAllowedError")));
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    const onFallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={9} onAccept={vi.fn()} onFallback={onFallback} />);

    await waitFor(() => {
      expect(onFallback).toHaveBeenCalledExactlyOnceWith(
        9,
        "Camera access was not allowed. Take a photo of the QR code instead.",
        false,
      );
    });
  });

  it("contains synchronous camera API failures and offers photo fallback", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () => {
          throw new Error("camera unavailable");
        },
      },
    });
    const onFallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={20} onAccept={vi.fn()} onFallback={onFallback} />);
    await waitFor(() => expect(onFallback).toHaveBeenCalledOnce());
    expect(onFallback).toHaveBeenCalledWith(20, expect.stringContaining("Camera access"), false);
  });

  it("does not schedule decoding after a canceled video play resolves late", async () => {
    const owned = fakeStream();
    const playback = deferred<void>();
    vi.mocked(HTMLMediaElement.prototype.play).mockReturnValue(playback.promise);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(owned.stream) },
    });
    const view = render(
      <PairingQrScannerDialog attemptId={21} onAccept={vi.fn()} onFallback={vi.fn()} />,
    );
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce());
    const preview = document.querySelector("video");
    expect(preview?.srcObject).toBe(owned.stream);
    view.unmount();
    const timeout = vi.spyOn(window, "setTimeout");
    await act(async () => {
      playback.resolve();
      await playback.promise;
    });
    expect(timeout).not.toHaveBeenCalled();
    expect(owned.track.stop).toHaveBeenCalledOnce();
    expect(preview?.srcObject).toBeNull();
  });

  it("resets camera readiness and permission feedback for a replacement attempt", async () => {
    const owned = fakeStream();
    const nextCamera = deferred<MediaStream>();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(owned.stream)
      .mockReturnValue(nextCamera.promise);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    const view = render(
      <PairingQrScannerDialog attemptId={22} onAccept={vi.fn()} onFallback={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Point the camera"),
    );
    view.rerender(
      <PairingQrScannerDialog attemptId={23} onAccept={vi.fn()} onFallback={vi.fn()} />,
    );
    expect(screen.getByRole("status").textContent).toBe("Waiting for camera permission…");
    expect(document.querySelector(".pairing-qr-waiting")).not.toBeNull();
  });

  it("decodes one centered frame at a time and releases the complete attempt after acceptance", async () => {
    const owned = fakeStream();
    const getUserMedia = vi.fn(() => Promise.resolve(owned.stream));
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(1280);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(720);
    const getImageData = vi.fn(
      () =>
        ({
          data: new Uint8ClampedArray(640 * 640 * 4),
          height: 640,
          width: 640,
        }) as ImageData,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData,
    } as unknown as CanvasRenderingContext2D);
    const dispose = vi.fn();
    const decode = vi.fn(() => Promise.resolve("https://voltura.se/a/route?v=1.0.0#token"));
    vi.mocked(createQrDecoderSession).mockReturnValue({ decode, dispose });
    const onAccept = vi.fn(() => true);
    const removePageListener = vi.spyOn(window, "removeEventListener");
    const removeVisibilityListener = vi.spyOn(document, "removeEventListener");

    render(<PairingQrScannerDialog attemptId={10} onAccept={onAccept} onFallback={vi.fn()} />);

    await waitFor(() => {
      expect(onAccept).toHaveBeenCalledOnce();
    });
    expect(decode).toHaveBeenCalledOnce();
    expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 640, 640);
    expect(dispose).toHaveBeenCalledOnce();
    expect(owned.track.stop).toHaveBeenCalledOnce();
    expect(removePageListener).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(removeVisibilityListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });

  it("keeps the waiting state until a frame arrives and falls back if frames stop", async () => {
    vi.useFakeTimers();
    const owned = fakeStream();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(owned.stream) },
    });
    const width = vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(0);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(480);
    const time = vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockReturnValue(0);
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const decode = vi.fn().mockResolvedValue(null);
    vi.mocked(createQrDecoderSession).mockReturnValue({ decode, dispose: vi.fn() });
    const fallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={24} onAccept={vi.fn()} onFallback={fallback} />);
    const video = screen.getByLabelText<HTMLVideoElement>("Camera view for pairing QR code");
    let frameCount = 1;
    video.getVideoPlaybackQuality = () => ({
      creationTime: 0,
      droppedVideoFrames: 0,
      corruptedVideoFrames: 0,
      totalVideoFrames: frameCount,
    });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(document.querySelector(".pairing-qr-waiting")).not.toBeNull();
    expect(decode).not.toHaveBeenCalled();

    width.mockReturnValue(640);
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(document.querySelector(".pairing-qr-waiting")).toBeNull();
    expect(decode).toHaveBeenCalledOnce();
    frameCount += 1;
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(decode).toHaveBeenCalledTimes(2);
    expect(getContext).toHaveBeenCalledOnce();

    await act(() => vi.advanceTimersByTimeAsync(1000));
    time.mockReturnValue(1.25);
    await act(() => vi.advanceTimersByTimeAsync(4300));
    expect(decode).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledExactlyOnceWith(
      24,
      "The camera stopped producing frames. Take a photo of the QR code instead.",
      false,
    );
    expect(owned.track.stop).toHaveBeenCalledOnce();
  });

  it("waits for fresh presented frames and cancels an outstanding callback on stall", async () => {
    vi.useFakeTimers();
    const owned = fakeStream();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(owned.stream) },
    });
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(480);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const decode = vi.fn().mockResolvedValue(null);
    const dispose = vi.fn();
    vi.mocked(createQrDecoderSession).mockReturnValue({ decode, dispose });
    const fallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={25} onAccept={vi.fn()} onFallback={fallback} />);
    const video = screen.getByLabelText<HTMLVideoElement>("Camera view for pairing QR code");
    let callback: VideoFrameRequestCallback | undefined;
    let requestId = 0;
    const request = vi.fn((handler: VideoFrameRequestCallback) => {
      callback = handler;
      return ++requestId;
    });
    const cancel = vi.fn();
    video.requestVideoFrameCallback = request;
    video.cancelVideoFrameCallback = cancel;

    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(request).toHaveBeenCalledOnce();
    expect(decode).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    await act(async () => {
      callback?.(0, {} as VideoFrameCallbackMetadata);
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(decode).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(fallback).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledExactlyOnceWith(2);
    expect(dispose).toHaveBeenCalledOnce();
    expect(owned.track.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
  });

  it("discards an in-flight decode across mute and resumes after fresh camera progress", async () => {
    vi.useFakeTimers();
    const owned = fakeStream();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(owned.stream) },
    });
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(480);
    const time = vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockReturnValue(0);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const firstFrame = deferred<string>();
    const decode = vi.fn().mockReturnValueOnce(firstFrame.promise).mockResolvedValue("fresh");
    vi.mocked(createQrDecoderSession).mockReturnValue({ decode, dispose: vi.fn() });
    const accept = vi.fn(() => true);
    const fallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={26} onAccept={accept} onFallback={fallback} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(decode).toHaveBeenCalledOnce();
    await act(async () => {
      Object.defineProperty(owned.track, "muted", { configurable: true, value: true });
      owned.listeners.get("mute")?.(new Event("mute"));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(document.querySelector(".pairing-qr-waiting")).not.toBeNull();

    Object.defineProperty(owned.track, "muted", { value: false });
    firstFrame.resolve("stale");
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(accept).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    time.mockReturnValue(0.75);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(accept).toHaveBeenCalledExactlyOnceWith(26, "fresh");
    expect(owned.listeners.has("mute")).toBe(false);
  });

  it("offers explicit cancellation and same-gesture photo fallback", () => {
    const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => undefined));
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    const onFallback = vi.fn();
    render(<PairingQrScannerDialog attemptId={11} onAccept={vi.fn()} onFallback={onFallback} />);

    fireEvent.click(screen.getByRole("button", { name: "Take photo instead" }));
    expect(onFallback).toHaveBeenLastCalledWith(
      11,
      "Take a clear photo of the QR code shown on the PC.",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onFallback).toHaveBeenLastCalledWith(
      11,
      "Live scanning was cancelled. Take a photo of the QR code instead.",
      false,
    );
  });
});
