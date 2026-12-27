import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import * as diagnostics from "../../foundation/diagnostics/mobileDiagnostics";
import { PairingGate } from "./PairingGate";

const savedPc = {
  customName: true,
  id: "http://pc.local:51395",
  name: "Office PC",
  url: "http://pc.local:51395",
};

it.each(["disconnected", "unavailable"] as const)(
  "shows the photo read and its failure while %s with a saved reconnect action",
  (state) => {
    const props = gateProps(state);
    const tryReconnect = props.tryManualReconnect;
    const failure = "No Voltura Air pairing link found in that QR code.";
    const view = render(<PairingGate {...props} isPairingQrReading />);

    const readingButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Reading QR code…",
    });
    const reconnect = screen.getByRole<HTMLButtonElement>("button", { name: "Try reconnect" });
    expect(readingButton.disabled).toBe(true);
    expect(readingButton.getAttribute("aria-busy")).toBe("true");
    expect(reconnect.disabled).toBe(true);
    fireEvent.click(reconnect);
    expect(tryReconnect).not.toHaveBeenCalled();

    view.rerender(<PairingGate {...props} isPairingQrReading={false} scanFeedback={failure} />);

    expect(screen.getByRole("status").textContent).toBe(failure);
    expect(reconnect.disabled).toBe(false);
    fireEvent.click(reconnect);
    expect(tryReconnect).toHaveBeenCalledOnce();
  },
);

function gateProps(state: "disconnected" | "unavailable") {
  const tryReconnect = vi.fn();
  const message = "Could not reach the PC.";
  const props = {
    activePc: state === "unavailable" ? savedPc : null,
    connectManualHost: vi.fn(),
    confirmPendingPairing: vi.fn(),
    diagnostics: "Diagnostics",
    isSettingsOpen: false,
    message,
    pairingDeviceName: "",
    pairingDeviceNamePlaceholder: "Phone",
    pairingStatusMessage: message,
    pendingPairing: false,
    reconnectablePcs: [savedPc],
    scanFeedback: null,
    scanPairingQr: vi.fn(),
    setPairingDeviceName: vi.fn(),
    state,
    tryManualReconnect: tryReconnect,
    tryReconnectPc: tryReconnect,
    usesLivePairingQr: false,
  };

  return { ...props, isPairingQrReading: false };
}

it("keeps the saved PC chooser inactive while a QR photo is being read", () => {
  const pcs = [savedPc, { ...savedPc, id: "second", name: "Other PC" }];
  const props = { ...gateProps("disconnected"), reconnectablePcs: pcs };
  const view = render(<PairingGate {...props} isPairingQrReading />);
  const select = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Saved PC" });
  expect(select().disabled).toBe(true);
  view.rerender(<PairingGate {...props} />);
  expect(select().disabled).toBe(false);
  fireEvent.change(select(), { target: { value: "second" } });
  fireEvent.click(screen.getByRole("button", { name: "Try reconnect" }));
  expect(props.tryReconnectPc).toHaveBeenCalledExactlyOnceWith("second");
});

it("retires the old recovery dialog when automatic recovery enters connected progress", () => {
  const props = gateProps("unavailable");
  const view = render(<PairingGate {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Open troubleshooting help" }));
  view.rerender(<PairingGate {...props} manualReconnectProgress="connected" />);
  expect(screen.queryByRole("dialog", { name: "Troubleshooting help" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Connected to Office PC" })).toBeTruthy();
  view.rerender(<PairingGate {...props} />);
  expect(screen.queryByRole("dialog", { name: "Troubleshooting help" })).toBeNull();
});

it("retires unavailable diagnostics on a change of active PC", async () => {
  const props = gateProps("unavailable");
  let resolve!: (value: "manual") => void;
  const copy = vi.spyOn(diagnostics, "copyTextToClipboard").mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  try {
    const view = render(<PairingGate {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    view.rerender(
      <PairingGate
        {...props}
        activePc={{ ...savedPc, id: "replacement", name: "Second PC" }}
        diagnostics="Second diagnostics"
      />,
    );
    await act(async () => {
      resolve("manual");
      await Promise.resolve();
    });
    expect(screen.queryByRole("textbox", { name: "Diagnostics text" })).toBeNull();
  } finally {
    copy.mockRestore();
  }
});
