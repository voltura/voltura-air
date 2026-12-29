import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPairingKeyMaterial,
  signPrivateKeyPayload,
} from "../../foundation/connection/pairingCredentials";
import { publishPhoneWebcamResult } from "../../foundation/connection/phoneWebcamResultBus";
import type {
  ClientMessage,
  PhoneWebcamCapability,
  PhoneWebcamStartResultMessage,
} from "../../foundation/protocol/messages";
import { hashSessionDescription } from "../../foundation/webrtc/sessionCrypto";
import PhoneWebcamWorkspace from "./PhoneWebcamWorkspace";

const capability: PhoneWebcamCapability = {
  enabled: true,
  permissionGranted: true,
  canUse: true,
  requiresRepair: false,
  microphoneAvailable: false,
  maxWidth: 1920,
  maxHeight: 1080,
  maxFramesPerSecond: 30,
};

const pcId = "http://192.168.1.10:51396";
const defaultHostIdentity = createPairingKeyMaterial()?.reconnectPublicKey;

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => Array.from(items.keys())[index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, String(value));
    },
  } satisfies Storage);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLVideoElement,
  ) {
    if (!this.isConnected && typeof this.requestVideoFrameCallback !== "function") {
      Object.defineProperties(this, {
        readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
        videoWidth: { value: 1280 },
        videoHeight: { value: 720 },
        paused: { value: false },
      });
      let totalVideoFrames = 1;
      Object.assign(this, {
        getVideoPlaybackQuality: () => ({ totalVideoFrames, droppedVideoFrames: 0 }),
      });
      this.dispatchEvent(new Event("timeupdate"));
      totalVideoFrames++;
      this.currentTime = 0.04;
      this.dispatchEvent(new Event("timeupdate"));
    }
    return Promise.resolve();
  });
  vi.stubGlobal("RTCPeerConnection", class {});
});

