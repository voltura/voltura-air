import { vi } from "vitest";

export class PreviewChannel extends EventTarget {
  readonly label = "voltura-apps-preview";
  readonly close = vi.fn();
  binaryType: BinaryType = "blob";
  constructor(public readyState: RTCDataChannelState = "open") {
    super();
  }
  readonly send = vi.fn<(data: ArrayBuffer) => void>();

  lastRequestedIds(): string[] {
    const data = new Uint8Array(this.send.mock.lastCall![0]);
    return new TextDecoder().decode(data.subarray(34)).match(/.{32}/g) ?? [];
  }

  deliverImageHeader(windowId: string, size = 1) {
    const header = new Uint8Array(43);
    header[0] = 0x12;
    header.set(new TextEncoder().encode(windowId), 1);
    header[33] = size ? 1 : 0;
    const view = new DataView(header.buffer);
    view.setUint16(34, size ? 2 : 0);
    view.setUint16(36, size ? 2 : 0);
    view.setUint32(38, size);
    header[42] = 1;
    this.dispatchEvent(new MessageEvent("message", { data: header.buffer }));
  }

  deliverImageData(windowId: string, offset = 0) {
    const data = new Uint8Array(38);
    data[0] = 0x13;
    data.set(new TextEncoder().encode(windowId), 1);
    new DataView(data.buffer).setUint32(33, offset);
    data[37] = 1;
    this.dispatchEvent(new MessageEvent("message", { data: data.buffer }));
  }
}

export class PreviewPeer extends EventTarget {
  connectionState: RTCPeerConnectionState = "connecting";
  localDescription: RTCSessionDescriptionInit | null = null;
  readonly close = vi.fn();
  readonly setRemoteDescription = vi.fn(() => Promise.resolve());
  readonly createAnswer = vi.fn(() => Promise.resolve({ type: "answer" as const, sdp: "answer" }));
  readonly setLocalDescription = vi.fn((description: RTCSessionDescriptionInit) => {
    this.localDescription = description;
    return Promise.resolve();
  });

  deliver(channel: PreviewChannel) {
    const event = new Event("datachannel");
    Object.defineProperty(event, "channel", { value: channel });
    this.dispatchEvent(event);
  }
}
