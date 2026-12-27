import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppsPreviewOfferMessage, ClientMessage } from "../../foundation/protocol/messages";
import { PreviewChannel, PreviewPeer } from "./appsPreviewTestPeer";
import { useAppsPreviews } from "./useAppsPreviews";

vi.mock("../../foundation/connection/pairingCredentials", () => ({
  signClientPayload: () => "client-signature",
}));
vi.mock("../../foundation/webrtc/iceGathering", () => ({
  hasOnlyRelayCandidates: () => true,
  waitForIceGathering: () => Promise.resolve(),
}));
vi.mock("../../foundation/webrtc/sessionCrypto", () => ({
  hashSessionDescription: (value: string) => value,
  verifyHostSessionSignature: () => true,
}));

const peers: PreviewPeer[] = [];
const offer: AppsPreviewOfferMessage = {
  type: "apps.preview.offer",
  operationId: "list-operation",
  previewId: "11111111111111111111111111111111",
  offerSdp: "offer",
  hostSignature: "signature",
};

describe("Apps preview lifetime", () => {
  beforeEach(() => {
    peers.length = 0;
    vi.stubGlobal("RTCPeerConnection", function () {
      const peer = new PreviewPeer();
      peers.push(peer);
      return peer;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("cancels retired-image timers and revokes both image generations when closed", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi
      .fn()
      .mockReturnValueOnce("blob:first")
      .mockReturnValueOnce("blob:second");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const { result, unmount } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => {
      peers[0]!.deliver(channel);
      channel.dispatchEvent(new Event("open"));
    });
    const windowId = "33333333333333333333333333333333";
    const header = new Uint8Array(43);
    header[0] = 0x12;
    header.set(new TextEncoder().encode(windowId), 1);
    header[33] = 1;
    const view = new DataView(header.buffer);
    view.setUint16(34, 2);
    view.setUint16(36, 2);
    view.setUint32(38, 1);
    header[42] = 1;
    const data = new Uint8Array(38);
    data[0] = 0x13;
    data.set(new TextEncoder().encode(windowId), 1);
    data[37] = 1;
    const deliver = () => {
      channel.dispatchEvent(new MessageEvent("message", { data: header.buffer }));
      channel.dispatchEvent(new MessageEvent("message", { data: data.buffer }));
    };
    act(deliver);
    act(() => result.current.refreshPreview(windowId));
    act(deliver);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:first");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:second");
  });

  it("does not create a peer for an offer delivered while hidden", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { result, send } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    expect(peers).toHaveLength(0);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "apps.preview.answer" }));
  });

  it("ignores duplicate offers without stopping the current preview", async () => {
    const { result, send } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    await act(() => result.current.acceptPreviewOffer(offer));
    expect(peers).toHaveLength(1);
    expect(peers[0]!.close).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "apps.preview.stop" }));
  });

  it("settles stalled native negotiation before the host signaling deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("RTCPeerConnection", function () {
      const peer = new PreviewPeer();
      peer.setRemoteDescription.mockReturnValueOnce(new Promise(() => undefined));
      peers.push(peer);
      return peer;
    });
    const { result, setMessage } = setup();
    let accepting!: Promise<void>;
    act(() => {
      accepting = result.current.acceptPreviewOffer(offer);
    });
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await accepting;
    expect(peers[0]!.close).toHaveBeenCalledOnce();
    expect(setMessage).toHaveBeenCalledWith(
      expect.stringContaining("preview connection timed out"),
    );
  });

  it("releases a failed preview peer even when the browser omits its channel-close event", async () => {
    const { result, send } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    const peer = peers[0]!;
    const channel = new PreviewChannel();
    act(() => peer.deliver(channel));
    act(() => {
      peer.connectionState = "failed";
      peer.dispatchEvent(new Event("connectionstatechange"));
    });
    expect(channel.close).toHaveBeenCalledOnce();
    expect(peer.close).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "apps.preview.stop" }));
  });

  it("requests previews immediately if the incoming data channel is already open", async () => {
    const { result } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    expect(channel.send).toHaveBeenCalledOnce();
  });

  it("requests the centered app first and both visible neighbors of the launcher", async () => {
    const { result, rerender } = setup(true, 6, 4);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    expect(channel.lastRequestedIds()).toEqual([4, 3, 5].map(previewWindowId));
    rerender({ previewAvailable: true, selectedIndex: 6 });
    expect(channel.lastRequestedIds()).toEqual([5, 0].map(previewWindowId));
  });

  it("keeps a progressing image and accepts the next visible image after an idle timeout", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi
      .fn()
      .mockReturnValueOnce("blob:center")
      .mockReturnValueOnce("blob:neighbor");
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    const { result } = setup(true, 4, 2);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    const center = previewWindowId(2);
    const neighbor = previewWindowId(1);
    act(() => peers[0]!.deliver(channel));
    act(() => {
      vi.advanceTimersByTime(9_000);
      channel.deliverImageHeader(center, 2);
      vi.advanceTimersByTime(9_000);
      channel.deliverImageData(center);
      vi.advanceTimersByTime(9_000);
      channel.deliverImageData(center, 1);
    });
    expect(result.current.previewUrls.get(center)).toBe("blob:center");
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.previewStates.get(neighbor)).toBe("unavailable");
    act(() => {
      channel.deliverImageHeader(neighbor);
      channel.deliverImageData(neighbor);
    });
    expect(result.current.previewUrls.get(neighbor)).toBe("blob:neighbor");
    expect(channel.send).toHaveBeenCalledOnce();
  });

  it("settles cards with no host offer and recovers when an offer arrives", async () => {
    vi.useFakeTimers();
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: () => "blob:preview", revokeObjectURL });
    const { result } = setup(true);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(result.current.previewConnectionUnavailable).toBe(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    expect(result.current.previewConnectionUnavailable).toBe(false);
    expect(channel.send).toHaveBeenCalledOnce();
    act(() => {
      channel.deliverImageHeader(previewWindowId(0));
      channel.deliverImageData(previewWindowId(0));
    });
    act(() => {
      channel.dispatchEvent(new Event("close"));
    });
    expect(result.current.previewConnectionUnavailable).toBe(true);
    expect(result.current.previewUrls.size).toBe(0);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("drops incomplete image bytes when their capture request expires", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    const { result } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    const id = previewWindowId(0);
    act(() => {
      peers[0]!.deliver(channel);
      channel.deliverImageHeader(id);
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.previewStates.get(id)).toBe("unavailable");
    act(() => channel.deliverImageData(id));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(peers[0]!.close).not.toHaveBeenCalled();
  });

  it("retires offscreen partial images before assembling a new set of visible cards", async () => {
    const createObjectURL = vi.fn(() => "blob:preview");
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    const { result, rerender } = setup(true, 6, 1);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => {
      peers[0]!.deliver(channel);
    });
    act(() => {
      [0, 1, 2].forEach((index) => channel.deliverImageHeader(previewWindowId(index)));
    });
    rerender({ previewAvailable: true, selectedIndex: 4 });
    expect(result.current.previewStates.has(previewWindowId(0))).toBe(false);
    act(() => {
      channel.deliverImageHeader(previewWindowId(4));
      channel.deliverImageData(previewWindowId(4));
    });
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(peers[0]!.close).not.toHaveBeenCalled();
  });

  it.each(["revisit", "expiry", "offscreen header", "list refresh"] as const)(
    "drains the retired image tail following %s before assembling the next image",
    async (boundary) => {
      vi.useFakeTimers();
      const createObjectURL = vi.fn(() => "blob:new");
      vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
      const { result, rerender } = setup(true, 6);
      await act(() => result.current.acceptPreviewOffer(offer));
      const channel = new PreviewChannel();
      const id = previewWindowId(0);
      act(() => peers[0]!.deliver(channel));
      const beginImage = () => {
        channel.deliverImageHeader(id, 2);
        channel.deliverImageData(id);
      };
      if (boundary !== "offscreen header") {
        act(beginImage);
      }
      if (boundary === "expiry") {
        act(() => {
          vi.advanceTimersByTime(10_000);
        });
        act(() => result.current.refreshPreview(id));
      } else if (boundary === "list refresh") {
        act(() => result.current.reconcilePreviewUrls([id]));
      } else {
        rerender({ previewAvailable: true, selectedIndex: 4 });
        if (boundary === "offscreen header") {
          act(beginImage);
        }
        rerender({ previewAvailable: true, selectedIndex: 0 });
      }

      act(() => channel.deliverImageData(id, 1));
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(peers[0]!.close).not.toHaveBeenCalled();
      act(() => {
        channel.deliverImageHeader(id);
        channel.deliverImageData(id);
      });
      expect(result.current.previewUrls.get(id)).toBe("blob:new");
      expect(createObjectURL).toHaveBeenCalledOnce();
    },
  );

  it("revokes a displayed image when Windows reports that its refresh is unavailable", async () => {
    const createObjectURL = vi.fn(() => "blob:old");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const { result } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    const source = previewWindowId(0);
    act(() => {
      channel.deliverImageHeader(source);
      channel.deliverImageData(source);
    });
    act(() => result.current.refreshPreview(source));
    expect(result.current.previewUrls.get(source)).toBe("blob:old");
    act(() => channel.deliverImageHeader(source, 0));
    expect(result.current.previewUrls.has(source)).toBe(false);
    expect(result.current.previewStates.get(source)).toBe("unavailable");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:old");
  });

  it("retires the preview transport on channel error without a close event", async () => {
    const { result } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    act(() => {
      channel.dispatchEvent(new Event("error"));
    });
    expect(peers[0]!.close).toHaveBeenCalledOnce();
    expect(result.current.previewConnectionUnavailable).toBe(true);
    act(() => {
      channel.dispatchEvent(new Event("close"));
    });
    expect(peers[0]!.close).toHaveBeenCalledOnce();
  });

  it("continues cleanup when native preview channel close throws", async () => {
    vi.useFakeTimers();
    const { result, send } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    channel.close.mockImplementation(() => {
      throw new DOMException("Retired", "InvalidStateError");
    });
    act(() => result.current.closePreview());
    expect(peers[0]!.close).toHaveBeenCalledOnce();
    expect(send.mock.calls.at(-1)?.[0].type).toBe("apps.preview.stop");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases a stale painted image when the requested replacement times out", async () => {
    vi.useFakeTimers();
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:retired"), revokeObjectURL });
    const { result } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    const source = previewWindowId(0);
    act(() => {
      channel.deliverImageHeader(source);
      channel.deliverImageData(source);
    });
    act(() => result.current.refreshPreview(source));
    expect(result.current.previewUrls.get(source)).toBe("blob:retired");
    act(() => {
      vi.advanceTimersByTime(10_001);
    });
    expect(result.current.previewStates.get(source)).toBe("unavailable");
    expect(result.current.previewUrls.has(source)).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:retired");
  });

  it("isolates object URL allocation failure to one preview and accepts its neighbor", async () => {
    const createObjectURL = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("Cannot allocate");
      })
      .mockReturnValue("blob:next");
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    const { result } = setup(true, 2);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    const source = previewWindowId(0),
      next = previewWindowId(1);
    act(() => {
      channel.deliverImageHeader(source);
      channel.deliverImageData(source);
      channel.deliverImageHeader(next);
      channel.deliverImageData(next);
    });
    expect(result.current.previewStates.get(source)).toBe("unavailable");
    expect(result.current.previewUrls.get(next)).toBe("blob:next");
    expect(channel.close).not.toHaveBeenCalled();
  });

  it("ignores the retired channel error after accepting a replacement", async () => {
    const { result } = setup(true);
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    await act(() =>
      result.current.acceptPreviewOffer({
        ...offer,
        previewId: "22222222222222222222222222222222",
      }),
    );
    act(() => {
      channel.dispatchEvent(new Event("error"));
    });
    expect(peers[1]!.close).not.toHaveBeenCalled();
    expect(result.current.previewConnectionUnavailable).toBe(false);
  });

  it("ignores an answer failure from a replaced preview", async () => {
    const { result, send } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    const firstAnswer = send.mock.calls.find(
      ([message]) => message.type === "apps.preview.answer",
    )?.[0] as { operationId: string };
    const replacementId = "22222222222222222222222222222222";
    await act(() => result.current.acceptPreviewOffer({ ...offer, previewId: replacementId }));
    act(() => {
      expect(
        result.current.completePreviewAnswer({
          type: "apps.preview.answer.result",
          operationId: firstAnswer.operationId,
          succeeded: false,
          message: "old failure",
        }),
      ).toBe(false);
    });
    expect(result.current.ownsPreview(replacementId)).toBe(true);
    expect(peers[1]!.close).not.toHaveBeenCalled();
    const currentAnswer = send.mock.calls
      .filter(([message]) => message.type === "apps.preview.answer")
      .at(-1)?.[0] as { operationId: string };
    act(() => {
      expect(
        result.current.completePreviewAnswer({
          type: "apps.preview.answer.result",
          operationId: currentAnswer.operationId,
          succeeded: false,
          message: "current failure",
        }),
      ).toBe(true);
    });
    expect(peers[1]!.close).toHaveBeenCalledOnce();
  });

  it("closes a late data channel after the preview has been stopped", async () => {
    const { result } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    const peer = peers[0]!;
    act(() => result.current.closePreview());
    const channel = new PreviewChannel();
    act(() => peer.deliver(channel));
    expect(channel.close).toHaveBeenCalledOnce();
  });

  it("settles preview setup when closed while the browser is still applying its offer", async () => {
    let finishDescription!: () => void;
    const applyingOffer = new Promise<void>((resolve) => {
      finishDescription = resolve;
    });
    vi.stubGlobal("RTCPeerConnection", function () {
      const peer = new PreviewPeer();
      peer.setRemoteDescription.mockReturnValueOnce(applyingOffer);
      peers.push(peer);
      return peer;
    });
    const { result, send } = setup();
    let accepting!: Promise<void>;
    act(() => {
      accepting = result.current.acceptPreviewOffer(offer);
    });
    const peer = peers[0]!;
    expect(peer.setRemoteDescription).toHaveBeenCalledOnce();
    act(() => result.current.closePreview());
    await act(() => accepting);
    await act(() => {
      finishDescription();
      return applyingOffer;
    });
    expect(peer.createAnswer).not.toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "apps.preview.answer" }));
  });

  it("releases a preview when the answer cannot be sent", async () => {
    const { result, send, setMessage } = setup();
    send.mockImplementation((message) =>
      message.type === "apps.preview.answer" ? false : undefined,
    );
    await act(() => result.current.acceptPreviewOffer(offer));
    expect(peers[0]!.close).toHaveBeenCalledOnce();
    expect(result.current.ownsPreview(offer.previewId)).toBe(false);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "apps.preview.stop",
        previewId: offer.previewId,
      }),
    );
    expect(setMessage).toHaveBeenCalledWith(expect.stringContaining("answer could not be sent"));
  });

  it("ignores messages from a replaced peer instead of closing its replacement", async () => {
    const { result } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    const oldChannel = new PreviewChannel();
    act(() => peers[0]!.deliver(oldChannel));
    const replacementId = "22222222222222222222222222222222";
    await act(() => result.current.acceptPreviewOffer({ ...offer, previewId: replacementId }));
    await act(() =>
      oldChannel.dispatchEvent(new MessageEvent("message", { data: "late-message" })),
    );
    expect(peers[1]!.close).not.toHaveBeenCalled();
    expect(result.current.ownsPreview(replacementId)).toBe(true);
  });

  it("releases the peer when preview access is revoked while Apps remains allowed", async () => {
    const { result, rerender } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    rerender({ previewAvailable: false });
    expect(peers[0]!.close).toHaveBeenCalledOnce();
    expect(result.current.ownsPreview(offer.previewId)).toBe(false);
  });

  it("releases the peer when its data channel closes", async () => {
    const { result } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    act(() => peers[0]!.deliver(channel));
    await act(() => channel.dispatchEvent(new Event("close")));
    expect(peers[0]!.close).toHaveBeenCalledOnce();
    expect(result.current.ownsPreview(offer.previewId)).toBe(false);
  });

  it("closes duplicate channels without replacing the owned channel", async () => {
    const { result } = setup();
    await act(() => result.current.acceptPreviewOffer(offer));
    const channel = new PreviewChannel();
    const duplicate = new PreviewChannel();
    act(() => {
      peers[0]!.deliver(channel);
      peers[0]!.deliver(duplicate);
    });
    expect(duplicate.close).toHaveBeenCalledOnce();
    expect(channel.close).not.toHaveBeenCalled();
    act(() => result.current.closePreview());
    expect(channel.close).toHaveBeenCalledOnce();
  });
});