afterEach(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PhoneWebcamWorkspace", () => {
  async function readyForPreview() {
    const capture = vi.fn().mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)));
    const camera = createTrack("front", 1280, 720);
    stubMediaDevices(capture);
    const send = vi.fn<(message: ClientMessage) => void>();
    const allowed = { ...capability, microphoneAvailable: true };
    const view = renderWorkspace(send, undefined, "secure-direct", "paired", 1, allowed);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    const enableMic = async () => {
      capture.mockResolvedValueOnce(createAudioStream(createAudioTrack()));
      fireEvent.click(screen.getByLabelText("Use microphone"));
      await waitFor(() =>
        expect(screen.getByLabelText<HTMLInputElement>("Use microphone").checked).toBe(true),
      );
    };
    const preview = async () => {
      capture.mockResolvedValueOnce(createStream(camera));
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      await screen.findByText("Private preview. Only you can see this.");
    };
    const changeAccess = (granted: boolean) =>
      view.rerender(
        workspace(send, undefined, "secure-direct", "paired", 1, {
          ...allowed,
          canUse: granted,
          permissionGranted: granted,
        }),
      );
    return { capture, send, camera, enableMic, preview, changeAccess };
  }

  it("retires a frozen private preview without publishing or restarting it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { camera, preview, send } = await readyForPreview();
    const video = screen.getByLabelText<HTMLVideoElement>("Selected phone camera view");
    Object.defineProperties(video, {
      paused: { value: false },
      readyState: { value: 4 },
      videoWidth: { value: 1280 },
      videoHeight: { value: 720 },
    });
    let dropped = 0;
    Object.assign(video, {
      getVideoPlaybackQuality: () => ({
        totalVideoFrames: 60 + dropped,
        droppedVideoFrames: dropped++,
      }),
    });
    await preview();
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toMatch(/preview stopped/i);
  });

  it("keeps a blocked camera getter from taking down the webcam workspace", () => {
    vi.stubGlobal("navigator", {
      get mediaDevices() {
        throw new DOMException("Restricted", "SecurityError");
      },
    });
    renderWorkspace(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    expect(screen.getByText("This browser does not provide camera capture.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("restores truthful guidance on a newly allowed webcam", async () => {
    const { changeAccess } = await readyForPreview();
    changeAccess(false);
    expect(screen.getByRole("status").textContent).toContain("not allowed");
    changeAccess(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(false);
    expect(screen.getByRole("status").textContent).toContain("Choose a camera");
  });

  it("retires microphone opt-in when the host revokes webcam permission", async () => {
    const { changeAccess, enableMic, capture, camera } = await readyForPreview();
    await enableMic();
    changeAccess(false);
    changeAccess(true);
    expect(screen.getByLabelText<HTMLInputElement>("Use microphone").checked).toBe(false);
    capture.mockResolvedValueOnce(createStream(camera));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(capture.mock.calls[2]?.[0]).toMatchObject({ audio: false }));
  });

  it.each(["idle", "preview"])(
    "clears the ready notice after switching off microphone in %s",
    async (mode) => {
      const { enableMic, preview } = await readyForPreview();
      if (mode === "preview") {
        await preview();
      }
      await enableMic();
      expect(screen.getByRole("status").textContent).toContain("microphone is ready");
      fireEvent.click(screen.getByLabelText("Use microphone"));
      expect(screen.getByRole("status").textContent).toContain(
        mode === "preview" ? "Private preview." : "Choose a camera",
      );
    },
  );

  it("leaves the microphone opt-out visible in private preview during temporary camera discovery loss", async () => {
    const { enableMic, preview, send } = await readyForPreview();
    await enableMic();
    await preview();
    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValueOnce([]);
    await act(async () => {
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      await Promise.resolve();
    });
    expect(screen.queryByLabelText("Camera")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(false);
    const microphone = screen.getByLabelText<HTMLInputElement>("Use microphone");
    expect(microphone.checked).toBe(true);
    fireEvent.click(microphone);
    expect(microphone.checked).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("retires local preview when a camera grant is reset to prompt", async () => {
    const camera = createTrack("front", 1280, 720);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(camera));
    stubMediaDevices(capture);
    const permission = Object.assign(new EventTarget(), { state: "granted" });
    Object.assign(navigator, { permissions: { query: () => Promise.resolve(permission) } });
    const send = vi.fn();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    await screen.findByText("Private preview. Only you can see this.");
    act(() => {
      permission.state = "prompt";
      permission.dispatchEvent(new Event("change"));
    });
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Allow camera access" })).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps private preview running through rotation without readable camera settings", async () => {
    const { camera, preview, send } = await readyForPreview();
    await preview();
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("1280×720");
    camera.getSettings = () => {
      throw new DOMException("Settings unavailable", "NotReadableError");
    };
    const video = screen.getByLabelText("Selected phone camera view");
    fireEvent(video, new Event("resize"));
    expect(status.textContent).not.toContain("1280×720");
    expect(status.textContent).toContain("Private preview.");
    expect(camera.stop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("clears the disconnected status after probe interruption and successful reconnect", async () => {
    const pending = createDeferred<MediaStream>();
    stubMediaDevices(vi.fn().mockReturnValueOnce(pending.promise));
    const send = vi.fn();
    const view = renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    view.rerender(workspace(send, undefined, "secure-direct", "connecting", 1));
    expect(screen.getByRole("status").textContent).toContain("Waiting for the PC");
    view.rerender(workspace(send, undefined, "secure-direct", "paired", 2));
    const late = createTrack("probe", 640, 480);
    await act(async () => {
      pending.resolve(createStream(late));
      await pending.promise;
    });
    expect(late.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toContain("Allow camera access");
  });

  it("directs a device with a missing PC identity pin to pair again", () => {
    renderWorkspace(vi.fn(), undefined, "secure-direct", "paired", 1, {
      ...capability,
      canUse: false,
      requiresRepair: true,
    });

    expect(screen.getByRole("status").textContent).toContain(
      "Pair with the PC again to use Phone webcam.",
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Allow camera access" }).disabled,
    ).toBe(true);
  });

  it("does not enumerate or revive a permission request after unmount", async () => {
    const pending = createDeferred<MediaStream>();
    const track = createTrack("permission", 640, 480);
    stubMediaDevices(vi.fn().mockReturnValue(pending.promise));
    const view = renderWorkspace(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    view.unmount();
    await act(async () => {
      await Promise.resolve(pending.resolve(createStream(track)));
    });
    expect(track.stop).toHaveBeenCalled();
    expect(navigator.mediaDevices.enumerateDevices).not.toHaveBeenCalled();
  });

  it("does not report camera access when the permission probe returned an ended camera", async () => {
    const ended = Object.assign(createTrack("front", 640, 480), { readyState: "ended" });
    stubMediaDevices(vi.fn().mockResolvedValue(createStream(ended)));
    renderWorkspace(vi.fn());

    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));

    expect(await screen.findByText("The phone camera could not be opened.")).toBeTruthy();
    expect(ended.stop).toHaveBeenCalledOnce();
    expect(navigator.mediaDevices.enumerateDevices).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Camera")).toBeNull();
  });

  it("discovers a camera after an empty first enumeration without asking for capture again", async () => {
    const capture = vi.fn().mockResolvedValue(createStream(createTrack("front", 640, 480)));
    stubMediaDevices(capture);
    const devices = navigator.mediaDevices;
    vi.mocked(devices.enumerateDevices).mockResolvedValueOnce([]);
    renderWorkspace(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByText("No camera is available.");

    act(() => {
      devices.dispatchEvent(new Event("devicechange"));
    });

    expect(await screen.findByRole("option", { name: "Front Camera" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Choose a camera");
    expect(capture).toHaveBeenCalledOnce();
  });

  it("coalesces bursts of device changes while browser enumeration is pending", async () => {
    stubMediaDevices(vi.fn().mockResolvedValue(createStream(createTrack("front", 640, 480))));
    const devices = navigator.mediaDevices;
    const enumerate = vi.mocked(devices.enumerateDevices);
    renderWorkspace(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByRole("option", { name: "Front Camera" });
    const pending = createDeferred<MediaDeviceInfo[]>();
    const newest = createDeferred<MediaDeviceInfo[]>();
    enumerate.mockReturnValueOnce(pending.promise).mockReturnValueOnce(newest.promise);

    act(() => {
      for (let index = 0; index < 5; index += 1) {
        devices.dispatchEvent(new Event("devicechange"));
      }
    });
    expect(enumerate).toHaveBeenCalledTimes(2);
    await act(() => {
      pending.resolve([]);
      return pending.promise;
    });
    expect(enumerate).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("option", { name: "Front Camera" })).toBeTruthy();
    await act(() => {
      newest.resolve([]);
      return newest.promise;
    });
    expect(screen.queryByRole("option", { name: "Front Camera" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("No camera is available.");
  });

  it.each(["hidden", "disconnect", "revoked"])(
    "releases a permission probe during %s even while enumeration is pending",
    async (reason) => {
      const pending = createDeferred<MediaDeviceInfo[]>();
      const track = createTrack("permission", 640, 480);
      stubMediaDevices(vi.fn().mockResolvedValue(createStream(track)));
      vi.mocked(navigator.mediaDevices.enumerateDevices).mockReturnValue(pending.promise);
      const send = vi.fn();
      const hostKey = createPairingKeyMaterial()?.reconnectPublicKey;
      const view = renderWorkspace(send, hostKey);
      fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
      await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
      if (reason === "hidden") {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        fireEvent(document, new Event("visibilitychange"));
      } else {
        view.rerender(
          workspace(
            send,
            hostKey,
            "secure-direct",
            reason === "disconnect" ? "connecting" : "paired",
            1,
            reason === "revoked" ? { ...capability, canUse: false } : capability,
          ),
        );
      }
      expect(track.stop).toHaveBeenCalled();
      await act(async () => {
        await Promise.resolve(
          pending.resolve([
            { kind: "videoinput", deviceId: "late", label: "Late camera" } as MediaDeviceInfo,
          ]),
        );
      });
      expect(screen.queryByLabelText("Camera")).toBeNull();
    },
  );

  it.each(["missing", "ended", "settings"])(
    "releases every acquired track when selected camera video is %s",
    async (failure) => {
      const permission = createTrack("permission", 640, 480);
      const video = createTrack("front", 1920, 1080);
      const audio = createAudioTrack();
      if (failure === "ended") {
        Object.assign(video, { readyState: "ended" });
      }
      if (failure === "settings") {
        video.getSettings = () => {
          throw new Error("Camera disappeared");
        };
      }
      const stream =
        failure === "missing" ? createAudioStream(audio) : createAvStream(video, audio);
      stubMediaDevices(
        vi.fn().mockResolvedValueOnce(createStream(permission)).mockResolvedValueOnce(stream),
      );
      storeReconnectKey();
      const send = vi.fn();
      renderWorkspace(send);
      fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
      await screen.findByLabelText("Camera");
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await screen.findByText("The selected camera could not be started.");
      expect(audio.stop).toHaveBeenCalled();
      if (failure !== "missing") {
        expect(video.stop).toHaveBeenCalled();
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("starts transport without waiting for a stalled local preview play promise", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockReturnValue(new Promise<void>(() => undefined));
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080))),
    );
    storeReconnectKey();
    const send = vi.fn();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await findStart(send, 1);
  });

  it("does not open a video fallback after an audio acquisition is canceled", async () => {
    const pending = createDeferred<MediaStream>();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockReturnValueOnce(pending.promise);
    stubMediaDevices(getUserMedia);
    storeReconnectKey();
    renderWorkspace(vi.fn(), undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => {
      await Promise.resolve(pending.reject(new DOMException("Canceled", "AbortError")));
    });
    expect(getUserMedia).toHaveBeenCalledTimes(3);
  });

  it("ignores an old microphone denial after a newer permission succeeds", async () => {
    const pending = createDeferred<MediaStream>();
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(createAudioStream(createAudioTrack())),
    );
    const send = vi.fn();
    const key = createPairingKeyMaterial()?.reconnectPublicKey;
    const withMic = { ...capability, microphoneAvailable: true };
    const view = renderWorkspace(send, key, "secure-direct", "paired", 1, withMic);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    view.rerender(workspace(send, key, "secure-direct", "paired", 1, capability));
    await act(async () => {
      await Promise.resolve(undefined);
    });
    view.rerender(workspace(send, key, "secure-direct", "paired", 1, withMic));
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );
    await act(async () => {
      await Promise.resolve(pending.reject(new DOMException("Denied", "NotAllowedError")));
    });
    expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true);
    expect(
      screen.queryByText("Microphone access was not allowed or no microphone is available."),
    ).toBeNull();
  });

  it("rejects an already-ended microphone permission probe", async () => {
    const audio = createAudioTrack();
    Object.assign(audio, { readyState: "ended" });
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(audio)),
    );
    renderWorkspace(vi.fn(), undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await screen.findByText("Microphone access was not allowed or no microphone is available.");
    expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(false);
    expect(audio.stop).toHaveBeenCalled();
  });

  it("falls back to video when the requested microphone is already ended", async () => {
    const deadAudio = createAudioTrack();
    Object.assign(deadAudio, { readyState: "ended" });
    const failedVideo = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockResolvedValueOnce(createAvStream(failedVideo, deadAudio))
      .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080)));
    stubMediaDevices(getUserMedia);
    storeReconnectKey();
    const send = vi.fn();
    renderWorkspace(send, undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect((await findStart(send, 1)).useMicrophone).toBe(false);
    expect(deadAudio.stop).toHaveBeenCalled();
    expect(failedVideo.stop).toHaveBeenCalled();
  });

  it.each(["ended", "ends-during-attach", "settings-failure"])(
    "keeps the current camera when replacement has %s",
    async (failure) => {
      const first = createTrack("front", 1920, 1080);
      const next = createTrack("back", 1920, 1080);
      const deferred = createDeferred<void>();
      const sender = new FakeSender();
      if (failure === "ended") {
        Object.assign(next, { readyState: "ended" });
      }
      if (failure === "settings-failure") {
        next.getSettings = () => {
          throw new Error("Camera unavailable");
        };
      }
      if (failure === "ends-during-attach") {
        sender.replaceTrack.mockResolvedValueOnce(undefined).mockReturnValueOnce(deferred.promise);
      }
      await establishStreamingSession(
        vi
          .fn()
          .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
          .mockResolvedValueOnce(createStream(first))
          .mockResolvedValueOnce(createStream(next)),
        sender,
      );
      fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
      if (failure === "ends-during-attach") {
        await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(next));
        Object.assign(next, { readyState: "ended" });
        await act(async () => {
          await Promise.resolve(deferred.resolve());
        });
      }
      await waitFor(() => expect(next.stop).toHaveBeenCalled());
      expect(first.stop).not.toHaveBeenCalled();
      if (failure === "ends-during-attach") {
        expect(sender.replaceTrack).toHaveBeenLastCalledWith(first);
      }
      expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("front");
    },
  );

  it("releases both camera streams when a dead replacement cannot restore the sender", async () => {
    const first = createTrack("front", 1920, 1080);
    const next = createTrack("back", 1920, 1080);
    const deferred = createDeferred<void>();
    const sender = new FakeSender();
    sender.replaceTrack
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(deferred.promise)
      .mockRejectedValueOnce(new Error("Sender closed during rollback"));
    const { send } = await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(next)),
      sender,
    );
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(next));
    Object.assign(next, { readyState: "ended" });
    await act(async () => {
      deferred.resolve();
      await Promise.resolve();
    });
    await screen.findByText("The camera connection could not be restored.");
    expect(first.stop).toHaveBeenCalledOnce();
    expect(next.stop).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
  });

  it("allows a retry after initial camera capture times out and stops any late input", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const nativeCapture = createDeferred<MediaStream>();
    const lateTrack = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockReturnValueOnce(nativeCapture.promise)
      .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080)));
    stubMediaDevices(getUserMedia);
    storeReconnectKey();
    const hostKey = createPairingKeyMaterial()!;
    const send = vi.fn();
    renderWorkspace(send, hostKey.reconnectPublicKey);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole("status").textContent).toContain("The camera did not start in time.");
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.start" }));
    await act(() => {
      nativeCapture.resolve(createStream(lateTrack));
      return nativeCapture.promise;
    });
    expect(lateTrack.stop).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await findStart(send, 1);
    vi.useRealTimers();
  });

  it("ignores duplicate webcam offers and retires stalled setup even if close fires a state event", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const constructed = vi.fn();
    const released = vi.fn();
    const activeTrack = createTrack("front", 1920, 1080);
    const remoteDescription = createDeferred<void>();
    class PendingPeer extends EventTarget {
      connectionState = "new";
      constructor() {
        super();
        constructed();
      }
      setRemoteDescription() {
        return remoteDescription.promise;
      }
      close() {
        released();
        this.connectionState = "closed";
        this.dispatchEvent(new Event("connectionstatechange"));
      }
    }
    vi.stubGlobal("RTCPeerConnection", PendingPeer);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(activeTrack)),
    );
    storeReconnectKey();
    const hostKey = createPairingKeyMaterial()!;
    const send = vi.fn();
    renderWorkspace(send, hostKey.reconnectPublicKey);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const start = await findStart(send, 1);
    publishSignedOffer(start.operationId, hostKey.privateKey);
    publishSignedOffer(start.operationId, hostKey.privateKey);
    expect(constructed).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    await act(() => {
      remoteDescription.reject(new Error("Browser finished closing"));
      return Promise.resolve();
    });
    expect(released).toHaveBeenCalledOnce();
    expect(activeTrack.stop).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.answer" }));
    expect(screen.getByRole("status").textContent).toContain("webcam connection timed out");
    vi.useRealTimers();
  });

  it("does not attach the microphone if Stop wins while the video sender is pending", async () => {
    const videoAttached = createDeferred<void>();
    const sender = new FakeSender();
    sender.replaceTrack.mockReturnValueOnce(videoAttached.promise);
    const audioSender = new FakeSender();
    const addTrack = vi.fn(() => audioSender);
    class PendingPeer extends EventTarget {
      setRemoteDescription() {
        return Promise.resolve();
      }
      getTransceivers() {
        return [
          { receiver: { track: { kind: "video" } }, sender, direction: "recvonly" },
          { receiver: { track: { kind: "audio" } }, sender: audioSender, direction: "recvonly" },
        ];
      }
      addTrack = addTrack;
      close() {
        /* No external resources in this fake. */
      }
    }
    vi.stubGlobal("RTCPeerConnection", PendingPeer);
    const video = createTrack("front", 1920, 1080);
    const audio = createAudioTrack();
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(video, audio)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const hostKey = createPairingKeyMaterial()!;
    renderWorkspace(send, hostKey.reconnectPublicKey, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await screen.findByText("Phone microphone is ready. Start when you are ready.");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const start = await findStart(send, 1);
    publishSignedOffer(start.operationId, hostKey.privateKey, true);
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(video));

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => {
      videoAttached.resolve();
      await videoAttached.promise;
    });

    expect(addTrack).not.toHaveBeenCalled();
    expect(video.stop).toHaveBeenCalledOnce();
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.answer" }));
  });

  it.each(["phone.webcam.start", "phone.webcam.answer"] as const)(
    "releases the selected camera when the transport refuses %s",
    async (messageType) => {
      const permission = createTrack("permission", 640, 480);
      const first = createTrack("front", 1920, 1080);
      const retry = createTrack("front", 1920, 1080);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(permission))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(retry));
      const { send, hostPrivateKey } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
      );
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      send.mockImplementation((message) => message.type !== messageType);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      const start = await findStart(send, 2);
      if (messageType === "phone.webcam.answer") {
        publishSignedOffer(start.operationId, hostPrivateKey);
      }

      const status = await screen.findByText(/could not be sent/);
      expect(status.textContent).toContain("could not be sent");
      expect(retry.stop).toHaveBeenCalledOnce();
      expect(screen.getByText("Reconnecting")).toBeTruthy();
    },
  );

  it("reports a bounded browser negotiation error without exposing SDP", async () => {
    class RejectingPeerConnection {
      readonly iceGatheringState: RTCIceGatheringState = "new";
      connectionState: RTCPeerConnectionState = "new";
      addEventListener() {
        /* This rejection-only peer emits no events. */
      }
      setRemoteDescription() {
        return Promise.reject(
          new DOMException(
            "Unsupported bundled audio offer.\nv=0\na=ice-pwd:private",
            "OperationError",
          ),
        );
      }
      close() {
        this.connectionState = "closed";
      }
    }
    vi.stubGlobal(
      "RTCPeerConnection",
      RejectingPeerConnection as unknown as typeof RTCPeerConnection,
    );
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(selectedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const hostKey = createPairingKeyMaterial();
    if (!hostKey) {
      throw new Error("Host test key is unavailable.");
    }
    renderWorkspace(send, hostKey.reconnectPublicKey);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const start = await findStart(send, 1);
    publishSignedOffer(start.operationId, hostKey.privateKey);

    expect(
      await screen.findByText(
        "This browser could not finish Phone webcam while applying the PC media offer (OperationError: Unsupported bundled audio offer.).",
      ),
    ).toBeTruthy();
  });

  it("expands and restores the camera view without ending its session", () => {
    const send = vi.fn<(message: ClientMessage) => void>();
    renderWorkspace(send);

    fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));

    expect(
      screen.getByLabelText("Camera view").closest(".phone-webcam-workspace")?.className,
    ).toContain("camera-view-expanded");
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("button", { name: "Restore camera view" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Restore camera view" }));

    expect(
      screen.getByLabelText("Camera view").closest(".phone-webcam-workspace")?.className,
    ).not.toContain("camera-view-expanded");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps mute and keyboard dismissal available in the expanded preview", async () => {
    const audio = createAudioTrack();
    await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(createTrack("front", 1080, 1920), audio)),
      new FakeSender(),
      undefined,
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
    const restore = screen.getByRole("button", { name: "Restore camera view" });
    expect(document.activeElement).toBe(restore);
    const mute = screen.getByRole("button", { name: "Mute" });
    expect(mute.closest(".phone-webcam-preview")).toBeTruthy();
    fireEvent.click(mute);
    expect(audio.enabled).toBe(false);
    const stop = screen.getByRole("button", { name: "Stop" });
    fireEvent.keyDown(restore, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(stop);
    fireEvent.keyDown(stop, { key: "Tab" });
    expect(document.activeElement).toBe(restore);

    fireEvent.keyDown(restore, { key: "Escape" });

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand camera view" }));
    expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
  });

  it.each(["Mute", "Stop"])(
    "restores expanded-preview focus when %s becomes unavailable",
    async (action) => {
      const capture = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(
          createAvStream(createTrack("front", 1080, 1920), createAudioTrack()),
        );
      const { send, setPeerState } = await establishStreamingSession(
        capture,
        new FakeSender(),
        undefined,
        true,
      );
      const start = await findStart(send, 1);
      fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
      const restore = screen.getByRole("button", { name: "Restore camera view" });
      const button = screen.getByRole("button", { name: action });
      button.focus();
      expect(document.activeElement).toBe(button);

      if (action === "Mute") {
        act(() => setPeerState("failed"));
        expect(screen.queryByRole("button", { name: action })).toBeNull();
      } else {
        const devices = navigator.mediaDevices;
        vi.mocked(devices.enumerateDevices).mockResolvedValue([]);
        await act(() => {
          devices.dispatchEvent(new Event("devicechange"));
          return Promise.resolve();
        });
        act(() =>
          publishPhoneWebcamResult({
            type: "phone.webcam.ended",
            operationId: start.operationId,
            reason: "host-stopped",
            message: "The PC stopped the webcam.",
          }),
        );
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(
          true,
        );
      }

      expect(document.activeElement).toBe(restore);
      fireEvent.keyDown(restore, { key: "Escape" });
      expect(screen.getByRole("button", { name: "Expand camera view" })).toBeTruthy();
    },
  );

  it("frames privately at the selected cap, switches locally, and starts on that exact stream", async () => {
    const front = createTrack("front", 1280, 720);
    const back = createTrack("back", 720, 1280);
    const privateStream = createStream(back);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(front))
      .mockResolvedValueOnce(privateStream);
    stubMediaDevices(capture);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    fireEvent.change(await screen.findByLabelText("Quality"), { target: { value: "720" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("Private preview. Only you can see this.");
    expect(capture.mock.calls[1]?.[0]).toMatchObject({
      audio: false,
      video: { width: { max: 1280 }, height: { max: 720 } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Private framing grid" }));
    expect(document.querySelector(".phone-webcam-grid")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(front.stop).toHaveBeenCalledOnce());
    const video = screen.getByLabelText<HTMLVideoElement>("Selected phone camera view");
    expect(video.srcObject).toBe(privateStream);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await findStart(send, 1)).toMatchObject({
      captureWidth: 720,
      captureHeight: 1280,
      useMicrophone: false,
    });
    expect(capture).toHaveBeenCalledTimes(3);
    expect(video.srcObject).toBe(privateStream);
    expect(back.stop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(back.stop).toHaveBeenCalledOnce();
  });

  it("never resumes private framing as a live webcam after a page hide", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const video = createTrack("front", 1920, 1080);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(video));
    stubMediaDevices(capture);
    const send = vi.fn();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    await screen.findByText("Private preview. Only you can see this.");
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(video.stop).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(new Event("pageshow"));
    });
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });

  it("requests only opted-in audio when a private preview goes live", async () => {
    const video = createTrack("front", 1920, 1080);
    const microphone = createAudioTrack();
    const preview = createStream(video);
    const addTrack = vi.fn(() => {
      preview.getAudioTracks = () => [microphone as unknown as MediaStreamTrack];
      preview.getTracks = () => [...preview.getVideoTracks(), ...preview.getAudioTracks()];
    });
    preview.addTrack = addTrack;
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockResolvedValueOnce(preview)
      .mockResolvedValueOnce(createAudioStream(microphone));
    stubMediaDevices(capture);
    const send = vi.fn();
    storeReconnectKey();
    renderWorkspace(send, undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    fireEvent.click(await screen.findByLabelText("Use microphone"));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Use microphone").checked).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("Private preview. Only you can see this.");
    expect(capture.mock.calls[2]?.[0]).toMatchObject({ audio: false });
    expect(addTrack).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await findStart(send, 1)).toMatchObject({ useMicrophone: true });
    expect(capture.mock.calls[3]?.[0]).toEqual({ audio: true, video: false });
    expect(addTrack).toHaveBeenCalledWith(microphone);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(microphone.stop).toHaveBeenCalledOnce();
    expect(video.stop).toHaveBeenCalledOnce();
  });

  it("releases the permission probe and lets the user choose a camera before capture starts", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("back", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(selectedTrack));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);

    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByRole("option", { name: "Front Camera" });
    expect(permissionTrack.stop).toHaveBeenCalledOnce();
    expect(getUserMedia.mock.calls[0]?.[0]).toEqual({ audio: false, video: true });
    expect(send).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(getUserMedia.mock.calls[1]?.[0]).toMatchObject({
      audio: false,
      video: { deviceId: { exact: "back" } },
    });
    const start = send.mock.calls[0]?.[0];
    expect(start?.type).toBe("phone.webcam.start");
    if (start?.type === "phone.webcam.start") {
      expect(start).toMatchObject({
        captureWidth: 1920,
        captureHeight: 1080,
        captureFps: 30,
        useMicrophone: false,
      });
    }
  });

  it("refreshes the available cameras without opening capture and keeps duplicate device IDs out", async () => {
    const devices = new EventTarget();
    const getUserMedia = vi.fn().mockResolvedValue(createStream(createTrack("probe", 640, 480)));
    const front = { kind: "videoinput", deviceId: "front", label: "Front Ultra Wide Camera" };
    const rear = { kind: "videoinput", deviceId: "rear", label: "Rear Camera" };
    const enumerateDevices = vi
      .fn()
      .mockResolvedValueOnce([front, front])
      .mockResolvedValueOnce([rear]);
    vi.stubGlobal("navigator", {
      mediaDevices: Object.assign(devices, { getUserMedia, enumerateDevices }),
    });
    renderWorkspace(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    expect(screen.getAllByRole("option", { name: "Front Ultra Wide Camera" })).toHaveLength(1);
    act(() => {
      devices.dispatchEvent(new Event("devicechange"));
    });
    await screen.findByRole("option", { name: "Rear Camera" });
    expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("rear");
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it.each(["while streaming", "while hidden"])(
    "requires a fresh Start when the camera is removed %s",
    async (when) => {
      const active = createTrack("front", 1080, 1920);
      const replacement = createTrack("back", 1920, 1080);
      const getUserMedia = vi
        .fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>()
        .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
        .mockResolvedValueOnce(createStream(active))
        .mockResolvedValueOnce(createStream(replacement));
      const { send } = await establishStreamingSession(getUserMedia, new FakeSender());
      const mediaDevices = navigator.mediaDevices;
      const current = await mediaDevices.enumerateDevices();
      vi.mocked(mediaDevices.enumerateDevices).mockResolvedValue(
        current.filter(({ deviceId }) => deviceId !== "front"),
      );
      vi.useFakeTimers();
      await act(() => {
        if (when === "while hidden") {
          fireEvent(window, new Event("pagehide"));
          fireEvent(window, new Event("pageshow"));
        } else {
          mediaDevices.dispatchEvent(new Event("devicechange"));
          active.end();
        }
        return Promise.resolve();
      });
      expect(screen.queryByRole("option", { name: "Front Camera" })).toBeNull();

      await act(() => vi.advanceTimersByTimeAsync(250));

      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("status").textContent).toContain(
        "The selected camera is unavailable.",
      );
      expect(screen.getByLabelText<HTMLSelectElement>("Camera").value).toBe("back");
      await act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Start" }));
        return Promise.resolve();
      });
      expect(getUserMedia.mock.lastCall?.[0]?.video).toMatchObject({ deviceId: { exact: "back" } });
      expect(
        send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
      ).toHaveLength(2);
    },
  );

  it("keeps microphone mute available if device discovery temporarily loses the camera list", async () => {
    const microphone = createAudioTrack();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockResolvedValueOnce(createAvStream(createTrack("front", 1080, 1920), microphone));
    await establishStreamingSession(getUserMedia, new FakeSender(), undefined, true);
    const mediaDevices = navigator.mediaDevices;
    vi.mocked(mediaDevices.enumerateDevices).mockResolvedValue([]);
    await act(() => {
      mediaDevices.dispatchEvent(new Event("devicechange"));
      return Promise.resolve();
    });

    expect(screen.queryByLabelText("Camera")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(microphone.enabled).toBe(false);
    expect(screen.getByRole("button", { name: "Unmute" })).toBeDefined();
  });

  it("keeps the active camera identifiable while it is absent from the discovered list", async () => {
    const active = createTrack("front", 1080, 1920);
    const back = createTrack("back", 1920, 1080);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active))
      .mockResolvedValueOnce(createStream(back));
    const sender = new FakeSender();
    await establishStreamingSession(capture, sender);
    const devices = navigator.mediaDevices;
    vi.mocked(devices.enumerateDevices).mockResolvedValue(
      (await devices.enumerateDevices()).filter(({ deviceId }) => deviceId !== "front"),
    );
    act(() => {
      devices.dispatchEvent(new Event("devicechange"));
    });

    expect(await screen.findByRole("option", { name: "Selected camera unavailable" })).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>("Camera").value).toBe("front");
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(back));
    expect(active.stop).toHaveBeenCalledOnce();
  });

  it("signs valid capture settings when the browser omits usable dimensions", async () => {
    const active = createTrack("front", Number.NaN, 0);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
        .mockResolvedValueOnce(createStream(active)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await findStart(send, 1)).toMatchObject({
      captureWidth: 1920,
      captureHeight: 1080,
      captureFps: 30,
    });
    expect(screen.getByRole("status").textContent).not.toContain("1920×1080");
  });

  it("keeps microphone off by default and exposes Mute only after permission and capture", async () => {
    const cameraProbe = createTrack("permission", 640, 480);
    const microphoneProbe = createAudioTrack();
    const camera = createTrack("front", 1920, 1080);
    const microphone = createAudioTrack();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(cameraProbe))
      .mockResolvedValueOnce(createAudioStream(microphoneProbe))
      .mockResolvedValueOnce(createAvStream(camera, microphone));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const rendered = renderWorkspace(send, undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();

    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );
    expect(microphoneProbe.stop).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      type: "phone.webcam.start",
      useMicrophone: true,
    });
    rendered.rerender(
      workspace(send, undefined, "secure-direct", "paired", 1, {
        ...capability,
        microphoneAvailable: false,
      }),
    );
    expect(screen.getByRole("button", { name: "Mute" })).toBeTruthy();
    expect(screen.queryByLabelText("Use microphone")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(microphone.enabled).toBe(false);
    expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();

    const registration = microphone.addEventListener.mock.calls.find(
      ([event]) => event === "ended",
    );
    const options = registration?.[2] as AddEventListenerOptions;
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.signal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(options.signal?.aborted).toBe(true);
  });

  it("resets microphone off after permission denial", async () => {
    const cameraProbe = createTrack("permission", 640, 480);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(cameraProbe))
      .mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    stubMediaDevices(getUserMedia);
    renderWorkspace(vi.fn(), undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));

    await screen.findByText("Microphone access was not allowed or no microphone is available.");
    expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
  });

  it("reports microphone capture fallback while starting video only", async () => {
    const cameraProbe = createTrack("permission", 640, 480);
    const microphoneProbe = createAudioTrack();
    const camera = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(cameraProbe))
      .mockResolvedValueOnce(createAudioStream(microphoneProbe))
      .mockRejectedValueOnce(new DOMException("busy", "NotReadableError"))
      .mockResolvedValueOnce(createStream(camera));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send, undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    expect(
      await screen.findByText("The microphone could not be opened. Starting encrypted video only…"),
    ).toBeTruthy();
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      type: "phone.webcam.start",
      useMicrophone: false,
    });
  });

  it("clears an idle microphone selection when the host target becomes unavailable", async () => {
    const cameraProbe = createTrack("permission", 640, 480);
    const microphoneProbe = createAudioTrack();
    const camera = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(cameraProbe))
      .mockResolvedValueOnce(createAudioStream(microphoneProbe))
      .mockResolvedValueOnce(createStream(camera));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const rendered = renderWorkspace(send, undefined, "secure-direct", "paired", 1, {
      ...capability,
      microphoneAvailable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );

    rendered.rerender(
      workspace(send, undefined, "secure-direct", "paired", 1, {
        ...capability,
        microphoneAvailable: false,
      }),
    );
    await waitFor(() => expect(screen.queryByLabelText("Use microphone")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(getUserMedia.mock.calls[2]?.[0]).toMatchObject({ audio: false });
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      type: "phone.webcam.start",
      useMicrophone: false,
    });
  });

  it("disables the microphone permission probe when the host blocks Phone Webcam", async () => {
    const getUserMedia = vi.fn().mockResolvedValue(createStream(createTrack("probe", 640, 480)));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    const withMicrophone = { ...capability, microphoneAvailable: true };
    const rendered = renderWorkspace(send, undefined, "secure-direct", "paired", 1, withMicrophone);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");

    rendered.rerender(
      workspace(send, undefined, "secure-direct", "paired", 1, {
        ...withMicrophone,
        permissionGranted: false,
        canUse: false,
      }),
    );

    const microphone = screen.getByRole<HTMLInputElement>("checkbox", { name: "Use microphone" });
    expect(microphone.disabled).toBe(true);
    microphone.click();
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it("stops the camera immediately when Stop is pressed during signaling", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(selectedTrack));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    expect(selectedTrack.stop).toHaveBeenCalledOnce();
    expect(send.mock.calls.some(([message]) => message.type === "phone.webcam.stop")).toBe(true);
    expect(screen.getByText("Ready to start.")).toBeTruthy();
  });

  it("invalidates a pending camera acquisition when the page is hidden", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const pendingTrack = createTrack("front", 1920, 1080);
    const pendingCamera = createDeferred<MediaStream>();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockReturnValueOnce(pendingCamera.promise);
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      pendingCamera.resolve(createStream(pendingTrack));
      await pendingCamera.promise;
    });

    expect(pendingTrack.stop).toHaveBeenCalledOnce();
    expect(send.mock.calls.some(([message]) => message.type === "phone.webcam.start")).toBe(false);
    expect(
      screen.getByText("Camera released while Voltura Air is in the background."),
    ).toBeTruthy();
  });

  it("does not revive signaling when a deferred preview completes after hiding", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    const previewStarted = createDeferred<void>();
    vi.mocked(HTMLMediaElement.prototype.play).mockReturnValueOnce(previewStarted.promise);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(selectedTrack));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    await findStart(send, 1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      previewStarted.resolve();
      await previewStarted.promise;
    });

    expect(selectedTrack.stop).toHaveBeenCalledOnce();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
    ).toHaveLength(1);
    expect(send.mock.calls.some(([message]) => message.type === "phone.webcam.stop")).toBe(true);
    expect(
      screen.getByText("Camera released while Voltura Air is in the background."),
    ).toBeTruthy();
  });

  it("invalidates a pending camera acquisition when the PC connection is lost", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const pendingTrack = createTrack("front", 1920, 1080);
    const pendingCamera = createDeferred<MediaStream>();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockReturnValueOnce(pendingCamera.promise);
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const rendered = renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    rendered.rerender(workspace(send, undefined, "secure-direct", "connecting", 2));
    await act(async () => {
      pendingCamera.resolve(createStream(pendingTrack));
      await pendingCamera.promise;
    });

    expect(pendingTrack.stop).toHaveBeenCalledOnce();
    expect(send.mock.calls.some(([message]) => message.type === "phone.webcam.start")).toBe(false);
    expect(screen.getByText("Waiting for the PC connection…")).toBeTruthy();
  });

  it("waits for current host capability before opening the same camera after reconnect", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = createTrack("front", 1080, 1920);
    const reopened = createTrack("front", 1080, 1920);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(first))
      .mockResolvedValueOnce(createStream(reopened));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const rendered = renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const firstStart = await findStart(send, 1);

    rendered.rerender(
      workspace(send, undefined, "secure-direct", "paired", 2, capability, pcId, false),
    );
    expect(first.stop).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(getUserMedia).toHaveBeenCalledTimes(2);

    rendered.rerender(
      workspace(send, undefined, "secure-direct", "paired", 2, capability, pcId, true),
    );
    await act(() => vi.advanceTimersByTimeAsync(250));
    const secondStart = await findStart(send, 2);
    expect(secondStart.operationId).not.toBe(firstStart.operationId);
    expect(getUserMedia.mock.lastCall?.[0]).toMatchObject({
      video: { deviceId: { exact: "front" } },
    });
  });

  it("releases active capture when the page is hidden", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(selectedTrack));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(selectedTrack.stop).toHaveBeenCalledOnce();
    expect(
      screen.getByText("Camera released while Voltura Air is in the background."),
    ).toBeTruthy();
  });

  it("waits for foreground camera discovery before retrying a capture", async () => {
    const active = createTrack("front", 1920, 1080);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active));
    await establishStreamingSession(capture, new FakeSender());
    const devices = navigator.mediaDevices;
    const remaining = (await devices.enumerateDevices()).filter(
      ({ deviceId }) => deviceId !== "front",
    );
    const refresh = createDeferred<MediaDeviceInfo[]>();
    vi.mocked(devices.enumerateDevices).mockReturnValue(refresh.promise);
    vi.useFakeTimers();
    fireEvent(window, new Event("pagehide"));
    fireEvent(window, new Event("pageshow"));

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(capture).toHaveBeenCalledTimes(2);
    await act(() => {
      refresh.resolve(remaining);
      return refresh.promise;
    });
    await act(() => vi.advanceTimersByTimeAsync(250));

    expect(capture).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status").textContent).toContain("The selected camera is unavailable.");
  });

  it.each(["streaming", "during retry backoff"])(
    "makes only one automatic attempt after returning to the foreground from %s",
    async (stage) => {
      const active = createTrack("front", 1920, 1080);
      const capture = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active))
        .mockRejectedValue(new DOMException("Camera is busy", "NotReadableError"));
      const { setPeerState } = await establishStreamingSession(capture, new FakeSender());
      vi.useFakeTimers();
      if (stage === "during retry backoff") {
        act(() => setPeerState("failed"));
      }
      fireEvent(window, new Event("pagehide"));
      fireEvent(window, new Event("pageshow"));
      await act(() => vi.advanceTimersByTimeAsync(20_000));

      expect(active.stop).toHaveBeenCalledOnce();
      expect(capture).toHaveBeenCalledTimes(3);
      expect(screen.getByRole("status").textContent).toContain("Tap Start to try again.");
    },
  );

  it("releases capture after the same PC changes transport", async () => {
    const active = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active)),
    );
    storeReconnectKey();
    const send = vi.fn<(message: ClientMessage) => void>();
    const view = renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await findStart(send, 1);

    view.rerender(workspace(send, undefined, "relay"));

    expect(active.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toContain("Relay · shared usage limits apply");
  });

  it("stops the owned session when the selected camera track ends", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(selectedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());

    act(() => {
      selectedTrack.end();
    });

    expect(selectedTrack.stop).toHaveBeenCalledOnce();
    expect(screen.getByText("The selected camera stopped.")).toBeTruthy();
    expect(send.mock.calls.some(([message]) => message.type === "phone.webcam.stop")).toBe(true);
  });

  it.each(["visibilitychange", "pageshow", "muted pageshow", "re-hide"])(
    "starts one fresh session only in the foreground after %s",
    async (returnMode) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const permissionTrack = createTrack("permission", 640, 480);
      const firstTrack = createTrack("front", 1920, 1080);
      const resumedTrack = createTrack("front", 1920, 1080);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(firstTrack))
        .mockResolvedValueOnce(createStream(resumedTrack));
      stubMediaDevices(getUserMedia);
      const send = vi.fn<(message: ClientMessage) => void>();
      storeReconnectKey();
      renderWorkspace(send);
      fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
      await screen.findByLabelText("Camera");
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await waitFor(() =>
        expect(
          send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
        ).toHaveLength(1),
      );

      const setVisibility = (value: DocumentVisibilityState) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value });
        fireEvent(document, new Event("visibilitychange"));
      };
      if (returnMode === "pageshow" || returnMode === "muted pageshow") {
        if (returnMode === "muted pageshow") {
          act(() => firstTrack.setMuted(true));
        }
        fireEvent(window, new Event("pagehide"));
        fireEvent(window, new Event("pageshow"));
      } else {
        setVisibility("hidden");
        setVisibility("visible");
        if (returnMode === "re-hide") {
          setVisibility("hidden");
          fireEvent.click(screen.getByRole("button", { name: "Start" }));
          await act(() => vi.advanceTimersByTimeAsync(500));
          expect(getUserMedia).toHaveBeenCalledTimes(2);
          setVisibility("visible");
        }
      }
      await act(() => vi.advanceTimersByTimeAsync(250));

      await waitFor(
        () =>
          expect(
            send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
          ).toHaveLength(2),
        { timeout: 1500 },
      );
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(firstTrack.stop).toHaveBeenCalledOnce();
      vi.useRealTimers();
    },
  );

  it("reports camera permission denial without starting a session", async () => {
    const getUserMedia = vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    stubMediaDevices(getUserMedia);
    const send = vi.fn<(message: ClientMessage) => void>();
    renderWorkspace(send);

    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));

    expect(await screen.findByText("Camera access was not allowed.")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["same PC", "different PC"])(
    "retires capture when reconnecting to a %s",
    async (target) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const permissionTrack = createTrack("permission", 640, 480);
      const firstTrack = createTrack("front", 1920, 1080);
      const resumedTrack = createTrack("front", 1920, 1080);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(firstTrack))
        .mockResolvedValueOnce(createStream(resumedTrack));
      stubMediaDevices(getUserMedia);
      const send = vi.fn<(message: ClientMessage) => void>();
      storeReconnectKey();
      const hostKey = createPairingKeyMaterial()!.reconnectPublicKey;
      const view = renderWorkspace(send, hostKey);
      fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
      await screen.findByLabelText("Camera");
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      const first = await findStart(send, 1);

      const nextId = target === "same PC" ? pcId : "http://192.0.2.10:51396";
      view.rerender(workspace(send, hostKey, "secure-direct", "paired", 2, capability, nextId));
      expect(firstTrack.stop).toHaveBeenCalledOnce();
      await act(() => vi.advanceTimersByTimeAsync(500));

      if (target === "same PC") {
        const resumed = await findStart(send, 2);
        expect(resumed.operationId).not.toBe(first.operationId);
        expect(getUserMedia).toHaveBeenCalledTimes(3);
      } else {
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
      }
      vi.useRealTimers();
    },
  );

  it("stops capture when the host offers unexpected media", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(selectedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const start = await waitFor(() => {
      const message = send.mock.calls
        .map(([entry]) => entry)
        .find((entry) => entry.type === "phone.webcam.start");
      if (message?.type !== "phone.webcam.start") {
        throw new Error("Start was not sent.");
      }
      return message;
    });

    act(() => {
      publishPhoneWebcamResult({
        type: "phone.webcam.start.result",
        operationId: start.operationId,
        succeeded: true,
        code: "accepted",
        message: "ready",
        offerSdp:
          "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:102 H264/90000\r\na=recvonly\r\n",
        hostSignature: "unused",
      });
    });

    expect(await screen.findByText("The PC offered unexpected Phone webcam media.")).toBeTruthy();
    expect(selectedTrack.stop).toHaveBeenCalledOnce();
  });

  it.each([
    "v=0\r\nm=video 0 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=recvonly\r\n",
    "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=inactive\r\n",
    "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=recvonly\r\na=inactive\r\n",
    "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=recvonly\r\na=sendonly\r\n",
  ])("rejects a host offer that does not send the requested video", async (offerSdp) => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(selectedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const start = await findStart(send, 1);

    act(() => {
      publishPhoneWebcamResult({
        type: "phone.webcam.start.result",
        operationId: start.operationId,
        succeeded: true,
        code: "accepted",
        message: "ready",
        offerSdp,
        hostSignature: "unused",
      });
    });

    expect(await screen.findByText("The PC offered unexpected Phone webcam media.")).toBeTruthy();
    expect(selectedTrack.stop).toHaveBeenCalledOnce();
  });

  it.each([
    {
      label: "Enhanced Direct",
      transportMode: "secure-direct" as const,
      policy: "all" as RTCIceTransportPolicy,
      candidate: "host",
      maximumBitrate: 12_000_000,
    },
    {
      label: "Relay",
      transportMode: "relay" as const,
      policy: "relay" as RTCIceTransportPolicy,
      candidate: "relay",
      maximumBitrate: 2_000_000,
    },
  ])(
    "negotiates $label H.264 after Safari publishes its sender encoding and replaces the camera on the same peer",
    async ({ label, transportMode, policy, candidate, maximumBitrate }) => {
      let senderEncodingAvailable = false;
      const sender = new FakeSender(() => (senderEncodingAvailable ? 1 : 0));
      class FakePeerConnection {
        static instance: FakePeerConnection | null = null;
        static configuration: RTCConfiguration | undefined;
        readonly iceGatheringState: RTCIceGatheringState =
          transportMode === "relay" ? "gathering" : "complete";
        readonly listeners = new Map<string, (() => void)[]>();
        connectionState: RTCPeerConnectionState = "new";
        localDescription: RTCSessionDescriptionInit | null = null;
        remoteDescription: RTCSessionDescriptionInit | null = null;
        constructor(configuration?: RTCConfiguration) {
          FakePeerConnection.instance = this;
          FakePeerConnection.configuration = configuration;
        }
        addEventListener(type: string, listener: () => void) {
          this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
        }
        removeEventListener(type: string, listener: () => void) {
          this.listeners.set(
            type,
            (this.listeners.get(type) ?? []).filter((item) => item !== listener),
          );
        }
        setRemoteDescription(description: RTCSessionDescriptionInit) {
          this.remoteDescription = description;
          return Promise.resolve();
        }
        getTransceivers() {
          return [{ receiver: { track: { kind: "video" } }, sender, direction: "recvonly" }];
        }
        createAnswer() {
          return Promise.resolve({
            type: "answer" as RTCSdpType,
            sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=sendonly\r\n",
          });
        }
        setLocalDescription(description: RTCSessionDescriptionInit) {
          this.localDescription = description;
          senderEncodingAvailable = true;
          if (transportMode !== "relay") {
            this.addCandidate();
          }
          return Promise.resolve();
        }
        addCandidate() {
          if (!this.localDescription) {
            throw new Error("Missing local answer.");
          }
          this.localDescription.sdp += `a=candidate:1 1 udp 1 192.0.2.20 5000 typ ${candidate}\r\n`;
          for (const listener of this.listeners.get("icecandidate") ?? []) {
            listener();
          }
        }
        getStats() {
          return Promise.resolve(new Map());
        }
        close() {
          this.connectionState = "closed";
        }
        connect() {
          this.connectionState = "connected";
          for (const listener of this.listeners.get("connectionstatechange") ?? []) {
            listener();
          }
        }
      }
      vi.stubGlobal("RTCPeerConnection", FakePeerConnection as unknown as typeof RTCPeerConnection);
      const permissionTrack = createTrack("permission", 640, 480);
      const firstTrack = createTrack("front", 1920, 1080);
      const replacementTrack = createTrack("back", 1920, 1080);
      stubMediaDevices(
        vi
          .fn()
          .mockResolvedValueOnce(createStream(permissionTrack))
          .mockResolvedValueOnce(createStream(firstTrack))
          .mockResolvedValueOnce(createStream(replacementTrack)),
      );
      const send = vi.fn<(message: ClientMessage) => void>();
      const clientKey = storeReconnectKey();
      const hostKey = createPairingKeyMaterial();
      if (!hostKey) {
        throw new Error("Host test key is unavailable.");
      }
      renderWorkspace(send, hostKey.reconnectPublicKey, transportMode);
      fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
      await screen.findByLabelText("Camera");
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      const start = await waitFor(() => {
        const message = send.mock.calls
          .map(([entry]) => entry)
          .find((entry) => entry.type === "phone.webcam.start");
        if (message?.type !== "phone.webcam.start") {
          throw new Error("Start was not sent.");
        }
        return message;
      });
      const offerSdp =
        "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\n" +
        `a=fmtp:102 profile-level-id=42e028;packetization-mode=1;level-asymmetry-allowed=1;x-google-start-bitrate=${Math.floor(maximumBitrate / 3000)}\r\na=recvonly\r\n`;
      const offerHash = hashSessionDescription(offerSdp);
      const transcript = `VolturaAir phone-webcam:offer:v2:client-test:${start.operationId}:${offerHash}`;
      const hostSignature = signPrivateKeyPayload(
        hostKey.privateKey,
        new TextEncoder().encode(transcript),
      );
      act(() => {
        publishPhoneWebcamResult({
          type: "phone.webcam.start.result",
          operationId: start.operationId,
          succeeded: true,
          code: "accepted",
          message: "ready",
          offerSdp,
          hostSignature,
          ...(transportMode === "relay"
            ? {
                iceServers: [
                  {
                    urls: ["turns:turn.example.test:5349?transport=tcp"],
                    username: "user",
                    credential: "secret",
                  },
                ],
              }
            : {}),
          maximumBitrate,
        });
      });

      if (transportMode === "relay") {
        await waitFor(() =>
          expect(FakePeerConnection.instance?.listeners.get("icecandidate")).toHaveLength(1),
        );
        expect(send.mock.calls.some(([entry]) => entry.type === "phone.webcam.answer")).toBe(false);
        act(() => FakePeerConnection.instance?.addCandidate());
      }
      await waitFor(() =>
        expect(send.mock.calls.some(([entry]) => entry.type === "phone.webcam.answer")).toBe(true),
      );
      expect(clientKey.privateKey).toBeTruthy();
      expect(FakePeerConnection.configuration?.iceTransportPolicy).toBe(policy);
      expect(sender.replaceTrack).toHaveBeenCalledWith(firstTrack);
      expect(sender.setParameters).toHaveBeenCalledWith(
        expect.objectContaining({
          degradationPreference: "maintain-resolution",
          encodings: [expect.objectContaining({ maxBitrate: maximumBitrate, maxFramerate: 30 })],
        }),
      );
      act(() => {
        FakePeerConnection.instance?.connect();
      });
      expect(await screen.findByText(`Streaming through ${label}`)).toBeTruthy();

      fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
      await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(replacementTrack));
      expect(send.mock.calls.filter(([entry]) => entry.type === "phone.webcam.start")).toHaveLength(
        1,
      );
      expect(firstTrack.stop).toHaveBeenCalledOnce();
    },
  );

  it("does not let a stale offer failure stop a replacement session", async () => {
    const firstNegotiation = createDeferred<void>();
    const peers: { close: ReturnType<typeof vi.fn> }[] = [];
    class DeferredPeerConnection {
      readonly iceGatheringState: RTCIceGatheringState = "complete";
      readonly sender = new FakeSender();
      readonly close = vi.fn();
      localDescription: RTCSessionDescriptionInit | null = null;
      constructor() {
        peers.push(this);
      }
      addEventListener() {
        return;
      }
      setRemoteDescription() {
        return peers.length === 1 ? firstNegotiation.promise : Promise.resolve();
      }
      getTransceivers() {
        return [
          { receiver: { track: { kind: "video" } }, sender: this.sender, direction: "recvonly" },
        ];
      }
      createAnswer() {
        return Promise.resolve({
          type: "answer" as RTCSdpType,
          sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=sendonly\r\na=candidate:1 1 udp 1 192.0.2.20 5000 typ host\r\n",
        });
      }
      setLocalDescription(description: RTCSessionDescriptionInit) {
        this.localDescription = description;
        return Promise.resolve();
      }
      getStats() {
        return Promise.resolve(new Map());
      }
    }
    vi.stubGlobal(
      "RTCPeerConnection",
      DeferredPeerConnection as unknown as typeof RTCPeerConnection,
    );
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const replacementTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(firstTrack))
        .mockResolvedValueOnce(createStream(replacementTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const hostKey = createPairingKeyMaterial();
    if (!hostKey) {
      throw new Error("Host test key is unavailable.");
    }
    renderWorkspace(send, hostKey.reconnectPublicKey);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const firstStart = await findStart(send, 1);
    publishSignedOffer(firstStart.operationId, hostKey.privateKey);
    await waitFor(() => expect(peers).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const secondStart = await findStart(send, 2);
    publishSignedOffer(secondStart.operationId, hostKey.privateKey);
    await waitFor(() =>
      expect(
        send.mock.calls.filter(([message]) => message.type === "phone.webcam.answer"),
      ).toHaveLength(1),
    );

    await act(async () => {
      firstNegotiation.reject(new Error("Old negotiation failed."));
      await Promise.resolve();
    });

    expect(replacementTrack.stop).not.toHaveBeenCalled();
    expect(peers[1]?.close).not.toHaveBeenCalled();
  });

  it.each([
    { relayQuality: undefined, reportedMaximum: null, expectedMaximum: 8_000_000 },
    { relayQuality: "Standard", reportedMaximum: 12_000_000, expectedMaximum: 4_000_000 },
    { relayQuality: "DataSaver", reportedMaximum: 8_000_000, expectedMaximum: 2_000_000 },
  ] as const)(
    "keeps an incomplete or excessive Relay offer within its bitrate ceiling",
    async ({ relayQuality, reportedMaximum, expectedMaximum }) => {
      const sender = new FakeSender();
      const capture = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080)));
      await establishStreamingSession(capture, sender, undefined, false, "relay", {
        ...(relayQuality === undefined ? {} : { relayQuality }),
        maximumBitrate: reportedMaximum,
      });
      expect(sender.setParameters).toHaveBeenCalledWith(
        expect.objectContaining({
          encodings: [expect.objectContaining({ maxBitrate: expectedMaximum })],
        }),
      );
    },
  );

  it("keeps Relay limits when an encoder rejects the optional resolution preference", async () => {
    const sender = new FakeSender();
    sender.setParameters.mockRejectedValueOnce(
      new DOMException("Unsupported preference", "NotSupportedError"),
    );
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080)));
    await establishStreamingSession(capture, sender, undefined, false, "relay", {
      relayQuality: "DataSaver",
      maximumBitrate: 1_500_000,
    });
    expect(sender.getParameters).toHaveBeenCalledTimes(2);
    expect(sender.setParameters).toHaveBeenCalledTimes(2);
    expect(sender.setParameters.mock.calls[0]?.[0].degradationPreference).toBe(
      "maintain-resolution",
    );
    expect(sender.setParameters.mock.calls[1]?.[0].degradationPreference).toBeUndefined();
    expect(sender.setParameters.mock.calls[1]?.[0].encodings[0]).toMatchObject({
      maxBitrate: 1_500_000,
      maxFramerate: 30,
    });
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it.each(["device", "720", "4K"])(
    "rejects a browser that ignores the selected %s limit on Start",
    async (failure) => {
      const active =
        failure === "device"
          ? createTrack("back", 1080, 1920)
          : failure === "720"
            ? createTrack("front", 1080, 1920)
            : createTrack("front", 3840, 2160);
      stubMediaDevices(
        vi
          .fn()
          .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
          .mockResolvedValueOnce(createStream(active)),
      );
      const send = vi.fn();
      storeReconnectKey();
      renderWorkspace(send);
      fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
      await screen.findByLabelText("Camera");
      if (failure === "720") {
        fireEvent.change(screen.getByLabelText("Quality"), { target: { value: "720" } });
      }
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await waitFor(() => expect(active.stop).toHaveBeenCalledOnce());
      expect(send).not.toHaveBeenCalled();
      expect(screen.getByText("The selected camera could not be started.")).toBeTruthy();
    },
  );

  it("does not publish an advancing camera with the wrong identity", async () => {
    const active = createTrack("front", 1920, 1080);
    const wrong = createTrack("front", 1280, 720);
    const sender = new FakeSender();
    await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
        .mockResolvedValueOnce(createStream(active))
        .mockResolvedValueOnce(createStream(wrong)),
      sender,
    );
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(wrong.stop).toHaveBeenCalledOnce());
    expect(sender.replaceTrack).toHaveBeenCalledOnce();
    expect(active.stop).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLSelectElement>("Camera").value).toBe("front");
  });

  it.each(["timeout", "newer", "revoked", "hidden", "stop"])(
    "keeps a frozen staged camera off the sender when interrupted by %s",
    async (cause) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const active = createTrack("front", 1920, 1080);
      const staged = createTrack("back", 1280, 720);
      const latest = createTrack("front", 1280, 720);
      const sender = new FakeSender();
      const permission = Object.assign(new EventTarget(), { state: "granted" });
      const capture = vi
        .fn()
        .mockImplementationOnce(() => {
          Object.assign(navigator, { permissions: { query: () => Promise.resolve(permission) } });
          return Promise.resolve(createStream(createTrack("probe", 640, 480)));
        })
        .mockResolvedValueOnce(createStream(active))
        .mockResolvedValueOnce(createStream(staged))
        .mockResolvedValueOnce(createStream(latest));
      const { send } = await establishStreamingSession(capture, sender);
      const play = vi.mocked(HTMLMediaElement.prototype.play);
      play.mockResolvedValueOnce(undefined);
      fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
      await waitFor(() => expect(play).toHaveBeenCalledTimes(2));
      const probe = play.mock.contexts[1] as unknown as HTMLVideoElement;
      expect(probe.muted && probe.playsInline).toBe(true);
      expect(sender.replaceTrack).toHaveBeenCalledOnce();
      expect(active.stop).not.toHaveBeenCalled();
      if (cause === "timeout") {
        await act(() => vi.advanceTimersByTimeAsync(10_100));
        expect(active.stop).not.toHaveBeenCalled();
        expect(screen.getByLabelText<HTMLSelectElement>("Camera").value).toBe("front");
      } else if (cause === "newer") {
        fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });
        await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(latest));
      } else if (cause === "revoked") {
        permission.state = "denied";
        act(() => {
          permission.dispatchEvent(new Event("change"));
        });
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
      } else if (cause === "hidden") {
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      }
      await waitFor(() => expect(staged.stop).toHaveBeenCalledOnce());
      expect(probe.srcObject).toBeNull();
      expect(sender.replaceTrack).not.toHaveBeenCalledWith(staged);
      if (cause !== "timeout") {
        expect(active.stop).toHaveBeenCalledOnce();
      }
    },
  );

  it("stops a pending replacement camera immediately when the page is hidden", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const replacementTrack = createTrack("back", 1920, 1080);
    const replacementApplied = createDeferred<void>();
    const sender = new FakeSender();
    sender.replaceTrack
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(replacementApplied.promise);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockResolvedValueOnce(createStream(replacementTrack));
    await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(replacementTrack));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(replacementTrack.stop).toHaveBeenCalledOnce();
    await act(async () => {
      replacementApplied.resolve();
      await replacementApplied.promise;
    });
    expect(replacementTrack.stop).toHaveBeenCalledOnce();
  });

  it("keeps the existing peer when iOS ends the old track while opening a replacement camera", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const replacementTrack = createTrack("back", 1920, 1080);
    const replacementCamera = createDeferred<MediaStream>();
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockReturnValueOnce(replacementCamera.promise);
    const { send } = await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    act(() => {
      firstTrack.end();
    });

    expect(screen.queryByText("The selected camera stopped.")).toBeNull();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(0);
    await act(async () => {
      replacementCamera.resolve(createStream(replacementTrack));
      await replacementCamera.promise;
    });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(replacementTrack));
    expect(screen.getByText("Streaming through Enhanced Direct")).toBeTruthy();
  });

  it("retries the requested iOS camera on the existing peer after the handoff temporarily fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const replacementTrack = createTrack("back", 1920, 1080);
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockRejectedValueOnce(new DOMException("Camera busy", "NotReadableError"))
      .mockResolvedValueOnce(createStream(replacementTrack));
    const { send } = await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    act(() => {
      firstTrack.end();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(replacementTrack));
    expect(sender.replaceTrack).toHaveBeenCalledWith(null);
    expect(firstTrack.stop).toHaveBeenCalledOnce();
    expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("back");
    expect(screen.getByText("Streaming through Enhanced Direct")).toBeTruthy();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
    ).toHaveLength(1);
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(0);
    vi.useRealTimers();
  });

  it("ends microphone capture when an exclusive camera handoff cannot recover", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const microphoneProbe = createAudioTrack();
    const firstTrack = createTrack("front", 1920, 1080);
    const microphone = createAudioTrack();
    const replacementAudio = createAudioTrack();
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createAudioStream(microphoneProbe))
      .mockResolvedValueOnce(createAvStream(firstTrack, microphone))
      .mockRejectedValueOnce(new DOMException("Camera busy", "NotReadableError"))
      .mockResolvedValueOnce(createAudioStream(replacementAudio));
    const { send } = await establishStreamingSession(getUserMedia, sender, undefined, true);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    await waitFor(() =>
      expect(screen.getByText("The active camera stopped while switching cameras.")).toBeTruthy(),
    );
    expect(microphone.stop).toHaveBeenCalledOnce();
    expect(replacementAudio.stop).toHaveBeenCalledOnce();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(1);
    vi.useRealTimers();
  });

  it("does not reopen a replacement camera after Stop during the iOS retry delay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockRejectedValueOnce(new DOMException("Camera busy", "NotReadableError"));
    await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Ready to start.")).toBeTruthy();
    vi.useRealTimers();
  });

  it("stops a dead active camera when a newer concurrent replacement fails", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const staleTrack = createTrack("back", 1920, 1080);
    const staleCamera = createDeferred<MediaStream>();
    const newestCamera = createDeferred<MediaStream>();
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockReturnValueOnce(staleCamera.promise)
      .mockReturnValueOnce(newestCamera.promise);
    const { send } = await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    act(() => {
      firstTrack.end();
    });
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });
    await act(async () => {
      newestCamera.reject(new DOMException("Unavailable", "OverconstrainedError"));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByText("The active camera stopped while switching cameras.")).toBeTruthy(),
    );
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(1);
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    await act(async () => {
      staleCamera.resolve(createStream(staleTrack));
      await staleCamera.promise;
    });
    expect(staleTrack.stop).toHaveBeenCalledOnce();
  });

  it("keeps the newest camera when concurrent replacements complete in reverse order", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const olderTrack = createTrack("back", 1920, 1080);
    const newerTrack = createTrack("front", 1920, 1080);
    const olderCamera = createDeferred<MediaStream>();
    const newerCamera = createDeferred<MediaStream>();
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockReturnValueOnce(olderCamera.promise)
      .mockReturnValueOnce(newerCamera.promise);
    await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });
    await act(async () => {
      newerCamera.resolve(createStream(newerTrack));
      await newerCamera.promise;
    });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(newerTrack));
    await act(async () => {
      olderCamera.resolve(createStream(olderTrack));
      await olderCamera.promise;
    });

    expect(olderTrack.stop).toHaveBeenCalledOnce();
    expect(newerTrack.stop).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "restores the committed sender before the newest switch settles (new camera opens: %s)",
    async (opensNewest) => {
      const first = createTrack("front", 1920, 1080);
      const superseded = createTrack("back", 1920, 1080);
      const newest = createTrack("front", 1920, 1080);
      const attaching = createDeferred<void>();
      const restoring = createDeferred<void>();
      const sender = new FakeSender();
      sender.replaceTrack
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(attaching.promise)
        .mockReturnValueOnce(restoring.promise);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(superseded));
      if (opensNewest) {
        getUserMedia.mockResolvedValueOnce(createStream(newest));
      } else {
        getUserMedia.mockRejectedValueOnce(new DOMException("Camera denied", "NotAllowedError"));
      }
      const { send } = await establishStreamingSession(getUserMedia, sender);
      fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
      await waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(superseded));
      await act(() => {
        fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });
        return Promise.resolve();
      });
      expect(sender.replaceTrack).toHaveBeenCalledTimes(2);
      expect(superseded.stop).not.toHaveBeenCalled();
      await act(() => {
        attaching.resolve();
        return attaching.promise;
      });
      await waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(first));
      expect(sender.replaceTrack).toHaveBeenCalledTimes(3);
      await act(() => {
        restoring.resolve();
        return restoring.promise;
      });
      await waitFor(() => expect(superseded.stop).toHaveBeenCalledOnce());
      if (opensNewest) {
        await waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(newest));
        expect(first.stop).toHaveBeenCalledOnce();
      } else {
        expect(sender.replaceTrack).toHaveBeenCalledTimes(3);
        expect(first.stop).not.toHaveBeenCalled();
      }
      expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    },
  );

  it("ends microphone capture if a newer camera request fails after exclusive detach begins", async () => {
    const mic = createAudioTrack();
    const active = createTrack("front", 1920, 1080);
    const detach = createDeferred<void>();
    const sender = new FakeSender();
    sender.replaceTrack.mockResolvedValueOnce(undefined).mockReturnValueOnce(detach.promise);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockResolvedValueOnce(createAvStream(active, mic))
      .mockRejectedValueOnce(new DOMException("Camera busy", "NotReadableError"))
      .mockRejectedValueOnce(new DOMException("Camera denied", "NotAllowedError"));
    const { send } = await establishStreamingSession(getUserMedia, sender, undefined, true);
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(null));
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });
    await screen.findByText(
      "The selected camera could not be opened after releasing the previous camera.",
    );
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(active.stop).toHaveBeenCalledOnce();
    await act(() => {
      detach.resolve();
      return detach.promise;
    });
    expect(getUserMedia).toHaveBeenCalledTimes(5);
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(1);
  });

  it("lets a newer switch finish when a previously replaced camera ends", async () => {
    const first = createTrack("front", 1920, 1080);
    const second = createTrack("back", 1920, 1080);
    const third = createTrack("front", 1920, 1080);
    const opening = createDeferred<MediaStream>();
    const sender = new FakeSender();
    const { send } = await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(second))
        .mockReturnValueOnce(opening.promise),
      sender,
    );
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(first.stop).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });
    act(() => {
      second.end();
    });
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    await act(() => {
      opening.resolve(createStream(third));
      return opening.promise;
    });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(third));
    await screen.findByText("Streaming through Enhanced Direct");
    expect(third.stop).not.toHaveBeenCalled();
  });

  it("does not display the previous camera's quality for a new camera without settings", async () => {
    const first = createTrack("front", 1920, 1080);
    const next = createTrack("back", 1280, 720);
    Object.defineProperty(next, "getSettings", { value: () => ({ deviceId: "back" }) });
    await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(next)),
      new FakeSender(),
    );
    expect(screen.getByRole("status").textContent).toContain("1920×1080");
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(first.stop).toHaveBeenCalledOnce());
    expect(screen.getByRole("status").textContent).not.toContain("1920×1080");
  });

  it("keeps the active camera selected when its replacement is rejected", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockRejectedValueOnce(new DOMException("Unavailable", "OverconstrainedError"));
    await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });

    expect(
      await screen.findByText("The selected camera could not replace the active camera."),
    ).toBeTruthy();
    expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("front");
    expect(firstTrack.stop).not.toHaveBeenCalled();
  });

  it("keeps the original stream when opening a replacement stalls and stops the late camera", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1920, 1080);
    const lateTrack = createTrack("back", 1920, 1080);
    const opening = createDeferred<MediaStream>();
    const sender = new FakeSender();
    const { send } = await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active))
        .mockReturnValueOnce(opening.promise),
      sender,
    );
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole("status").textContent).toContain(
      "The selected camera did not open in time.",
    );
    expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("front");
    await act(() => {
      opening.resolve(createStream(lateTrack));
      return opening.promise;
    });
    expect(lateTrack.stop).toHaveBeenCalledOnce();
    expect(active.stop).not.toHaveBeenCalled();
    expect(sender.replaceTrack).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    vi.useRealTimers();
  });

  it.each(["attach", "detach", "rollback"] as const)(
    "closes the current peer and releases the camera when a sender %s stalls",
    async (step) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const active = createTrack("front", 1920, 1080);
      const next = createTrack("back", 1920, 1080);
      const update = createDeferred<void>();
      const sender = new FakeSender();
      sender.replaceTrack.mockResolvedValueOnce(undefined);
      if (step === "rollback") {
        sender.replaceTrack.mockImplementationOnce(() => {
          Object.assign(next, { readyState: "ended" });
          return Promise.resolve();
        });
      }
      sender.replaceTrack.mockReturnValueOnce(update.promise);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active));
      if (step === "detach") {
        getUserMedia.mockRejectedValueOnce(new DOMException("Camera busy", "NotReadableError"));
      } else {
        getUserMedia.mockResolvedValueOnce(createStream(next));
      }
      const { send } = await establishStreamingSession(getUserMedia, sender);
      fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
      await waitFor(() =>
        expect(sender.replaceTrack).toHaveBeenCalledTimes(step === "rollback" ? 3 : 2),
      );
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.getByRole("status").textContent).toContain("The camera switch timed out.");
      expect(active.stop).toHaveBeenCalledOnce();
      if (step !== "detach") {
        expect(next.stop).toHaveBeenCalledOnce();
      }
      expect(
        send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
      ).toHaveLength(1);
      await act(() => {
        update.resolve();
        return update.promise;
      });
      expect(screen.getByRole("status").textContent).toContain("The camera switch timed out.");
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      vi.useRealTimers();
    },
  );

  it("keeps the Stop status when a canceled rollback finishes late", async () => {
    const active = createTrack("front", 1920, 1080);
    const next = createTrack("back", 1920, 1080);
    const rollback = createDeferred<void>();
    const sender = new FakeSender();
    sender.replaceTrack
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => {
        Object.assign(next, { readyState: "ended" });
        return Promise.resolve();
      })
      .mockReturnValueOnce(rollback.promise);
    const { send } = await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active))
        .mockResolvedValueOnce(createStream(next)),
      sender,
    );
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    const stoppedStatus = screen.getByRole("status").textContent;
    await act(() => {
      rollback.reject(new Error("Browser completed after Stop"));
      return Promise.resolve();
    });
    expect(stoppedStatus).toContain("Ready to start.");
    expect(screen.getByRole("status").textContent).toBe(stoppedStatus);
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(1);
    expect(active.stop).toHaveBeenCalledOnce();
    expect(next.stop).toHaveBeenCalledOnce();
  });

  it("refreshes the selected camera on the existing peer after orientation changes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1080, 1920);
    const refreshedTrack = createTrack("front", 1920, 1080);
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockResolvedValueOnce(createStream(refreshedTrack));
    const { send } = await establishStreamingSession(getUserMedia, sender);

    act(() => {
      window.dispatchEvent(new Event("orientationchange"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(refreshedTrack));
    expect(firstTrack.stop).toHaveBeenCalledOnce();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
    ).toHaveLength(1);
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(0);
    vi.useRealTimers();
  });

  it("does not let a queued orientation refresh override a newer camera selection", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1080, 1920);
    const replacementTrack = createTrack("back", 1920, 1080);
    const replacementCamera = createDeferred<MediaStream>();
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockReturnValueOnce(replacementCamera.promise);
    await establishStreamingSession(getUserMedia, sender);

    act(() => {
      window.dispatchEvent(new Event("orientationchange"));
    });
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(3);
    await act(async () => {
      replacementCamera.resolve(createStream(replacementTrack));
      await replacementCamera.promise;
    });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(replacementTrack));
    expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("back");
    vi.useRealTimers();
  });

  it("ignores rotation that occurs after a manual camera switch has begun", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const replacement = createDeferred<MediaStream>();
    const next = createTrack("back", 1920, 1080);
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080)))
      .mockReturnValueOnce(replacement.promise);
    await establishStreamingSession(getUserMedia, sender);
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    act(() => {
      window.dispatchEvent(new Event("orientationchange"));
    });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    await act(() => {
      replacement.resolve(createStream(next));
      return replacement.promise;
    });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(next));
    expect((screen.getByLabelText("Camera") as HTMLSelectElement).value).toBe("back");
    vi.useRealTimers();
  });

  it.each(["front", ""])(
    "restores a stalled camera on the existing peer with a reported device ID of %j",
    async (reportedId) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const permissionTrack = createTrack("permission", 640, 480);
      const firstTrack = createTrack(reportedId, 1080, 1920);
      const restoredTrack = createTrack("front", 1080, 1920);
      const sender = new FakeSender();
      const getStats = vi.fn(() =>
        Promise.resolve(
          new Map([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                bytesSent: 10_000,
                framesEncoded: 300,
              },
            ],
          ]),
        ),
      );
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(firstTrack))
        .mockResolvedValueOnce(createStream(restoredTrack));
      const { send } = await establishStreamingSession(getUserMedia, sender, getStats);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });

      await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(restoredTrack));
      expect(firstTrack.stop).toHaveBeenCalledOnce();
      expect(
        send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
      ).toHaveLength(1);
      expect(
        send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
      ).toHaveLength(0);
      vi.useRealTimers();
    },
  );

  it.each(["frozen", "resumed", "slow", "unknown"] as const)(
    "checks for resumed motion after a single keyframe on a %s feed",
    async (feed) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const first = createTrack("front", 1080, 1920);
      const restored = createTrack("front", 1080, 1920);
      const sender = new FakeSender();
      const capture = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(restored));
      let sample = 0;
      const stats = () => {
        sample += 1;
        const frames = (sample >= 4 ? 1 : 0) + (feed === "resumed" ? Math.max(0, sample - 4) : 0);
        return Promise.resolve(
          new Map([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                bytesSent: 10_000 + frames * 1000,
                framesEncoded: 300 + frames,
                keyFramesEncoded:
                  feed === "unknown" ? undefined : feed === "slow" || sample < 4 ? 1 : 2,
              },
            ],
          ]),
        );
      };
      const { send } = await establishStreamingSession(capture, sender, stats);
      await act(() => vi.advanceTimersByTimeAsync(4000));
      expect(capture).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      if (feed === "frozen") {
        expect(sender.replaceTrack).toHaveBeenCalledWith(restored);
        expect(first.stop).toHaveBeenCalledOnce();
      } else {
        expect(capture).toHaveBeenCalledTimes(2);
        expect(first.stop).not.toHaveBeenCalled();
      }
      expect(
        send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
      ).toHaveLength(1);
      vi.useRealTimers();
    },
  );

  it("does not refresh a camera whose encoded frames keep advancing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1080, 1920);
    const sender = new FakeSender();
    let sample = 0;
    const getStats = vi.fn(() => {
      sample += 1;
      return Promise.resolve(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              bytesSent: 10_000 + sample * 1_000,
              framesEncoded: 300 + sample * 30,
            },
          ],
        ]),
      );
    });
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack));
    await establishStreamingSession(getUserMedia, sender, getStats);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(firstTrack.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it.each(["pending", "completed"])(
    "pauses quality polling across a disconnect with a %s sample",
    async (sampleStatus) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const permissionTrack = createTrack("permission", 640, 480);
      const activeTrack = createTrack("front", 1080, 1920);
      const report = new Map<string, unknown>();
      const sample = createDeferred<Map<string, unknown>>();
      const getStats = vi
        .fn<() => Promise<Map<string, unknown>>>()
        .mockReturnValueOnce(sampleStatus === "pending" ? sample.promise : Promise.resolve(report))
        .mockResolvedValue(report);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(activeTrack));
      const { setPeerState } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
        getStats,
      );
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(getStats).toHaveBeenCalledOnce();

      act(() => setPeerState("disconnected"));
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(getStats).toHaveBeenCalledOnce();
      act(() => setPeerState("connected"));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      if (sampleStatus === "pending") {
        expect(getStats).toHaveBeenCalledOnce();
        await act(async () => {
          sample.resolve(report);
          await sample.promise;
        });
        await act(() => vi.advanceTimersByTimeAsync(1_000));
      }
      expect(getStats).toHaveBeenCalledTimes(2);
      expect(activeTrack.stop).not.toHaveBeenCalled();
      vi.useRealTimers();
    },
  );

  it("stops local capture when the webcam media peer cannot recover", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const activeTrack = createTrack("front", 1080, 1920);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(activeTrack));
    const { send, setPeerState } = await establishStreamingSession(getUserMedia, new FakeSender());
    vi.useFakeTimers();
    act(() => setPeerState("disconnected"));
    await act(() => vi.advanceTimersByTimeAsync(7_999));
    expect(activeTrack.stop).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(activeTrack.stop).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    vi.useRealTimers();
  });

  it.each(["secure-direct", "relay"] as const)(
    "resumes an expanded %s camera view after the host ends the current transport",
    async (transportMode) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const first = createTrack("front", 1080, 1920);
      const resumed = createTrack("front", 1080, 1920);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(first))
        .mockResolvedValueOnce(createStream(resumed));
      const { send, hostPrivateKey, setPeerState } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
        undefined,
        false,
        transportMode,
      );
      const initial = await findStart(send, 1);
      fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
      act(() => {
        publishPhoneWebcamResult({
          type: "phone.webcam.ended",
          operationId: initial.operationId,
          reason: "transport-lost",
          message: "Video transport interrupted.",
        });
      });
      expect(screen.getByRole("status").textContent).toContain("Video transport interrupted.");
      expect(first.stop).toHaveBeenCalledOnce();
      await act(() => vi.advanceTimersByTimeAsync(250));
      const restart = await findStart(send, 2);
      expect(restart.operationId).not.toBe(initial.operationId);
      expect(getUserMedia.mock.lastCall?.[0]).toMatchObject({
        audio: false,
        video: { deviceId: { exact: "front" } },
      });
      publishSignedOffer(
        restart.operationId,
        hostPrivateKey,
        false,
        transportMode === "relay" ? relayOffer : {},
      );
      await waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "phone.webcam.answer",
            operationId: restart.operationId,
          }),
        ),
      );
      act(() => setPeerState("connected", 1));
      expect(screen.getByRole("button", { name: "Restore camera view" })).toBeTruthy();
      expect(screen.queryByText("Video transport interrupted.")).toBeNull();
      expect(resumed.stop).not.toHaveBeenCalled();
    },
  );

  it.each(["stop", "permission-revoked", "pagehide", "timeout"] as const)(
    "reuses muted audio and video during a Relay renewal until %s even with phone clock skew",
    async (interruption) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date("2040-01-01T01:00:00Z"));
      const video = createTrack("front", 1080, 1920);
      const audio = createAudioTrack();
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(video, audio));
      const { send, hostPrivateKey, setPeerState } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
        undefined,
        true,
        "relay",
        {
          relayUsageCheckedAt: "2040-01-01T00:00:00Z",
          turnExpiresAt: "2040-01-01T00:01:15Z",
        },
      );
      fireEvent.click(screen.getByRole("button", { name: "Mute" }));
      const initial = await findStart(send, 1);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(send.mock.calls.some(([m]) => m.type === "phone.webcam.stop")).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(video.stop).not.toHaveBeenCalled();
      expect(audio.stop).not.toHaveBeenCalled();
      const renewal = await findStart(send, 2);
      expect(renewal.operationId).not.toBe(initial.operationId);
      expect(renewal.clientSignature).not.toBe(initial.clientSignature);
      expect(renewal.useMicrophone).toBe(true);
      expect(audio.enabled).toBe(false);
      expect(send.mock.calls.slice(-2).map(([m]) => m.type)).toEqual([
        "phone.webcam.stop",
        "phone.webcam.start",
      ]);
      if (interruption === "stop") {
        publishSignedOffer(renewal.operationId, hostPrivateKey, true, relayOffer);
        await waitFor(() =>
          expect(send).toHaveBeenCalledWith(
            expect.objectContaining({
              type: "phone.webcam.answer",
              operationId: renewal.operationId,
            }),
          ),
        );
        act(() => setPeerState("connected", 1));
        expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
        expect(audio.enabled).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      } else if (interruption === "pagehide") {
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      } else if (interruption === "timeout") {
        await act(() => vi.advanceTimersByTimeAsync(35_000));
      } else {
        act(() =>
          publishPhoneWebcamResult({
            type: "phone.webcam.ended",
            operationId: initial.operationId,
            reason: interruption,
            message: "The PC stopped Phone webcam.",
          }),
        );
      }
      expect(audio.stop).toHaveBeenCalledOnce();
      expect(video.stop).toHaveBeenCalledOnce();
      if (interruption !== "timeout") {
        publishSignedOffer(renewal.operationId, hostPrivateKey, true, relayOffer);
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(getUserMedia).toHaveBeenCalledTimes(3);
        expect(send.mock.calls.filter(([m]) => m.type === "phone.webcam.start")).toHaveLength(2);
      }
    },
  );

  it.each([
    { gathering: "gathering", delay: 10_000, message: "The browser timed out finding a route" },
    { gathering: "complete", delay: 0, message: "The browser could not find a Relay route" },
  ] as const)(
    "retries fullscreen Relay recovery when ICE is $gathering without any candidates",
    async ({ gathering, delay, message }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const permission = createTrack("probe", 640, 480);
      const original = createTrack("front", 1080, 1920);
      const interrupted = createTrack("front", 1080, 1920);
      const restored = createTrack("front", 1080, 1920);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(permission))
        .mockResolvedValueOnce(createStream(original))
        .mockResolvedValueOnce(createStream(interrupted))
        .mockResolvedValueOnce(createStream(restored));
      const { send, hostPrivateKey, setPeerState, setNextPeerRoute } =
        await establishStreamingSession(getUserMedia, new FakeSender(), undefined, false, "relay");
      fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
      setNextPeerRoute(gathering, null);
      act(() => setPeerState("failed"));
      await act(() => vi.advanceTimersByTimeAsync(250));
      const failedRestart = await findStart(send, 2);
      publishSignedOffer(failedRestart.operationId, hostPrivateKey, false, relayOffer);
      await act(() => vi.advanceTimersByTimeAsync(delay));
      expect(screen.getByRole("status").textContent).toContain(message);
      expect(interrupted.stop).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalledWith(
        expect.objectContaining({
          type: "phone.webcam.answer",
          operationId: failedRestart.operationId,
        }),
      );

      // The replacement peer already has a Relay route, but gathering stays open.
      setNextPeerRoute("gathering", "relay");
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      const nextRestart = await findStart(send, 3);
      publishSignedOffer(nextRestart.operationId, hostPrivateKey, false, relayOffer);
      await waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "phone.webcam.answer",
            operationId: nextRestart.operationId,
          }),
        ),
      );
      act(() => setPeerState("connected", 2));
      expect(screen.getByRole("button", { name: "Restore camera view" })).toBeTruthy();
      expect(restored.stop).not.toHaveBeenCalled();
    },
  );

  it("respects a browser camera pause and resumes after unmute without reopening capture", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1080, 1920);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active));
    const { send } = await establishStreamingSession(getUserMedia, new FakeSender());
    fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
    act(() => active.setMuted(true));
    await act(() => vi.advanceTimersByTimeAsync(14_000));
    expect(screen.getByRole("status").textContent).toBe("Camera paused by the browser.");
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(active.stop).not.toHaveBeenCalled();
    act(() => active.setMuted(false));
    expect(screen.queryByRole("status")).toBeNull();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
    ).toHaveLength(1);
  });

  it.each(["resume", "stop", "revoke", "audio failure"] as const)(
    "handles %s after the host times out while the browser has paused the camera",
    async (action) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const first = createTrack("front", 1920, 1080);
      const mic = createAudioTrack();
      const next = createTrack("front", 1920, 1080);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(first, mic))
        .mockResolvedValueOnce(
          action === "audio failure"
            ? createStream(next)
            : createAvStream(next, createAudioTrack()),
        );
      const { send } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
        undefined,
        true,
      );
      const initial = await findStart(send, 1);
      act(() => first.setMuted(true));
      await act(() => vi.advanceTimersByTimeAsync(18_000));
      const ended = (reason: "decoder-failed" | "permission-revoked" | "audio-failed") =>
        act(() =>
          publishPhoneWebcamResult({
            type: "phone.webcam.ended",
            operationId: initial.operationId,
            reason,
            message: "Camera interrupted.",
          }),
        );
      ended("decoder-failed");
      expect(mic.stop).toHaveBeenCalledOnce();
      if (action === "audio failure") {
        ended("audio-failed");
      }
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(first.stop).not.toHaveBeenCalled();
      if (action === "stop") {
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      } else if (action === "revoke") {
        ended("permission-revoked");
      }
      act(() => first.setMuted(false));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(first.stop).toHaveBeenCalledOnce();
      if (action === "resume" || action === "audio failure") {
        const restart = await findStart(send, 2);
        expect(restart.operationId).not.toBe(initial.operationId);
        expect(restart.useMicrophone).toBe(action === "resume");
        expect(getUserMedia).toHaveBeenCalledTimes(4);
      } else {
        expect(getUserMedia).toHaveBeenCalledTimes(3);
      }
    },
  );

  it.each([false, true])(
    "caps no-picture recovery even when Windows times out after 18 seconds (microphone %s)",
    async (audio) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const capture = vi.fn().mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)));
      if (audio) {
        capture.mockResolvedValueOnce(createAudioStream(createAudioTrack()));
      }
      capture.mockImplementation(() => {
        const video = createTrack("front", 1920, 1080);
        return Promise.resolve(
          audio ? createAvStream(video, createAudioTrack()) : createStream(video),
        );
      });
      const { send, hostPrivateKey, setPeerState } = await establishStreamingSession(
        capture,
        new FakeSender(),
        undefined,
        audio,
        "secure-direct",
        {},
        true,
      );
      if (audio) {
        fireEvent.click(screen.getByRole("button", { name: "Mute" }));
      }
      const starts = () =>
        send.mock.calls.map(([m]) => m).filter((m) => m.type === "phone.webcam.start");
      for (let index = 0; index <= 4; index++) {
        const current = starts()[index]!;
        expect(current.decodeReceipts).toBe(true);
        expect(current.useMicrophone).toBe(audio);
        if (audio) {
          expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
        }
        await act(() => vi.advanceTimersByTimeAsync(18_000));
        act(() =>
          publishPhoneWebcamResult({
            type: "phone.webcam.ended",
            operationId: current.operationId,
            reason: "decoder-failed",
            message: "No video.",
          }),
        );
        await act(() => vi.advanceTimersByTimeAsync(5_100));
        if (index === 4) {
          break;
        }
        const next = starts()[index + 1]!;
        await act(async () => {
          publishSignedOffer(next.operationId, hostPrivateKey, audio);
          await vi.advanceTimersByTimeAsync(0);
        });
        act(() => setPeerState("connected", index + 1));
      }
      expect(starts()).toHaveLength(5);
      expect(screen.getByRole("status").textContent).toContain("Tap Start");
    },
  );

  it.each(["windows", "legacy", "isolated pictures"] as const)(
    "only restores the first retry delay after sustained delivery (%s)",
    async (source) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const capture = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
        .mockImplementation(() => Promise.resolve(createStream(createTrack("front", 1920, 1080))));
      let sample = 0;
      const stats = () => {
        sample++;
        return Promise.resolve(
          new Map([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                framesEncoded: sample * 30,
                bytesSent: sample * 10_000,
              },
            ],
          ]),
        );
      };
      const { send, setPeerState, hostPrivateKey } = await establishStreamingSession(
        capture,
        new FakeSender(),
        stats,
        false,
        "secure-direct",
        {},
        source !== "legacy",
      );
      const starts = () =>
        send.mock.calls.map(([m]) => m).filter((m) => m.type === "phone.webcam.start");
      act(() => setPeerState("failed", 0));
      await act(() => vi.advanceTimersByTimeAsync(300));
      const operationId = starts()[1]!.operationId;
      await act(async () => {
        publishSignedOffer(operationId, hostPrivateKey);
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => setPeerState("connected", 1));
      for (let i = 0; i < 12; i++) {
        await act(() => vi.advanceTimersByTimeAsync(2000));
        if (source !== "legacy") {
          act(() =>
            publishPhoneWebcamResult({
              type: "phone.webcam.received",
              operationId,
              width: 1920,
              height: 1080,
              stalled: false,
              fps: source === "windows" ? 29.8 : 0.5,
            }),
          );
        }
      }
      act(() => setPeerState("failed", 1));
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(starts()).toHaveLength(source === "isolated pictures" ? 2 : 3);
      await act(() => vi.advanceTimersByTimeAsync(750));
      expect(starts()).toHaveLength(3);
    },
  );

  it("stops retrying after four failed automatic capture attempts", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1080, 1920);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active))
      .mockRejectedValue(new DOMException("Busy camera", "NotReadableError"));
    await establishStreamingSession(getUserMedia, new FakeSender());
    act(() => active.end());
    for (const delay of [250, 1000, 2500, 5000]) {
      await act(() => vi.advanceTimersByTimeAsync(delay));
    }
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(getUserMedia).toHaveBeenCalledTimes(6);
    expect(screen.getByRole("status").textContent).toContain("Tap Start to try again.");
  });

  it("does not overlap automatic capture when the browser camera request times out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1080, 1920);
    const late = createTrack("front", 1080, 1920);
    const nativeCapture = createDeferred<MediaStream>();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active))
      .mockReturnValueOnce(nativeCapture.promise);
    await establishStreamingSession(getUserMedia, new FakeSender());
    act(() => active.end());
    await act(() => vi.advanceTimersByTimeAsync(250));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("status").textContent).toContain("Tap Start to try again.");
    await act(() => {
      nativeCapture.resolve(createStream(late));
      return nativeCapture.promise;
    });
    expect(late.stop).toHaveBeenCalledOnce();
  });

  it.each(["backoff", "replacement", "stable replacement"] as const)(
    "honors a delayed Windows Stop during %s",
    async (stage) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const active = createTrack("front", 1080, 1920);
      const replacement = createTrack("front", 1080, 1920);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active))
        .mockResolvedValueOnce(createStream(replacement));
      const { send, hostPrivateKey, setPeerState } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
      );
      const initial = await findStart(send, 1);
      act(() => setPeerState("failed"));
      act(() =>
        publishPhoneWebcamResult({
          type: "phone.webcam.ended",
          operationId: initial.operationId,
          reason: "stopped",
          message: "Phone webcam stopped.",
        }),
      );
      if (stage !== "backoff") {
        await act(() => vi.advanceTimersByTimeAsync(250));
        const restarted = await findStart(send, 2);
        if (stage === "stable replacement") {
          publishSignedOffer(restarted.operationId, hostPrivateKey);
          await waitFor(() =>
            expect(send).toHaveBeenCalledWith(
              expect.objectContaining({
                type: "phone.webcam.answer",
                operationId: restarted.operationId,
              }),
            ),
          );
          act(() => setPeerState("connected", 1));
          await act(() => vi.advanceTimersByTimeAsync(16_000));
        }
      }
      act(() =>
        publishPhoneWebcamResult({
          type: "phone.webcam.ended",
          operationId: initial.operationId,
          reason: "host-stopped",
          message: "Stopped on the PC.",
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(getUserMedia).toHaveBeenCalledTimes(stage === "backoff" ? 2 : 3);
      expect(replacement.stop).toHaveBeenCalledTimes(stage === "backoff" ? 0 : 1);
      expect(screen.getByRole("status").textContent).toContain("Stopped on the PC.");
    },
  );

  it("cancels queued webcam recovery from the expanded preview", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1920, 1080);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active));
    const { setPeerState } = await establishStreamingSession(getUserMedia, new FakeSender());
    fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
    act(() => setPeerState("failed"));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status").textContent).toBe("Ready to start.");
  });

  it.each(["host-stopped", "permission-revoked", "pairing-revoked"] as const)(
    "does not resume after the host reports %s",
    async (reason) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const active = createTrack("front", 1920, 1080);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active));
      const { send } = await establishStreamingSession(getUserMedia, new FakeSender());
      const initial = await findStart(send, 1);
      act(() => {
        publishPhoneWebcamResult({
          type: "phone.webcam.ended",
          operationId: initial.operationId,
          reason,
          message: "The PC stopped Phone webcam.",
        });
      });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(active.stop).toHaveBeenCalledOnce();
    },
  );

  it("keeps the microphone muted when recovery opens fresh audio", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const originalMic = createAudioTrack();
    const resumedMic = createAudioTrack();
    const { send, hostPrivateKey, setPeerState } = await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(createTrack("front", 1920, 1080), originalMic))
        .mockResolvedValueOnce(createAvStream(createTrack("front", 1920, 1080), resumedMic)),
      new FakeSender(),
      undefined,
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(originalMic.enabled).toBe(false);
    act(() => setPeerState("failed"));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const restart = await findStart(send, 2);
    expect(restart.useMicrophone).toBe(true);
    expect(resumedMic.enabled).toBe(false);
    publishSignedOffer(restart.operationId, hostPrivateKey, true);
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "phone.webcam.answer",
          operationId: restart.operationId,
        }),
      ),
    );
    expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
  });

  it.each(["phone", "PC"] as const)(
    "restores video without reopening the microphone after %s audio loss",
    async (side) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const microphone = createAudioTrack();
      const restored = createTrack("front", 1080, 1920);
      const getUserMedia = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(createTrack("front", 1080, 1920), microphone))
        .mockResolvedValueOnce(createStream(restored));
      const { send } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
        undefined,
        true,
      );
      const initial = await findStart(send, 1);
      act(() => {
        if (side === "phone") {
          microphone.end();
        } else {
          publishPhoneWebcamResult({
            type: "phone.webcam.ended",
            operationId: initial.operationId,
            reason: "audio-failed",
            message: "The PC microphone output stopped.",
          });
        }
      });
      expect(microphone.stop).toHaveBeenCalledOnce();
      await act(() => vi.advanceTimersByTimeAsync(250));
      const restart = await findStart(send, 2);
      expect(restart.useMicrophone).toBe(false);
      expect(getUserMedia.mock.lastCall?.[0]).toMatchObject({ audio: false });
    },
  );

  it.each(["before retry", "during retry", "after reconnect"] as const)(
    "handles a delayed PC microphone failure %s",
    async (stage) => {
      const retryMicrophone = createAudioTrack();
      const getUserMedia = vi
        .fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>()
        .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
        .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
        .mockResolvedValueOnce(createAvStream(createTrack("front", 1080, 1920), createAudioTrack()))
        .mockImplementation(({ audio }) => {
          const camera = createTrack("front", 1080, 1920);
          return Promise.resolve(
            audio ? createAvStream(camera, retryMicrophone) : createStream(camera),
          );
        });
      const { send, hostPrivateKey, setPeerState } = await establishStreamingSession(
        getUserMedia,
        new FakeSender(),
        undefined,
        true,
      );
      const initial = await findStart(send, 1);
      const starts = () =>
        send.mock.calls
          .map(([message]) => message)
          .filter((message) => message.type === "phone.webcam.start");
      vi.useFakeTimers();
      act(() => setPeerState("failed"));

      if (stage !== "before retry") {
        await act(() => vi.advanceTimersByTimeAsync(250));
        const retry = starts()[1];
        if (!retry) {
          throw new Error(
            `Missing initial webcam retry. ${screen.getByRole("status").textContent}`,
          );
        }
        expect(retry.useMicrophone).toBe(true);
        if (stage === "after reconnect") {
          await act(() => {
            publishSignedOffer(retry.operationId, hostPrivateKey, true);
            return Promise.resolve();
          });
          act(() => setPeerState("connected", 1));
        }
      }
      act(() =>
        publishPhoneWebcamResult({
          type: "phone.webcam.ended",
          operationId: initial.operationId,
          reason: "audio-failed",
          message: "The PC microphone output stopped.",
        }),
      );

      if (stage === "after reconnect") {
        await act(() => vi.advanceTimersByTimeAsync(1_000));
        expect(retryMicrophone.stop).not.toHaveBeenCalled();
        expect(getUserMedia).toHaveBeenCalledTimes(4);
        expect(screen.getByText("Streaming through Enhanced Direct")).toBeTruthy();
        return;
      }
      await act(() => vi.advanceTimersByTimeAsync(stage === "before retry" ? 250 : 1_000));
      const restart = starts()[stage === "before retry" ? 1 : 2];
      expect(restart).toMatchObject({ useMicrophone: false });
      expect(getUserMedia.mock.lastCall?.[0]?.audio).toBe(false);
      if (stage === "during retry") {
        expect(retryMicrophone.stop).toHaveBeenCalledOnce();
      }
    },
  );

  it("halves steady encoder polling and restores full checks on a poor delivery report", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const camera = createTrack("front", 1920, 1080);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(camera));
    const stats = vi.fn(() => {
      const timestamp = performance.now();
      return Promise.resolve(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              frameWidth: 1920,
              frameHeight: 1080,
              framesPerSecond: 30,
              framesEncoded: Math.floor(timestamp * 0.03),
              bytesSent: Math.round(timestamp * 1000),
              timestamp,
            },
          ],
        ]),
      );
    });
    const { send } = await establishStreamingSession(
      capture,
      new FakeSender(),
      stats,
      false,
      "secure-direct",
      {},
      true,
    );
    const { operationId } = await findStart(send, 1);
    const report = (fps: number | null) =>
      act(() =>
        publishPhoneWebcamResult({
          type: "phone.webcam.received",
          operationId,
          width: 1920,
          height: 1080,
          ...(fps === null ? { stalled: true } : { fps, stalled: false }),
        }),
      );
    fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
    for (let i = 0; i < 4; i++) {
      await act(() => vi.advanceTimersByTimeAsync(2000));
      report(30);
    }
    stats.mockClear();
    for (let i = 0; i < 30; i++) {
      await act(() => vi.advanceTimersByTimeAsync(2000));
      report(30);
    }
    expect(stats).toHaveBeenCalledTimes(30);
    fireEvent.click(screen.getByRole("button", { name: "Restore camera view" }));
    expect(screen.getByRole("status").textContent).toContain("8.00 Mbps");
    expect(screen.getByRole("status").textContent).toContain("Received 1920×1080 at 30.0 fps");
    fireEvent.click(screen.getByRole("button", { name: "Expand camera view" }));
    report(null);
    expect(screen.getByRole("status").textContent).toContain("Windows video stalled.");
    report(9);
    expect(screen.queryByRole("status")).toBeNull();
    report(10);
    fireEvent.click(screen.getByRole("button", { name: "Restore camera view" }));
    expect(screen.getByRole("status").textContent).toContain("Received 1920×1080 at 10.0 fps");
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(stats).toHaveBeenCalledTimes(33);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(camera.stop).not.toHaveBeenCalled();
  });

  it("fresh Windows pictures override frozen encoder counters only while delivery continues", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = createTrack("front", 1920, 1080);
    const replacement = createTrack("front", 1920, 1080);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(first))
      .mockResolvedValueOnce(createStream(replacement));
    let timestamp = 0;
    const stats = vi.fn(() =>
      Promise.resolve(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              frameWidth: 1920,
              frameHeight: 1080,
              framesEncoded: 30,
              bytesSent: 10_000,
              timestamp: (timestamp += 1000),
            },
          ],
        ]),
      ),
    );
    const sender = new FakeSender();
    const { send } = await establishStreamingSession(
      capture,
      sender,
      stats,
      false,
      "secure-direct",
      {},
      true,
    );
    const { operationId } = await findStart(send, 1);
    const receipt = {
      type: "phone.webcam.received" as const,
      operationId,
      width: 1920,
      height: 1080,
    };
    for (let i = 0; i < 10; i++) {
      await act(() => vi.advanceTimersByTimeAsync(i ? 2000 : 1000));
      act(() =>
        publishPhoneWebcamResult({ ...receipt, stalled: false, ...(i ? { fps: 30 } : {}) }),
      );
    }
    expect(capture).toHaveBeenCalledTimes(2);
    expect(first.stop).not.toHaveBeenCalled();
    act(() => publishPhoneWebcamResult({ ...receipt, stalled: true }));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(sender.replaceTrack).toHaveBeenCalledWith(replacement);
    expect(first.stop).toHaveBeenCalledOnce();
  });

  it("distinguishes browser mic interruption from the user's mute across track events", async () => {
    const audio = createAudioTrack();
    const camera = createTrack("front", 1920, 1080);
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockResolvedValueOnce(createAvStream(camera, audio));
    await establishStreamingSession(capture, new FakeSender(), undefined, true);
    act(() => audio.setMuted(true));
    expect(screen.getByRole("status").textContent).toMatch(/microphone paused/i);
    expect(audio.enabled).toBe(true);
    act(() => audio.setMuted(false));
    expect(screen.getByRole("status").textContent).not.toMatch(/microphone paused/i);
    act(() => audio.setMuted(true));
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    act(() => audio.setMuted(false));
    expect(audio.enabled).toBe(false);
    expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
    expect(camera.stop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    act(() => audio.setMuted(true));
    expect(screen.getByRole("status").textContent).not.toMatch(/microphone paused/i);
  });

  it("starts a new stall-detection interval when the encoder resets its counters", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const activeTrack = createTrack("front", 1080, 1920);
    const sender = new FakeSender();
    const frameCounts = [300, 300, 300, 20, 25];
    const getStats = vi.fn(() => {
      const framesEncoded = frameCounts.shift() ?? 30;
      return Promise.resolve(
        new Map([
          [
            "video",
            { type: "outbound-rtp", kind: "video", bytesSent: framesEncoded * 100, framesEncoded },
          ],
        ]),
      );
    });
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(activeTrack));
    await establishStreamingSession(getUserMedia, sender, getStats);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(activeTrack.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("recovers a frozen track through sender stats when the browser rejects track selection", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = createTrack("front", 1080, 1920);
    const restored = createTrack("front", 1080, 1920);
    const getStats = vi
      .fn()
      .mockResolvedValue(
        new Map([
          ["video", { type: "outbound-rtp", kind: "video", bytesSent: 500, framesEncoded: 30 }],
        ]),
      );
    const sender = Object.assign(new FakeSender(), { getStats });
    const selectTrack = vi
      .fn()
      .mockRejectedValue(new DOMException("Unsupported", "NotSupportedError"));
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(first))
      .mockResolvedValueOnce(createStream(restored));
    const { send } = await establishStreamingSession(capture, sender, selectTrack);

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(selectTrack).toHaveBeenCalledOnce();
    expect(getStats).toHaveBeenCalledTimes(4);
    expect(sender.replaceTrack).toHaveBeenCalledWith(restored);
    expect(first.stop).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    vi.useRealTimers();
  });

  it("returns to the peer after both statistics sources reject without overlapping polls", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const track = createTrack("front", 1080, 1920);
    const getStats = vi.fn().mockRejectedValue(new Error("Sender statistics unavailable"));
    const sender = Object.assign(new FakeSender(), { getStats });
    const selectTrack = vi
      .fn()
      .mockRejectedValueOnce(new Error("Track statistics unavailable"))
      .mockResolvedValue(new Map());
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(track));
    await establishStreamingSession(capture, sender, selectTrack);

    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(selectTrack).toHaveBeenCalledTimes(3);
    expect(getStats).toHaveBeenCalledOnce();
    expect(sender.replaceTrack).toHaveBeenCalledExactlyOnceWith(track);
    expect(track.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("continues quality polling after a synchronous browser statistics failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const activeTrack = createTrack("front", 1080, 1920);
    const getStats = vi
      .fn<() => Promise<Map<string, unknown>>>()
      .mockImplementationOnce(() => {
        throw new Error("Statistics temporarily unavailable");
      })
      .mockResolvedValue(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              bytesSent: 5_000,
              frameWidth: 640,
              frameHeight: 360,
            },
          ],
        ]),
      );
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(activeTrack));
    await establishStreamingSession(getUserMedia, new FakeSender(), getStats);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(getStats).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/640×360/)).toBeTruthy();
    vi.useRealTimers();
  });

  it.each([false, true])(
    "isolates Windows receipts by consent, session and freshness (%s)",
    async (enabled) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { send, setPeerState } = await establishStreamingSession(
        vi
          .fn()
          .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
          .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080))),
        new FakeSender(),
        undefined,
        false,
        "secure-direct",
        {},
        enabled,
      );
      const start = await findStart(send, 1);
      if (enabled) {
        expect(start.decodeReceipts).toBe(true);
      } else {
        expect(start).not.toHaveProperty("decodeReceipts");
      }
      const receipt = {
        type: "phone.webcam.received" as const,
        operationId: start.operationId,
        width: 720,
        height: 1280,
        fps: 8.5,
        stalled: false,
      };
      act(() => publishPhoneWebcamResult({ ...receipt, operationId: "old" }));
      expect(screen.queryByText(/Received 720/)).toBeNull();
      act(() => publishPhoneWebcamResult(receipt));
      if (!enabled) {
        expect(screen.queryByText(/Received 720/)).toBeNull();
        return;
      }
      expect(screen.getByText("Received 720×1280 at 8.5 fps")).toBeTruthy();
      expect(screen.getByText("Capture 1920×1080 at 30.0 fps")).toBeTruthy();
      expect(screen.queryByText(/Encoded/)).toBeNull();
      act(() =>
        publishPhoneWebcamResult({
          type: receipt.type,
          operationId: start.operationId,
          width: 720,
          height: 1280,
          stalled: true,
        }),
      );
      expect(screen.getByText("Windows video stalled.")).toBeTruthy();
      expect(screen.getByText("Last received 720×1280")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(6_100));
      expect(screen.queryByText(/received 720|Windows video stalled/)).toBeNull();
      expect(screen.getByText("Waiting for Windows")).toBeTruthy();
      act(() => publishPhoneWebcamResult(receipt));
      act(() => setPeerState("disconnected"));
      expect(screen.queryByText(/Received 720/)).toBeNull();
      act(() => publishPhoneWebcamResult(receipt));
      expect(screen.queryByText(/Received 720/)).toBeNull();
    },
  );

  it("uses sustained Windows delivery for Auto, carries mute, and cancels a recovery probe on Stop", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const high = createTrack("front", 1920, 1080);
    const low = createTrack("front", 1280, 720);
    const late = createTrack("front", 1920, 1080);
    const audio = createAudioTrack();
    const reduced = createStream(low);
    reduced.addTrack = vi.fn(() => {
      reduced.getAudioTracks = () => [audio as unknown as MediaStreamTrack];
      reduced.getTracks = () => [...reduced.getVideoTracks(), ...reduced.getAudioTracks()];
    });
    const probe = createDeferred<MediaStream>();
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createAudioStream(createAudioTrack()))
      .mockResolvedValueOnce(createAvStream(high, audio))
      .mockResolvedValueOnce(reduced)
      .mockReturnValueOnce(probe.promise);
    let tick = 0;
    const stats = () => {
      const { width, height } = (high.stop.mock.calls.length ? low : high).getSettings();
      ++tick;
      return Promise.resolve(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              frameWidth: width,
              frameHeight: height,
              framesPerSecond: 30,
              framesEncoded: tick * 30,
              bytesSent: tick * 20_000,
            },
          ],
        ]),
      );
    };
    const sender = new FakeSender();
    const { send } = await establishStreamingSession(
      capture,
      sender,
      stats,
      true,
      "secure-direct",
      {},
      true,
    );
    const { operationId } = await findStart(send, 1);
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    async function report(small: boolean) {
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      const { width, height } = (small ? low : high).getSettings();
      await act(() => {
        publishPhoneWebcamResult({
          type: "phone.webcam.received",
          operationId,
          width,
          height,
          fps: small ? 30 : 10,
          stalled: false,
        });
        return Promise.resolve();
      });
    }
    for (let i = 0; i < 3; i++) {
      await report(false);
    }
    expect(capture).toHaveBeenCalledTimes(3);
    await report(false);
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(low));
    expect(capture.mock.calls[3]?.[0]).toMatchObject({
      audio: false,
      video: { width: { max: 1280 }, height: { max: 720 } },
    });
    expect(audio.enabled).toBe(false);
    expect(audio.stop).not.toHaveBeenCalled();
    expect(reduced.addTrack).toHaveBeenCalledWith(audio);
    for (let i = 0; i < 18; i++) {
      await report(true);
    }
    expect(capture).toHaveBeenCalledTimes(4);
    await report(true);
    expect(capture.mock.calls[4]?.[0]).toMatchObject({
      audio: false,
      video: { width: { max: 1920 }, height: { max: 1080 } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(() => {
      probe.resolve(createStream(late));
      return probe.promise;
    });
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(late.stop).toHaveBeenCalledOnce();
    expect(sender.replaceTrack).not.toHaveBeenCalledWith(late);
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
    ).toHaveLength(1);
  });

  it("shows encoded quality from browser reports using the legacy video media type", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const activeTrack = createTrack("front", 1080, 1920);
    const getStats = vi.fn(() =>
      Promise.resolve(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              mediaType: "video",
              bytesSent: 5_000,
              frameWidth: 640,
              frameHeight: 360,
            },
          ],
        ]),
      ),
    );
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(activeTrack));
    await establishStreamingSession(getUserMedia, new FakeSender(), getStats);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(screen.getByText(/640×360/)).toBeTruthy();
    vi.useRealTimers();
  });

  it("shows dimensions and FPS from one outbound video row and skips invalid counters", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1080, 1920);
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(active));
    const outbound = { type: "outbound-rtp", kind: "video" };
    const rows = new Map<string, unknown>([
      [
        "portrait",
        {
          ...outbound,
          frameWidth: 1080,
          frameHeight: 1920,
          framesPerSecond: 20,
          bytesSent: 100_000,
        },
      ],
      [
        "landscape",
        {
          ...outbound,
          frameWidth: 1920,
          frameHeight: 1080,
          framesPerSecond: 30,
          bytesSent: 30_000,
        },
      ],
      ["invalid", { ...outbound, frameWidth: Infinity, frameHeight: Infinity, bytesSent: NaN }],
    ]);
    await establishStreamingSession(getUserMedia, new FakeSender(), () => Promise.resolve(rows));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("status").textContent).toContain("1080×1920 at 20.0 fps");
  });

  it.each(["cached", "empty"])(
    "expires quality from %s statistics without refreshing the camera",
    async (kind) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const active = createTrack("front", 1080, 1920);
      const capture = vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active));
      function sample(timestamp: number, bytesSent: number) {
        return new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              timestamp,
              bytesSent,
              frameWidth: 640,
              frameHeight: 360,
              framesPerSecond: 24,
            },
          ],
        ]);
      }
      const second = sample(1_500, 51_000);
      const getStats = vi
        .fn()
        .mockResolvedValueOnce(sample(1_000, 1_000))
        .mockResolvedValueOnce(second)
        .mockResolvedValue(kind === "cached" ? second : new Map());
      await establishStreamingSession(capture, new FakeSender(), getStats);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(screen.getByRole("status").textContent).toContain(
        "Encoded 640×360 at 24.0 fps · 0.80 Mbps",
      );

      await act(() => vi.advanceTimersByTimeAsync(10_000));

      expect(screen.getByRole("status").textContent).not.toMatch(/Encoded|Mbps/u);
      expect(screen.getByRole("status").textContent).toContain("Capture 1080×1920 at 30.0 fps");
      expect(screen.getByRole("status").textContent).not.toContain("640×360");
      expect(capture).toHaveBeenCalledTimes(2);
      expect(active.stop).not.toHaveBeenCalled();
    },
  );

  it("shows a reported zero encoded frame rate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080))),
      new FakeSender(),
      () =>
        Promise.resolve(
          new Map([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                bytesSent: 100,
                framesPerSecond: 0,
              },
            ],
          ]),
        ),
    );
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("status").textContent).toContain("Capture 1920×1080 at 30.0 fps");
    expect(screen.getByRole("status").textContent).toContain("Encoded 0.0 fps");
    expect(screen.getByRole("status").textContent).not.toContain("1920×1080 at 0.0 fps");
  });

  it("removes stale encoded quality immediately when the browser mutes the camera", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const active = createTrack("front", 1920, 1080);
    await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active)),
      new FakeSender(),
      () =>
        Promise.resolve(
          new Map([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                bytesSent: 100,
                frameWidth: 640,
                frameHeight: 360,
                framesPerSecond: 24,
              },
            ],
          ]),
        ),
    );
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("status").textContent).toContain("640×360 at 24.0 fps");
    act(() => active.setMuted(true));
    expect(screen.getByRole("status").textContent).toContain("1920×1080");
    expect(screen.getByRole("status").textContent).not.toMatch(/640×360|Encoded/);
    expect(active.stop).not.toHaveBeenCalled();
  });

  it("keeps capture dimensions together when outbound statistics report only one dimension", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
      .mockResolvedValueOnce(createStream(createTrack("front", 1080, 1920)));
    const partial = new Map([
      [
        "video",
        {
          type: "outbound-rtp",
          kind: "video",
          bytesSent: 1_000,
          frameWidth: 640,
        },
      ],
    ]);
    await establishStreamingSession(capture, new FakeSender(), () => Promise.resolve(partial));
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(screen.getByRole("status").textContent).toContain("1080×1920");
    expect(screen.getByRole("status").textContent).not.toContain("640×1920");
  });

  it("treats multiple outbound RTP rows as one stalled report sample", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1080, 1920);
    const restoredTrack = createTrack("front", 1080, 1920);
    const sender = new FakeSender();
    const getStats = vi.fn(() =>
      Promise.resolve(
        new Map([
          [
            "primary",
            {
              type: "outbound-rtp",
              kind: "video",
              active: true,
              bytesSent: 10_000,
              framesEncoded: 300,
            },
          ],
          [
            "secondary",
            {
              type: "outbound-rtp",
              kind: "video",
              active: true,
              bytesSent: 5_000,
              framesEncoded: 150,
            },
          ],
        ]),
      ),
    );
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockResolvedValueOnce(createStream(restoredTrack));
    await establishStreamingSession(getUserMedia, sender, getStats);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });

    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(restoredTrack));
    expect(getStats).toHaveBeenCalledTimes(4);
    vi.useRealTimers();
  });

  it("recovers from a hung stats query and ignores its eventual result", async () => {
    const pending = createDeferred<Map<string, unknown>>();
    let framesEncoded = 0;
    const sample = (frameWidth: number) =>
      new Map([
        [
          "video",
          {
            type: "outbound-rtp",
            kind: "video",
            frameWidth,
            frameHeight: 720,
            framesEncoded: ++framesEncoded,
            bytesSent: 1000 * framesEncoded,
          },
        ],
      ]);
    const stats = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(() => Promise.resolve(sample(1280)));
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(createTrack("front", 1280, 720)));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await establishStreamingSession(capture, new FakeSender(), stats);
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(stats.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getByRole("status").textContent).toContain("Encoded 1280×720");
    await act(async () => {
      pending.resolve(sample(320));
      await pending.promise;
    });
    expect(screen.getByRole("status").textContent).not.toContain("320×720");
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("can sample the sender if the peer's stats API never responds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const capture = vi
      .fn()
      .mockResolvedValueOnce(createStream(createTrack("probe", 640, 480)))
      .mockResolvedValueOnce(createStream(createTrack("front", 1920, 1080)));
    const stats = vi.fn(() => new Promise<Map<string, unknown>>(() => undefined));
    let frames = 0;
    const getStats = vi.fn(() =>
      Promise.resolve(
        new Map([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              bytesSent: ++frames * 1000,
              framesEncoded: frames,
              frameWidth: 1280,
              frameHeight: 720,
            },
          ],
        ]),
      ),
    );
    await establishStreamingSession(capture, Object.assign(new FakeSender(), { getStats }), stats);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(stats).toHaveBeenCalledOnce();
    expect(getStats.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getByRole("status").textContent).toContain("Encoded 1280×720");
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("expires stalled quality readings without overlapping native polls or stopping video", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pending = createDeferred<Map<string, unknown>>();
    const active = createTrack("front", 1920, 1080);
    const sample = (width: number, bytesSent: number) =>
      new Map<string, unknown>([
        [
          "video",
          {
            type: "outbound-rtp",
            kind: "video",
            frameWidth: width,
            frameHeight: 360,
            framesPerSecond: 24,
            bytesSent,
          },
        ],
      ]);
    const getStats = vi
      .fn()
      .mockResolvedValueOnce(sample(640, 1_000))
      .mockResolvedValueOnce(sample(640, 100_000))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(sample(800, 200_000));
    const { send } = await establishStreamingSession(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(createTrack("permission", 640, 480)))
        .mockResolvedValueOnce(createStream(active)),
      new FakeSender(),
      getStats,
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole("status").textContent).toMatch(/24.0 fps.*Mbps/);
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    expect(screen.getByRole("status").textContent).not.toMatch(/Encoded|Mbps/);
    expect(getStats).toHaveBeenCalledTimes(3);
    await act(() => {
      pending.resolve(sample(320, 99_000_000));
      return pending.promise;
    });
    expect(screen.getByRole("status").textContent).not.toContain("320×360");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("status").textContent).toContain("800×360");
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "phone.webcam.stop" }));
    expect(active.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("serializes stats polls and ignores a poll completed after camera replacement", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1080, 1920);
    const replacementTrack = createTrack("back", 1920, 1080);
    const deferredStats = createDeferred<Map<string, unknown>>();
    const sender = new FakeSender();
    let laterSample = 0;
    const getStats = vi
      .fn()
      .mockReturnValueOnce(deferredStats.promise)
      .mockImplementation(() => {
        laterSample += 1;
        return Promise.resolve(
          new Map<string, unknown>([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                bytesSent: 10_000 + laterSample * 1_000,
                framesEncoded: 300 + laterSample * 30,
              },
            ],
          ]),
        );
      });
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockResolvedValueOnce(createStream(replacementTrack));
    await establishStreamingSession(getUserMedia, sender, getStats);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(getStats).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(replacementTrack));
    await act(async () => {
      deferredStats.resolve(
        new Map<string, unknown>([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              bytesSent: 9_000_000,
              framesEncoded: 90_000,
            },
          ],
        ]),
      );
      await deferredStats.promise;
      await vi.advanceTimersByTimeAsync(12_000);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(replacementTrack.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("ignores a stats poll completed after stopping and starting a new session", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const deferredStats = createDeferred<Map<string, unknown>>();
    const peers: RestartPeerConnection[] = [];
    let currentSample = 0;
    class RestartPeerConnection {
      readonly iceGatheringState: RTCIceGatheringState = "complete";
      readonly listeners = new Map<string, (() => void)[]>();
      readonly sender = new FakeSender();
      readonly sessionIndex: number;
      connectionState: RTCPeerConnectionState = "new";
      localDescription: RTCSessionDescriptionInit | null = null;
      constructor() {
        this.sessionIndex = peers.length;
        peers.push(this);
      }
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
      }
      setRemoteDescription() {
        return Promise.resolve();
      }
      getTransceivers() {
        return [
          { receiver: { track: { kind: "video" } }, sender: this.sender, direction: "recvonly" },
        ];
      }
      createAnswer() {
        return Promise.resolve({
          type: "answer" as RTCSdpType,
          sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=sendonly\r\na=candidate:1 1 udp 1 192.0.2.20 5000 typ host\r\n",
        });
      }
      setLocalDescription(description: RTCSessionDescriptionInit) {
        this.localDescription = description;
        return Promise.resolve();
      }
      getStats() {
        if (this.sessionIndex === 0) {
          return deferredStats.promise;
        }
        currentSample += 1;
        return Promise.resolve(
          new Map<string, unknown>([
            [
              "video",
              {
                type: "outbound-rtp",
                kind: "video",
                bytesSent: currentSample * 1_000,
                framesEncoded: currentSample * 30,
              },
            ],
          ]),
        );
      }
      close() {
        this.connectionState = "closed";
      }
      connect() {
        this.connectionState = "connected";
        for (const listener of this.listeners.get("connectionstatechange") ?? []) {
          listener();
        }
      }
    }
    vi.stubGlobal(
      "RTCPeerConnection",
      RestartPeerConnection as unknown as typeof RTCPeerConnection,
    );
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1080, 1920);
    const restartedTrack = createTrack("front", 1080, 1920);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(firstTrack))
        .mockResolvedValueOnce(createStream(restartedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const hostKey = createPairingKeyMaterial();
    if (!hostKey) {
      throw new Error("Host test key is unavailable.");
    }
    renderWorkspace(send, hostKey.reconnectPublicKey);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const firstStart = await findStart(send, 1);
    publishSignedOffer(firstStart.operationId, hostKey.privateKey);
    await waitFor(() => expect(peers).toHaveLength(1));
    act(() => {
      peers[0]?.connect();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const secondStart = await findStart(send, 2);
    publishSignedOffer(secondStart.operationId, hostKey.privateKey);
    await waitFor(() => expect(peers).toHaveLength(2));
    act(() => {
      peers[1]?.connect();
    });
    await act(async () => {
      deferredStats.resolve(
        new Map<string, unknown>([
          [
            "video",
            {
              type: "outbound-rtp",
              kind: "video",
              bytesSent: 9_000_000,
              framesEncoded: 90_000,
            },
          ],
        ]),
      );
      await deferredStats.promise;
      await vi.advanceTimersByTimeAsync(12_000);
    });

    expect(restartedTrack.stop).not.toHaveBeenCalled();
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.start"),
    ).toHaveLength(2);
    vi.useRealTimers();
  });

  it("ends the webcam session when a superseding switch fails after the active camera was released", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const permissionTrack = createTrack("permission", 640, 480);
    const firstTrack = createTrack("front", 1920, 1080);
    const sender = new FakeSender();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(createStream(permissionTrack))
      .mockResolvedValueOnce(createStream(firstTrack))
      .mockRejectedValueOnce(new DOMException("Camera busy", "NotReadableError"))
      .mockRejectedValueOnce(new DOMException("Unavailable", "OverconstrainedError"));
    const { send } = await establishStreamingSession(getUserMedia, sender);

    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "back" } });
    await waitFor(() => expect(sender.replaceTrack).toHaveBeenCalledWith(null));
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "front" } });

    await waitFor(() =>
      expect(
        screen.getByText(
          "The selected camera could not be opened after releasing the previous camera.",
        ),
      ).toBeTruthy(),
    );
    expect(
      send.mock.calls.filter(([message]) => message.type === "phone.webcam.stop"),
    ).toHaveLength(1);
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    vi.useRealTimers();
  });

  it("ignores a terminal event for an older operation", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(selectedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await findStart(send, 1);

    act(() => {
      publishPhoneWebcamResult({
        type: "phone.webcam.ended",
        operationId: "older-operation",
        reason: "transport-lost",
        message: "Old session ended.",
      });
    });

    expect(selectedTrack.stop).not.toHaveBeenCalled();
    expect(screen.queryByText("Old session ended.")).toBeNull();
  });

  it("stops capture and disables restart when the live host capability becomes unavailable", async () => {
    const permissionTrack = createTrack("permission", 640, 480);
    const selectedTrack = createTrack("front", 1920, 1080);
    stubMediaDevices(
      vi
        .fn()
        .mockResolvedValueOnce(createStream(permissionTrack))
        .mockResolvedValueOnce(createStream(selectedTrack)),
    );
    const send = vi.fn<(message: ClientMessage) => void>();
    storeReconnectKey();
    const rendered = renderWorkspace(send);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
    await screen.findByLabelText("Camera");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await findStart(send, 1);

    const unavailable = { ...capability, enabled: false, canUse: false };
    rendered.rerender(workspace(send, undefined, "secure-direct", "paired", 1, unavailable));

    await waitFor(() => expect(selectedTrack.stop).toHaveBeenCalledOnce());
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText("Enable Phone webcam in the Windows app first.")).toBeTruthy();
  });
});

