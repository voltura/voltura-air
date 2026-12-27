import jsQR from "jsqr";

interface QrDecodeRequest {
  id: number;
  height: number;
  inversionAttempts: "dontInvert" | "onlyInvert";
  pixels: ArrayBuffer;
  width: number;
}

interface QrDecodeResponse {
  id: number;
  data?: string;
  error?: string;
}

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<QrDecodeRequest>) => void) | null;
  postMessage: (message: QrDecodeResponse) => void;
};

workerScope.onmessage = (event) => {
  const request = event.data;
  let response: QrDecodeResponse;
  try {
    const code = jsQR(new Uint8ClampedArray(request.pixels), request.width, request.height, {
      // jsQR 1.4 skips allocating the inverted matrix in its "onlyInvert" path.
      // Keep Air's single fallback request and ask jsQR to build that matrix.
      inversionAttempts: request.inversionAttempts === "onlyInvert" ? "invertFirst" : "dontInvert",
    });
    response = { id: request.id, ...(code?.data ? { data: code.data } : {}) };
  } catch {
    response = { id: request.id, error: "QR decoder failed." };
  }

  workerScope.postMessage(response);
};
