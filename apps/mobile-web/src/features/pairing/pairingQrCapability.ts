export function canUseLivePairingQrScanner(
  protocol = window.location.protocol,
  mediaDevices?: MediaDevices,
): boolean {
  try {
    return (
      protocol === "https:" &&
      typeof (mediaDevices ?? navigator.mediaDevices)?.getUserMedia === "function"
    );
  } catch {
    // A restricted browser can deny access even to the capability getter.
    return false;
  }
}

export async function decodePairingQrImage(file: File, signal?: AbortSignal): Promise<string> {
  const { decodeQrImage } = await import("../../foundation/pairing/qrCode");
  return decodeQrImage(file, signal);
}