function renderWorkspace(
  send: (message: ClientMessage) => void,
  hostIdentityPublicKey = defaultHostIdentity,
  transportMode: "relay" | "secure-direct" = "secure-direct",
  state: "paired" | "connecting" = "paired",
  connectionEpoch = 1,
  currentCapability = capability,
) {
  return render(
    workspace(
      send,
      hostIdentityPublicKey,
      transportMode,
      state,
      connectionEpoch,
      currentCapability,
    ),
  );
}

function workspace(
  send: (message: ClientMessage) => void,
  hostIdentityPublicKey = defaultHostIdentity,
  transportMode: "relay" | "secure-direct" = "secure-direct",
  state: "paired" | "connecting" = "paired",
  connectionEpoch = 1,
  currentCapability = capability,
  activePcId = pcId,
  capabilityConfirmed = true,
) {
  return (
    <PhoneWebcamWorkspace
      activePc={{
        customName: false,
        id: activePcId,
        name: "PC",
        url: activePcId,
        hostIdentityPublicKey,
        transportMode,
      }}
      capability={currentCapability}
      capabilityConfirmed={capabilityConfirmed}
      clientId="client-test"
      connectionEpoch={connectionEpoch}
      onBack={vi.fn()}
      send={send}
      state={state}
    />
  );
}

