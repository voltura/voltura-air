export type DeviceClipboardReadResult =
  | { status: "success"; text: string }
  | { status: "empty" | "denied" | "failed" | "unavailable" };

export type DeviceClipboardWriteResult =
  | { status: "copied" }
  | { status: "denied" | "failed" | "unavailable" };

function supportsClipboardMethod(name: "readText" | "writeText" | "write"): boolean {
  try {
    return window.isSecureContext === true && typeof navigator.clipboard?.[name] === "function";
  } catch {
    return false;
  }
}

export function canReadTextFromDeviceClipboard(): boolean {
  return supportsClipboardMethod("readText");
}

export function canWriteTextToDeviceClipboard(): boolean {
  return supportsClipboardMethod("writeText");
}

export function canWriteDeferredTextToDeviceClipboard(): boolean {
  return supportsClipboardMethod("write") && typeof ClipboardItem === "function";
}

export async function readTextFromDeviceClipboard(): Promise<DeviceClipboardReadResult> {
  if (!canReadTextFromDeviceClipboard()) {
    return { status: "unavailable" };
  }

  try {
    const text = await navigator.clipboard.readText();
    return text.length === 0 ? { status: "empty" } : { status: "success", text };
  } catch (error) {
    return { status: isClipboardPermissionError(error) ? "denied" : "failed" };
  }
}

export async function writeTextToDeviceClipboard(
  value: string,
): Promise<DeviceClipboardWriteResult> {
  if (!canWriteTextToDeviceClipboard()) {
    return { status: "unavailable" };
  }

  try {
    await navigator.clipboard.writeText(value);
    return { status: "copied" };
  } catch (error) {
    return { status: isClipboardPermissionError(error) ? "denied" : "failed" };
  }
}

export function writeDeferredTextToDeviceClipboard(
  value: Promise<Blob>,
): Promise<DeviceClipboardWriteResult> {
  if (!canWriteDeferredTextToDeviceClipboard()) {
    return Promise.resolve({ status: "unavailable" });
  }

  try {
    return navigator.clipboard
      .write([new ClipboardItem({ "text/plain": value })])
      .then((): DeviceClipboardWriteResult => ({ status: "copied" }))
      .catch((error: unknown): DeviceClipboardWriteResult => ({
        status: isClipboardPermissionError(error) ? "denied" : "failed",
      }));
  } catch (error) {
    return Promise.resolve({ status: isClipboardPermissionError(error) ? "denied" : "failed" });
  }
}

function isClipboardPermissionError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotAllowedError" || error.name === "SecurityError")
  );
}
