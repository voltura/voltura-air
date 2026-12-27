import { getMediaDevices } from "../../foundation/platform/clientEnvironment";

export function canUseLivePairingQrScanner(
  protocol = window.location.protocol,
  mediaDevices?: MediaDevices,
): boolean {
  try {
    return (
      protocol === "https:" &&
      typeof (mediaDevices ?? getMediaDevices())?.getUserMedia === "function"
    );
  } catch {
    return false;
  }
}

export async function decodePairingQrImage(file: File, signal?: AbortSignal): Promise<string> {
  const { decodeQrImage } = await import("../../foundation/pairing/qrCode");
  return decodeQrImage(file, signal);
}