async function establishStreamingSession(
  getUserMedia: ReturnType<typeof vi.fn>,
  sender: FakeSender,
  getStats: (() => Promise<Map<string, unknown>>) | undefined = undefined,
  useMicrophone = false,
  transportMode: "secure-direct" | "relay" = "secure-direct",
  relayOptions: Pick<
    PhoneWebcamStartResultMessage,
    "maximumBitrate" | "relayQuality" | "turnExpiresAt" | "relayUsageCheckedAt"
  > = {},
  decodeReceipts = false,
) {
  const readStats = getStats ?? (() => Promise.resolve(new Map<string, unknown>()));
  const peers: StreamingPeerConnection[] = [];
  const audioSender = new FakeSender();
  const addAudioTrack = vi.fn(() => audioSender as unknown as RTCRtpSender);
  let nextGathering: RTCIceGatheringState = "complete";
  let nextCandidate: "relay" | "host" | null = transportMode === "relay" ? "relay" : "host";
  class StreamingPeerConnection {
    readonly iceGatheringState = nextGathering;
    readonly candidate = nextCandidate;
    readonly listeners = new Map<string, (() => void)[]>();
    connectionState: RTCPeerConnectionState = "new";
    localDescription: RTCSessionDescriptionInit | null = null;
    constructor() {
      peers.push(this);
    }
    addEventListener(type: string, listener: () => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    removeEventListener(type: string, listener: () => void) {
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter((entry) => entry !== listener),
      );
    }
    setRemoteDescription() {
      return Promise.resolve();
    }
    getTransceivers() {
      return [
        { receiver: { track: { kind: "video" } }, sender, direction: "recvonly" },
        ...(useMicrophone
          ? [{ receiver: { track: { kind: "audio" } }, sender: audioSender, direction: "recvonly" }]
          : []),
      ];
    }
    addTrack = addAudioTrack;
    createAnswer() {
      return Promise.resolve({
        type: "answer" as RTCSdpType,
        sdp:
          "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=sendonly\r\n" +
          (useMicrophone
            ? "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=sendonly\r\n"
            : "") +
          (this.candidate ? `a=candidate:1 1 udp 1 192.0.2.20 5000 typ ${this.candidate}\r\n` : ""),
      });
    }
    setLocalDescription(description: RTCSessionDescriptionInit) {
      this.localDescription = description;
      return Promise.resolve();
    }
    getStats() {
      return readStats();
    }
    close() {
      this.connectionState = "closed";
    }
    setConnectionState(state: RTCPeerConnectionState) {
      this.connectionState = state;
      for (const listener of this.listeners.get("connectionstatechange") ?? []) {
        listener();
      }
    }
  }
  vi.stubGlobal(
    "RTCPeerConnection",
    StreamingPeerConnection as unknown as typeof RTCPeerConnection,
  );
  stubMediaDevices(getUserMedia);
  const send = vi.fn<(message: ClientMessage) => void>();
  storeReconnectKey();
  const hostKey = createPairingKeyMaterial();
  if (!hostKey) {
    throw new Error("Host test key is unavailable.");
  }
  renderWorkspace(send, hostKey.reconnectPublicKey, transportMode, "paired", 1, {
    ...capability,
    microphoneAvailable: useMicrophone,
    ...(decodeReceipts ? { decodeReceipts: true as const } : {}),
  });
  fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));
  await screen.findByLabelText("Camera");
  if (useMicrophone) {
    fireEvent.click(screen.getByLabelText("Use microphone"));
    await waitFor(() =>
      expect((screen.getByLabelText("Use microphone") as HTMLInputElement).checked).toBe(true),
    );
  }
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  const start = await findStart(send, 1);
  publishSignedOffer(
    start.operationId,
    hostKey.privateKey,
    useMicrophone,
    transportMode === "relay" ? { ...relayOffer, ...relayOptions } : {},
  );
  await waitFor(() =>
    expect(send.mock.calls.some(([message]) => message.type === "phone.webcam.answer")).toBe(true),
  );
  if (useMicrophone) {
    expect(addAudioTrack).toHaveBeenCalledOnce();
    expect(addAudioTrack).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
      expect.anything(),
    );
    expect(audioSender.replaceTrack).not.toHaveBeenCalled();
  }
  act(() => {
    peers[0]?.setConnectionState("connected");
  });
  await screen.findByText(
    transportMode === "relay" ? "Streaming through Relay" : "Streaming through Enhanced Direct",
  );
  return {
    send,
    hostPrivateKey: hostKey.privateKey,
    setPeerState: (state: RTCPeerConnectionState, index = 0) =>
      peers[index]?.setConnectionState(state),
    setNextPeerRoute: (gathering: RTCIceGatheringState, candidate: "relay" | "host" | null) => {
      nextGathering = gathering;
      nextCandidate = candidate;
    },
  };
}