function previewWindowId(index: number) {
  return (index + 3).toString().repeat(32);
}

function setup(withWindow = false, windowCount = 1, defaultSelectedIndex = 0) {
  const send = vi.fn<(message: ClientMessage) => boolean | void>();
  const setMessage = vi.fn();
  return {
    send,
    setMessage,
    ...renderHook<
      ReturnType<typeof useAppsPreviews>,
      { previewAvailable: boolean; selectedIndex?: number }
    >(
      ({ previewAvailable, selectedIndex = defaultSelectedIndex }) =>
        useAppsPreviews({
          activePc: {
            id: "pc",
            name: "PC",
            customName: false,
            url: "https://pc.local",
            hostIdentityPublicKey: "host-key",
          },
          capability: { enabled: true, permissionGranted: true, canUse: true, previewAvailable },
          clientId: "client",
          isListOperationPending: () => false,
          revision: withWindow ? "44444444444444444444444444444444" : null,
          selectedIndex,
          send,
          setMessage,
          state: "paired",
          windows: withWindow
            ? Array.from({ length: windowCount }, (_, index) => ({
                windowId: previewWindowId(index),
                title: "sample",
                applicationName: "sample",
                active: true,
                minimized: false,
                maximizeSupported: true,
                previewSupported: true,
              }))
            : [],
        }),
      { initialProps: { previewAvailable: true } },
    ),
  };
}
