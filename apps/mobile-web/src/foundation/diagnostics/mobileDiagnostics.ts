import { getPcDisplayName } from "../pairing/pcDisplayName";
import { getConnectionDiagnostics } from "../connection/connectionDiagnostics";
import { getSpeechDiagnostics } from "../input/speechRecognitionSession";
import { getWebSocketUrl, type PcProfile } from "../connection/pcProfiles";
import type { HostStatusMetadata } from "../protocol/messages";
import {
  canWriteTextToDeviceClipboard,
  writeTextToDeviceClipboard,
} from "../platform/deviceClipboard";

interface MobileDiagnosticsInput {
  activePc: PcProfile | null;
  connectionState: string;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  message: string;
  pairedPcCount: number;
  hostStatus?: HostStatusMetadata | null;
}

const sensitiveQueryKeys = new Set([
  "t",
  "token",
  "pairtoken",
  "pair-token",
  "secret",
  "secrethash",
  "secret-hash",
  "hash",
  "d",
  "device",
  "deviceid",
  "device-id",
]);
const sensitiveObjectKeyPattern = /(token|secret|hash|clientid|client-id|deviceid|device-id)/i;

export function buildMobileDiagnostics(input: MobileDiagnosticsInput): string {
  const activePcUrl = parseUrl(input.activePc?.url ?? null);
  const usesSecureDirect = input.activePc?.transportMode === "secure-direct";
  const fallbackWebSocketUrl =
    input.activePc && !usesSecureDirect ? getWebSocketUrl(input.activePc) : null;
  const currentWebSocketUrl = usesSecureDirect
    ? null
    : (input.hostStatus?.webSocketUrl ?? fallbackWebSocketUrl);
  const diagnostics = redactSensitiveValues({
    product: "Voltura Air",
    hostVersion: input.hostStatus?.hostVersion ?? null,
    webClientVersion: __APP_VERSION__,
    pcName: input.hostStatus?.pcName ?? (input.activePc ? getPcDisplayName(input.activePc) : null),
    selectedAdapterName: input.hostStatus?.selectedAdapterName ?? null,
    selectedIp:
      input.hostStatus?.selectedIp ?? (usesSecureDirect ? null : (activePcUrl?.hostname ?? null)),
    selectedPort: usesSecureDirect
      ? null
      : (input.hostStatus?.selectedPort ??
        (activePcUrl?.port
          ? Number.parseInt(activePcUrl.port, 10)
          : defaultPortForProtocol(activePcUrl?.protocol))),
    activePcUrl: activePcUrl ? sanitizeUrl(activePcUrl.toString()) : null,
    currentWebSocketUrl: currentWebSocketUrl ? sanitizeUrl(currentWebSocketUrl) : null,
    pairingState: input.connectionState,
    lastErrorCode: input.lastErrorCode ?? null,
    lastErrorMessage: input.lastErrorMessage ?? null,
    pairedPcCount: input.pairedPcCount,
    browserUserAgent: navigator.userAgent,
    pageUrl: sanitizeUrl(safeLocationHref()),
    displayMode: getDisplayMode(),
    connection: getConnectionDiagnostics(),
    speechRecognition: getSpeechDiagnostics(),
    timestamp: new Date().toISOString(),
  });

  return JSON.stringify(diagnostics, null, 2);
}

export async function copyTextToClipboard(value: string): Promise<"copied" | "manual"> {
  if (canWriteTextToDeviceClipboard()) {
    const result = await writeTextToDeviceClipboard(value);
    if (result.status === "copied") {
      return "copied";
    }
  }

  if (tryLegacyCopy(value)) {
    return "copied";
  }

  return "manual";
}

export function canCopyTextToClipboard(): boolean {
  if (canWriteTextToDeviceClipboard()) {
    return true;
  }

  if (typeof document.execCommand !== "function") {
    return false;
  }

  try {
    return (
      typeof document.queryCommandSupported !== "function" || document.queryCommandSupported("copy")
    );
  } catch {
    return false;
  }
}

function tryLegacyCopy(value: string): boolean {
  if (typeof document.execCommand !== "function") {
    return false;
  }

  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousSelection =
    previousFocus instanceof HTMLInputElement || previousFocus instanceof HTMLTextAreaElement
      ? {
          start: previousFocus.selectionStart,
          end: previousFocus.selectionEnd,
          direction: previousFocus.selectionDirection,
        }
      : null;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index).cloneRange(),
      )
    : [];
  const container = previousFocus?.closest("dialog[open]") ?? document.body;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  container.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    try {
      if (previousFocus?.isConnected) {
        previousFocus.focus({ preventScroll: true });
        if (
          previousSelection?.start !== null &&
          previousSelection?.start !== undefined &&
          previousSelection.end !== null &&
          (previousFocus instanceof HTMLInputElement ||
            previousFocus instanceof HTMLTextAreaElement)
        ) {
          previousFocus.setSelectionRange(
            previousSelection.start,
            previousSelection.end,
            previousSelection.direction ?? undefined,
          );
        }
      }
      if (selection && !previousSelection && ranges.length > 0) {
        selection.removeAllRanges();
        for (const range of ranges) {
          selection.addRange(range);
        }
      }
    } catch {
      // Restoring selection is best effort if the previous control changed during the copy.
    }
  }
}

export function sanitizeUrl(value: string): string {
  try {
    const url = new URL(value);
    for (const key of Array.from(url.searchParams.keys())) {
      if (isSensitiveQueryKey(key)) {
        url.searchParams.set(key, "[redacted]");
      }
    }

    url.username = "";
    url.password = "";
    url.hash = "";
    return url.toString();
  } catch {
    return redactSensitiveText(value);
  }
}

function parseUrl(value: string | null): URL | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function defaultPortForProtocol(protocol: string | undefined): number | null {
  if (protocol === "http:") {
    return 80;
  }

  if (protocol === "https:") {
    return 443;
  }

  return null;
}

function safeLocationHref(): string {
  try {
    return window.location.href;
  } catch {
    return "";
  }
}

function getDisplayMode(): "browser" | "installed" | "unknown" {
  if (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  ) {
    return "installed";
  }

  if (window.matchMedia("(display-mode: browser)").matches) {
    return "browser";
  }

  return "unknown";
}

function isSensitiveQueryKey(key: string): boolean {
  return sensitiveQueryKeys.has(key.toLowerCase());
}

function redactSensitiveValues(value: unknown, key = ""): unknown {
  if (sensitiveObjectKeyPattern.test(key)) {
    return "[redacted]";
  }

  if (typeof value === "string") {
    return redactSensitiveText(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValues(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redactSensitiveValues(entryValue, entryKey),
      ]),
    );
  }

  return value;
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/([?&](?:t|token|pairToken|secret|secretHash|hash|d)=)[^&#]+/gi, "$1[redacted]")
    .replace(
      /("(?:pairToken|token|secret|secretHash|hash|clientId|deviceId)"\s*:\s*")[^"]+(")/gi,
      "$1[redacted]$2",
    );
}