async function findStart(send: ReturnType<typeof vi.fn>, count: number) {
  return waitFor(() => {
    const starts = send.mock.calls
      .map(([entry]) => entry as ClientMessage)
      .filter((entry) => entry.type === "phone.webcam.start");
    const message = starts[count - 1];
    if (message?.type !== "phone.webcam.start") {
      throw new Error(`Start ${count} was not sent.`);
    }
    return message;
  });
}

const relayOffer = {
  iceServers: [
    { urls: "turns:turn.example.test:5349?transport=tcp", username: "test", credential: "test" },
  ],
  maximumBitrate: 2_000_000,
};

function publishSignedOffer(
  operationId: string,
  hostPrivateKey: string,
  useMicrophone = false,
  overrides: Pick<
    PhoneWebcamStartResultMessage,
    "iceServers" | "maximumBitrate" | "relayQuality" | "turnExpiresAt" | "relayUsageCheckedAt"
  > = {},
) {
  const offerSdp =
    "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=recvonly\r\n" +
    (useMicrophone
      ? "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=recvonly\r\n"
      : "");
  const offerHash = hashSessionDescription(offerSdp);
  const transcript = `VolturaAir phone-webcam:offer:v2:client-test:${operationId}:${offerHash}`;
  const hostSignature = signPrivateKeyPayload(hostPrivateKey, new TextEncoder().encode(transcript));
  act(() => {
    publishPhoneWebcamResult({
      type: "phone.webcam.start.result",
      operationId,
      succeeded: true,
      code: "accepted",
      message: "ready",
      offerSdp,
      hostSignature,
      maximumBitrate: 12_000_000,
      ...overrides,
    });
  });
}

