import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQrDecoderSession, decodeQrImage } from "./qrCode";

interface PostedRequest {
  id: number;
  height: number;
  inversionAttempts: "dontInvert" | "onlyInvert";
  pixels: ArrayBuffer;
  width: number;
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  posted: PostedRequest[] = [];
  responses: (string | null)[] = [];
  terminated = false;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(request: PostedRequest) {
    this.posted.push(request);
    if (this.responses.length > 0) {
      const data = this.responses.shift();
      queueMicrotask(() => {
        this.onmessage?.(
          new MessageEvent("message", { data: { id: request.id, ...(data ? { data } : {}) } }),
        );
      });
    }
  }

  terminate() {
    this.terminated = true;
  }
}

describe("QR decoder worker boundary", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("allows one decode at a time and transfers bounded pixel work to the worker", async () => {
    const session = createQrDecoderSession();
    const worker = FakeWorker.instances[0]!;
    const imageData = { data: new Uint8ClampedArray(16), height: 2, width: 2 } as ImageData;
    const first = session.decode(imageData);

    await expect(session.decode(imageData)).rejects.toThrow("QR decoder is busy.");
    expect(worker.posted[0]).toMatchObject({
      height: 2,
      inversionAttempts: "dontInvert",
      width: 2,
    });
    expect(worker.posted[0]?.pixels).not.toBe(imageData.data.buffer);

    worker.onmessage?.(
      new MessageEvent("message", { data: { id: worker.posted[0]!.id, data: "pairing-link" } }),
    );
    await expect(first).resolves.toBe("pairing-link");
    session.dispose();
    expect(worker.terminated).toBe(true);
  });

  it("transfers pixels directly only when the decoder owns the complete buffer", async () => {
    const session = createQrDecoderSession();
    const worker = FakeWorker.instances[0]!;
    worker.responses.push(null, null);
    const pixels = new Uint8ClampedArray(16);
    const owned = { data: pixels, height: 2, width: 2 } as ImageData;
    await expect(session.decode(owned, { transferPixels: true })).resolves.toBeNull();
    expect(worker.posted[0]?.pixels).toBe(pixels.buffer);
    const view = { data: pixels.subarray(4, 8), height: 1, width: 1 } as ImageData;
    await expect(session.decode(view, { transferPixels: true })).resolves.toBeNull();
    expect(worker.posted[1]?.pixels).not.toBe(pixels.buffer);
    expect(worker.posted[1]?.pixels.byteLength).toBe(4);
    session.dispose();
  });

  it("ignores malformed and unsolicited worker replies", async () => {
    const session = createQrDecoderSession();
    const worker = FakeWorker.instances[0]!;
    worker.onmessage?.(new MessageEvent("message", { data: {} }));
    const pending = session.decode({
      data: new Uint8ClampedArray(4),
      height: 1,
      width: 1,
    } as ImageData);
    worker.onmessage?.(new MessageEvent("message", { data: null }));
    const id = worker.posted[0]!.id;
    worker.onmessage?.(new MessageEvent("message", { data: { id, data: 42 } }));
    worker.onmessage?.(new MessageEvent("message", { data: { id, data: "pairing-link" } }));

    await expect(pending).resolves.toBe("pairing-link");
    session.dispose();
  });

  it("rejects pending work when its attempt owner disposes the worker", async () => {
    const session = createQrDecoderSession();
    const pending = session.decode({
      data: new Uint8ClampedArray(4),
      height: 1,
      width: 1,
    } as ImageData);

    session.dispose();

    await expect(pending).rejects.toThrow("QR decoder was cancelled.");
  });

  it("clears the pending slot after a synchronous postMessage failure", async () => {
    const session = createQrDecoderSession();
    const worker = FakeWorker.instances[0]!;
    const post = vi.spyOn(worker, "postMessage").mockImplementationOnce(() => {
      throw new DOMException("clone failed", "DataCloneError");
    });
    const image = { data: new Uint8ClampedArray(4), height: 1, width: 1 } as ImageData;
    await expect(session.decode(image)).rejects.toThrow("QR decoder request failed.");
    worker.responses.push("retry-result");
    await expect(session.decode(image)).resolves.toBe("retry-result");
    expect(post).toHaveBeenCalledTimes(2);
    session.dispose();
  });

  it.each(["onerror", "onmessageerror"] as const)(
    "terminates a failed worker and rejects future work after %s",
    async (eventName) => {
      const session = createQrDecoderSession();
      const worker = FakeWorker.instances[0]!;
      const image = { data: new Uint8ClampedArray(4), height: 1, width: 1 } as ImageData;
      const pending = session.decode(image);
      worker[eventName]?.(new Event("error"));
      await expect(pending).rejects.toThrow("QR decoder worker failed.");
      await expect(session.decode(image)).rejects.toThrow("QR decoder is disposed.");
      expect(worker.terminated).toBe(true);
      session.dispose();
    },
  );

  it("preserves normal, center-crop, and inverted photo attempts through one worker", async () => {
    const createObjectUrl = vi.fn(() => "blob:qr");
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectUrl });
    class LoadedImage {
      crossOrigin = "";
      naturalHeight = 1000;
      naturalWidth = 1000;
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    vi.stubGlobal("Image", LoadedImage);
    const imageData = { data: new Uint8ClampedArray(16), height: 2, width: 2 } as ImageData;
    const context = {
      drawImage: vi.fn(),
      getImageData: vi.fn(() => imageData),
      putImageData: vi.fn(),
    };
    vi.spyOn(document, "createElement").mockImplementation((tagName) => {
      if (tagName === "canvas") {
        return { getContext: () => context, height: 0, width: 0 } as unknown as HTMLCanvasElement;
      }
      throw new Error(`Unexpected element: ${tagName}`);
    });

    const decoding = decodeQrImage(new File(["qr"], "pairing.png", { type: "image/png" }));
    const worker = FakeWorker.instances[0]!;
    worker.responses.push(null, null, "inverted-pairing-link");

    await expect(decoding).resolves.toBe("inverted-pairing-link");
    expect(worker.posted.map((request) => request.inversionAttempts)).toEqual([
      "dontInvert",
      "dontInvert",
      "onlyInvert",
    ]);
    expect(worker.terminated).toBe(true);
    expect(revokeObjectUrl).toHaveBeenCalledExactlyOnceWith("blob:qr");
  });
});