function createDeferred<T>() {
  return Promise.withResolvers<T>();
}

function storeReconnectKey() {
  const key = createPairingKeyMaterial();
  if (!key) {
    throw new Error("Test key generation is unavailable.");
  }
  localStorage.setItem(`voltura-air.reconnect-key.client-test.${pcId}`, key.privateKey);
  return key;
}

class FakeSender {
  private lastReturnedEncodingCount: number | null = null;

  constructor(private readonly getEncodingCount: () => number = () => 1) {}

  readonly replaceTrack = vi
    .fn<(track: MediaStreamTrack | null) => Promise<void>>()
    .mockResolvedValue(undefined);
  readonly getParameters = vi.fn(() => {
    const encodingCount = this.getEncodingCount();
    this.lastReturnedEncodingCount = encodingCount;
    return {
      encodings: Array.from({ length: encodingCount }, () => ({})),
      transactionId: "fake-sender-parameters",
    } as unknown as RTCRtpSendParameters;
  });
  readonly setParameters = vi
    .fn<(parameters: RTCRtpSendParameters) => Promise<void>>()
    .mockImplementation((parameters) => {
      if (
        this.lastReturnedEncodingCount === null ||
        parameters.encodings.length !== this.lastReturnedEncodingCount
      ) {
        return Promise.reject(
          new DOMException("parameters are not valid", "InvalidModificationError"),
        );
      }
      this.lastReturnedEncodingCount = null;
      return Promise.resolve();
    });
  track: MediaStreamTrack | null = null;
}

function stubMediaDevices(getUserMedia: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("navigator", {
    mediaDevices: Object.assign(new EventTarget(), {
      getUserMedia,
      enumerateDevices: vi.fn().mockResolvedValue([
        {
          kind: "videoinput",
          deviceId: "front",
          label: "Front Camera",
          groupId: "group",
          toJSON: () => ({}),
        },
        {
          kind: "videoinput",
          deviceId: "back",
          label: "Back Camera",
          groupId: "group",
          toJSON: () => ({}),
        },
      ]),
    }),
  });
}

function createTrack(deviceId: string, width: number, height: number) {
  const events = new EventTarget();
  const track = {
    contentHint: "",
    muted: false,
    stop: vi.fn(),
    getSettings: () => ({ deviceId, width, height, frameRate: 30 }),
    addEventListener: vi.fn(events.addEventListener.bind(events)),
    end: () => {
      events.dispatchEvent(new Event("ended"));
    },
    setMuted: (muted: boolean) => {
      track.muted = muted;
      events.dispatchEvent(new Event(muted ? "mute" : "unmute"));
    },
  };
  return track;
}

function createStream(track: ReturnType<typeof createTrack>): MediaStream {
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
    addTrack: vi.fn(),
  } as unknown as MediaStream;
}

function createAudioTrack() {
  return Object.assign(createTrack("microphone", 0, 0), { enabled: true });
}

function createAudioStream(track: ReturnType<typeof createAudioTrack>): MediaStream {
  return {
    getTracks: () => [track],
    getVideoTracks: () => [],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
}

function createAvStream(
  video: ReturnType<typeof createTrack>,
  audio: ReturnType<typeof createAudioTrack>,
): MediaStream {
  return {
    getTracks: () => [video, audio],
    getVideoTracks: () => [video],
    getAudioTracks: () => [audio],
    addTrack: vi.fn(),
  } as unknown as MediaStream;
}
