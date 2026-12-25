import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../../foundation/settings/appSettings";
import { defaultTrackpadSettings } from "../../foundation/input/gestures";
import { defaultKeyboardSettings } from "../../foundation/settings/keyboardSettings";
import { defaultRemoteSettings } from "../../foundation/settings/remoteSettings";
import { SettingsDrawer } from "./SettingsDrawer";

const ToolIcon = () => null;

const baseProps = {
  activePc: null,
  appSettings: defaultAppSettings,
  keepDeviceScreenOn: false,
  setKeepDeviceScreenOn: vi.fn(),
  screenWakeLockSupported: true,
  protectSavedData: vi.fn(),
  storageProtection: "available" as const,
  diagnostics: "{}",
  deviceName: "Phone",
  disconnectActivePc: vi.fn(),
  forgetPc: vi.fn(),
  installApp: vi.fn(),
  installPrompt: null,
  isInstalled: false,
  isOpen: true,
  keyboardSettings: defaultKeyboardSettings,
  onClose: vi.fn(),
  onManualHostSubmit: vi.fn(),
  onOpenGestureDebug: vi.fn(),
  onPairingQrSelected: vi.fn(),
  onOpenThirdPartyNotices: vi.fn(),
  onOpenDiagnostics: vi.fn(),
  pairedPcs: [],
  pairingQrInputRef: { current: null },
  pairingScanMessage: "Scan.",
  presentationAvailable: true,
  refreshInstalledApp: vi.fn(),
  refreshMessage: "Reload from the PC if the home screen app looks stale.",
  renameDevice: vi.fn(),
  renamePc: vi.fn(),
  remoteSettings: defaultRemoteSettings,
  scanPairingQr: vi.fn(),
  selectPc: vi.fn(),
  theme: "air" as const,
  setTheme: vi.fn(),
  setThemeMode: vi.fn(),
  showGestureDebug: false,
  supportsRemoteLaunch: false,
  themeMode: "system" as const,
  toolOptions: [
    { id: "presentation" as const, label: "Presentation", Icon: ToolIcon },
    { id: "dictation" as const, label: "Dictation", Icon: ToolIcon },
    { id: "text-transfer" as const, label: "Send text to PC", Icon: ToolIcon },
    { id: "clipboard-read" as const, label: "Get text from PC", Icon: ToolIcon },
  ],
  trackpadSettings: defaultTrackpadSettings,
  updateAppSetting: vi.fn(),
  updateKeyboardSetting: vi.fn(),
  updateRemoteSetting: vi.fn(),
  updateTrackpadSetting: vi.fn(),
  usesLivePairingQr: false,
};

describe("Drawer tools", () => {
  it("clears the search and returns focus without closing the menu", () => {
    vi.stubGlobal("__APP_VERSION__", "test-version");
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    const onClose = vi.fn();
    render(<SettingsDrawer {...baseProps} onClose={onClose} />);
    const search = screen.getByRole("searchbox");
    const clear = () => screen.queryByRole("button", { name: "Clear tool search" });
    expect(clear()).toBeNull();
    fireEvent.change(search, { target: { value: "unknown tool" } });
    expect(screen.getByText(/No matching tools/)).toBeTruthy();
    fireEvent.click(clear()!);
    expect(search).toHaveProperty("value", "");
    expect(document.activeElement).toBe(search);
    expect(clear()).toBeNull();
    expect(screen.getByText("Gyro mouse")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps tour targets mounted across opening and restores favorite primary controls", () => {
    vi.stubGlobal("__APP_VERSION__", "test-version");
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    const toolOptions = [
      { id: "trackpad" as const, label: "Trackpad", Icon: ToolIcon },
      { id: "keyboard" as const, label: "Keyboard", Icon: ToolIcon },
      { id: "remote" as const, label: "Remote", Icon: ToolIcon },
    ];
    const drawer = (open: boolean) => (
      <SettingsDrawer {...baseProps} isOpen={open} toolOptions={toolOptions} />
    );
    const view = render(drawer(false));
    const target = view.container.querySelector('[data-introduction-target="keyboard"]');
    view.rerender(drawer(true));
    expect(target?.isConnected).toBe(true);
    for (const { label } of toolOptions) {
      fireEvent.click(screen.getByRole("button", { name: "Favorite " + label }));
    }
    view.unmount();
    render(drawer(true));
    for (const { label } of toolOptions) {
      expect(screen.getByRole("button", { name: "Favorite " + label, pressed: true })).toBeTruthy();
    }
    localStorage.clear();
  });

  it("finds tools by task and keeps favorites above other available tools after reopening", () => {
    vi.stubGlobal("__APP_VERSION__", "test-version");
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    const view = render(<SettingsDrawer {...baseProps} />);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "speech" } });
    expect(screen.queryByText("Gyro mouse")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Favorite Dictation" }));
    view.rerender(<SettingsDrawer {...baseProps} isOpen={false} />);
    view.rerender(<SettingsDrawer {...baseProps} />);
    expect(view.container.querySelector(".drawer-tool-list button")?.textContent).toBe("Dictation");
    fireEvent.click(screen.getByRole("button", { name: "Favorite Dictation", pressed: true }));
    expect(view.container.querySelector(".drawer-tool-list button")?.textContent).toBe(
      "Gyro mouse",
    );
    localStorage.clear();
  });

  it("stays visible and starts from its own Tools shortcut", () => {
    vi.stubGlobal("__APP_VERSION__", "test-version");
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    const onOpenGyroMouse = vi.fn();
    render(<SettingsDrawer {...baseProps} onOpenGyroMouse={onOpenGyroMouse} />);

    fireEvent.click(screen.getByRole("button", { name: "Gyro mouse" }));

    expect(onOpenGyroMouse).toHaveBeenCalledOnce();
  });
});

function createRect(top: number, bottom: number): DOMRect {
  return {
    bottom,
    height: bottom - top,
    left: 0,
    right: 360,
    top,
    width: 360,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

function arrangeClippedAppSection(targetBottom: number) {
  const drawer = screen
    .getByRole("dialog", { name: "Menu" })
    .querySelector<HTMLElement>(".settings-drawer-scroll-region")!;
  const summary = screen.getByText("App").closest("summary")!;
  const scrollBy = vi.fn();

  vi.spyOn(drawer, "getBoundingClientRect").mockReturnValue(createRect(0, 600));
  vi.spyOn(summary, "getBoundingClientRect").mockReturnValue(createRect(520, 568));
  vi.spyOn(HTMLSelectElement.prototype, "getBoundingClientRect").mockReturnValue(
    createRect(targetBottom - 58, targetBottom),
  );
  Object.defineProperty(drawer, "scrollBy", { configurable: true, value: scrollBy });

  return { scrollBy, summary };
}

function getRemoteSectionSummary(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-settings-section="remote"] > summary')!;
}

describe("SettingsDrawer", () => {
  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "test-version");
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vi.fn(() => true) });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("mounts only the active controls while keeping the QR picker available outside Menu", () => {
    const pairingQrInputRef = { current: null };
    const view = render(
      <SettingsDrawer {...baseProps} isOpen={false} pairingQrInputRef={pairingQrInputRef} />,
    );
    const picker = pairingQrInputRef.current;
    expect(picker).toBeInstanceOf(HTMLInputElement);
    const mounted = () =>
      Array.from(
        view.container.querySelectorAll(".settings-section-body"),
        (node) => node.closest("details")?.dataset.settingsSection,
      );
    expect(mounted()).toEqual(["connection"]);
    view.rerender(<SettingsDrawer {...baseProps} pairingQrInputRef={pairingQrInputRef} />);
    fireEvent.click(screen.getByText("Keyboard"));
    expect(mounted()).toEqual(["connection", "keyboard"]);
    fireEvent.click(screen.getByText("Trackpad"));
    expect(mounted()).toEqual(["connection", "trackpad"]);
    expect(pairingQrInputRef.current).toBe(picker);
  });

  it("groups settings into folded accordions by default", () => {
    render(<SettingsDrawer {...baseProps} />);

    expect(screen.getByText("Connection")).toBeTruthy();
    expect(screen.getByText("Trackpad")).toBeTruthy();
    expect(screen.getByText("Keyboard")).toBeTruthy();
    expect(screen.getByText("Split mode")).toBeTruthy();
    expect(getRemoteSectionSummary().textContent).toBe("Remote");
    expect(screen.getByText("Appearance")).toBeTruthy();
    expect(screen.getByText("App")).toBeTruthy();
    expect(Array.from(document.querySelectorAll("details")).every((details) => !details.open)).toBe(
      true,
    );
  });

  it("keeps Apps discoverable when control permission is blocked", () => {
    const onOpenApps = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        appsCapability={{
          enabled: true,
          permissionGranted: false,
          canUse: false,
          previewAvailable: false,
        }}
        onOpenApps={onOpenApps}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    expect(onOpenApps).toHaveBeenCalledOnce();
  });

  it("opens the notices inside the app", () => {
    render(<SettingsDrawer {...baseProps} />);

    expect(screen.getByRole("button", { name: "Third-party notices" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Third-party notices" }));
    expect(baseProps.onOpenThirdPartyNotices).toHaveBeenCalledOnce();
  });

  it("does not steal tool focus when a native close event arrives later", () => {
    const trigger = document.createElement("button");
    const tool = document.createElement("input");
    document.body.append(trigger, tool);
    trigger.focus();
    const view = render(<SettingsDrawer {...baseProps} onOpenDiagnostics={() => tool.focus()} />);
    const dialog = screen.getByRole("dialog", { name: "Menu" }) as HTMLDialogElement;
    dialog.close = () => {
      dialog.removeAttribute("open");
    };
    fireEvent.click(screen.getByRole("button", { name: "Diagnostics" }));
    fireEvent(dialog, new Event("close"));
    expect(document.activeElement).toBe(tool);
    view.unmount();
    trigger.remove();
    tool.remove();
  });

  it("does not close Menu for a nested dialog cancel event", () => {
    const onClose = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        pairedPcs={[{ customName: false, id: "pc", name: "PC", url: "http://127.0.0.1" }]}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByText("Connection"));
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    const child = screen.getByRole("dialog", { name: "Forget this PC?" });
    fireEvent(child, new Event("cancel", { bubbles: false, cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Menu" }).hasAttribute("open")).toBe(true);
  });

  it("ignores a queued native close event after the drawer has reopened", () => {
    const view = render(<SettingsDrawer {...baseProps} />);
    const dialog = screen.getByRole("dialog", { name: "Menu" }) as HTMLDialogElement;
    dialog.close = () => {
      dialog.removeAttribute("open");
    };
    view.rerender(<SettingsDrawer {...baseProps} isOpen={false} />);
    view.rerender(<SettingsDrawer {...baseProps} />);
    fireEvent.click(screen.getByText("Connection"));
    fireEvent(dialog, new Event("close"));
    expect(screen.getByText("Connection").closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(dialog);
  });

  it("owns modal focus and returns it after a user close", () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();

    render(<SettingsDrawer {...baseProps} onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(document.activeElement).toBe(dialog);
    expect(screen.getByRole("button", { name: "Close menu" }).tabIndex).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("does not report another close when its controlled owner closes it", () => {
    const onClose = vi.fn();
    const { rerender } = render(<SettingsDrawer {...baseProps} onClose={onClose} />);

    rerender(<SettingsDrawer {...baseProps} isOpen={false} onClose={onClose} />);

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("closes from the backdrop without treating blank drawer space as outside", () => {
    const onClose = vi.fn();
    render(<SettingsDrawer {...baseProps} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Menu" });
    const panel = dialog.querySelector(".settings-drawer-panel")!;
    const backdrop = dialog.querySelector<HTMLButtonElement>(".settings-drawer-light-dismiss")!;

    fireEvent.click(panel);
    expect(onClose).not.toHaveBeenCalled();

    expect(backdrop.tabIndex).toBe(-1);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("explains Standard Local without opening the webcam or changing favorites", () => {
    const onOpenPhoneWebcam = vi.fn();
    const pc = { id: "local", url: "http://pc.invalid", name: "PC", customName: false };
    const props = {
      ...baseProps,
      onOpenPhoneWebcam,
      phoneWebcamCapability: {
        enabled: true,
        permissionGranted: true,
        canUse: true,
        requiresRepair: false,
        microphoneAvailable: false,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFramesPerSecond: 30,
      },
    };
    const view = render(<SettingsDrawer {...props} activePc={pc} />);
    const info = screen.getByRole("button", { name: "Requirements for Phone webcam" });
    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(onOpenPhoneWebcam).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Favorite Phone webcam" })).toBeTruthy();
    view.rerender(
      <SettingsDrawer {...props} activePc={{ ...pc, transportMode: "secure-direct" }} />,
    );
    expect(screen.queryByRole("button", { name: "Requirements for Phone webcam" })).toBeNull();
  });

  it("closes the native drawer before opening a tool", () => {
    const onClose = vi.fn();
    const onOpenPhoneWebcam = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        onClose={onClose}
        onOpenPhoneWebcam={onOpenPhoneWebcam}
        phoneWebcamCapability={{
          enabled: true,
          permissionGranted: true,
          canUse: true,
          requiresRepair: false,
          microphoneAvailable: false,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFramesPerSecond: 30,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Phone webcam" }));

    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenPhoneWebcam).toHaveBeenCalledOnce();
  });

  it("hides Presentation and rejects a stale fourth-mode choice when unavailable", () => {
    render(
      <SettingsDrawer
        {...baseProps}
        appSettings={{ ...defaultAppSettings, fourthMode: "presentation" }}
        presentationAvailable={false}
      />,
    );

    expect(screen.queryByRole("button", { name: "Presentation" })).toBeNull();
    fireEvent.click(screen.getByText("App"));
    const fourthMode = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Fourth mode button",
    });
    expect(fourthMode.value).toBe("dictation");
    expect(within(fourthMode).queryByRole("option", { name: "Presentation" })).toBeNull();
  });

  it("keeps only one settings accordion open", () => {
    render(<SettingsDrawer {...baseProps} />);

    fireEvent.click(screen.getByText("Trackpad"));
    expect(screen.getByText("Trackpad").closest("details")?.open).toBe(true);

    fireEvent.click(screen.getByText("Keyboard"));
    expect(screen.getByText("Trackpad").closest("details")?.open).toBe(false);
    expect(screen.getByText("Keyboard").closest("details")?.open).toBe(true);
  });

  it("reveals a newly opened section after the preceding section collapses above the viewport", () => {
    render(<SettingsDrawer {...baseProps} />);
    fireEvent.click(screen.getByText("Connection"));

    const drawer = screen
      .getByRole("dialog", { name: "Menu" })
      .querySelector<HTMLElement>(".settings-drawer-scroll-region")!;
    const trackpadSummary = screen.getByText("Trackpad").closest("summary")!;
    const trackpadSection = trackpadSummary.closest("details")!;
    const scrollBy = vi.fn();
    vi.spyOn(drawer, "getBoundingClientRect").mockReturnValue(createRect(0, 600));
    vi.spyOn(trackpadSummary, "getBoundingClientRect").mockReturnValue(createRect(-120, -72));
    vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockReturnValue(
      createRect(-38, -10),
    );
    Object.defineProperty(drawer, "scrollBy", { configurable: true, value: scrollBy });
    trackpadSummary.focus();

    fireEvent.click(trackpadSummary);

    expect(screen.getByText("Connection").closest("details")?.open).toBe(false);
    expect(trackpadSection.open).toBe(true);
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: -136, behavior: "smooth" });
    expect(document.activeElement).toBe(trackpadSummary);
  });

  it("scrolls only enough to reveal the first control of a clipped section", () => {
    render(<SettingsDrawer {...baseProps} />);
    const { scrollBy, summary } = arrangeClippedAppSection(668);
    summary.focus();

    fireEvent.click(summary);

    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 84, behavior: "smooth" });
    expect(document.activeElement).toBe(summary);

    scrollBy.mockClear();
    fireEvent.click(summary);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("does not scroll when the opened section's first control is already visible", () => {
    render(<SettingsDrawer {...baseProps} />);
    const { scrollBy, summary } = arrangeClippedAppSection(570);

    fireEvent.click(summary);

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("avoids animated assisted scrolling when reduced motion is requested", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    render(<SettingsDrawer {...baseProps} />);
    const { scrollBy, summary } = arrangeClippedAppSection(668);

    fireEvent.click(summary);

    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 84, behavior: "auto" });
  });

  it("keeps all split controls in the dedicated split mode accordion", () => {
    render(<SettingsDrawer {...baseProps} />);

    const splitSection = screen.getByText("Split mode").closest("details") as HTMLElement;
    fireEvent.click(screen.getByText("Split mode"));
    fireEvent.click(within(splitSection).getByRole("button", { name: "About Split mode" }));

    expect(screen.getByRole("dialog", { name: "Split mode" })).toBeTruthy();
    expect(
      screen.getByText(
        "Shows the keyboard and trackpad side by side. It is intended mainly for landscape phones and tablets.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(within(splitSection).getByRole("checkbox", { name: "Enable split mode" })).toBeTruthy();

    const trackpadSection = screen.getByText("Trackpad").closest("details") as HTMLElement;
    fireEvent.click(screen.getByText("Trackpad"));
    expect(
      within(trackpadSection).queryByRole("checkbox", { name: "Enable split mode" }),
    ).toBeNull();

    const keyboardSection = screen.getByText("Keyboard").closest("details") as HTMLElement;
    fireEvent.click(screen.getByText("Keyboard"));
    expect(
      within(keyboardSection).queryByRole("checkbox", { name: "Enable split mode" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "About Show function keys" })).toBeNull();
  });

  it("updates the remote navigation ring setting", () => {
    const updateRemoteSetting = vi.fn();
    render(<SettingsDrawer {...baseProps} updateRemoteSetting={updateRemoteSetting} />);

    fireEvent.click(getRemoteSectionSummary());
    fireEvent.click(screen.getByRole("checkbox", { name: "Navigation ring" }));

    expect(updateRemoteSetting).toHaveBeenCalledExactlyOnceWith("navigationRing", false);
  });

  it("uses compact connection help with details in an info dialog", () => {
    const onClose = vi.fn();
    render(<SettingsDrawer {...baseProps} onClose={onClose} />);

    fireEvent.click(screen.getByText("Connection"));
    expect(screen.getByText("Copy redacted troubleshooting details.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "About Connection diagnostics" }));

    const dialog = screen.getByRole("dialog", { name: "Connection diagnostics" });
    const connectionSection = screen.getByText("Connection").closest("details");
    expect(dialog.textContent).toContain(
      "Pairing tokens, private reconnect keys, challenges, and proofs are not included.",
    );
    expect(dialog.classList.contains("info-dialog-detailed")).toBe(true);
    expect(connectionSection?.open).toBe(true);

    fireEvent.click(dialog, { clientX: -1, clientY: -1 });

    expect(screen.queryByRole("dialog", { name: "Connection diagnostics" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeTruthy();
    expect(connectionSection?.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not replace the active PC when manual pairing input is invalid", () => {
    const activePc = {
      customName: false,
      id: "http://pc.local:51395",
      name: "Current PC",
      url: "http://pc.local:51395",
    };
    const onManualHostSubmit = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        activePc={activePc}
        pairedPcs={[activePc]}
        onManualHostSubmit={onManualHostSubmit}
      />,
    );

    fireEvent.click(screen.getByText("Connection"));
    const input = screen.getByRole("textbox", { name: "Host or pairing link" });
    fireEvent.change(input, {
      target: { value: "http://pc-two.local:51395/pair?t=short&v=0.6.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect to PC" }));

    expect(onManualHostSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Active PC: Current PC")).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe(
      "http://pc-two.local:51395/pair?t=short&v=0.6.1",
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter the complete pairing link shown by Voltura Air on the PC.",
    );
  });

  it("blocks other connection attempts while reading a pairing photo", () => {
    const savedPc = {
      customName: false,
      id: "http://pc.local:51395",
      name: "Saved PC",
      url: "http://pc.local:51395",
    };
    const selectPc = vi.fn();
    const onManualHostSubmit = vi.fn();
    const view = render(
      <SettingsDrawer
        {...baseProps}
        activePc={null}
        isPairingQrReading
        pairedPcs={[savedPc]}
        selectPc={selectPc}
        onManualHostSubmit={onManualHostSubmit}
      />,
    );
    fireEvent.click(screen.getByText("Connection"));
    const savedConnect = screen.getByRole<HTMLButtonElement>("button", { name: "Connect" });
    const manualConnect = screen.getByRole<HTMLButtonElement>("button", { name: "Connect to PC" });
    expect(savedConnect.disabled).toBe(true);
    expect(manualConnect.disabled).toBe(true);
    fireEvent.click(savedConnect);
    fireEvent.change(screen.getByRole("textbox", { name: "Host or pairing link" }), {
      target: { value: savedPc.url },
    });
    fireEvent.submit(manualConnect.form!);
    expect(selectPc).not.toHaveBeenCalled();
    expect(onManualHostSubmit).not.toHaveBeenCalled();

    view.rerender(
      <SettingsDrawer
        {...baseProps}
        activePc={null}
        isPairingQrReading={false}
        pairedPcs={[savedPc]}
        selectPc={selectPc}
        onManualHostSubmit={onManualHostSubmit}
      />,
    );
    expect(savedConnect.disabled).toBe(false);
    expect(manualConnect.disabled).toBe(false);
  });

  it("updates grouped helper visibility settings", () => {
    const updateRemoteSetting = vi.fn();
    render(<SettingsDrawer {...baseProps} updateRemoteSetting={updateRemoteSetting} />);

    fireEvent.click(getRemoteSectionSummary());
    fireEvent.click(screen.getByRole("checkbox", { name: "Browser tabs and reload" }));

    expect(updateRemoteSetting).toHaveBeenCalledExactlyOnceWith("showBrowserHelpers", false);
  });

  it("updates split mode layout settings", () => {
    const updateTrackpadSetting = vi.fn();
    render(<SettingsDrawer {...baseProps} updateTrackpadSetting={updateTrackpadSetting} />);

    fireEvent.click(screen.getByText("Split mode"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable split mode" }));
    fireEvent.click(screen.getByRole("button", { name: "Left" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Show header in split mode" }));

    expect(updateTrackpadSetting).toHaveBeenNthCalledWith(1, "enableSplitMode", true);
    expect(updateTrackpadSetting).toHaveBeenNthCalledWith(2, "splitTrackpadPlacement", "left");
    expect(updateTrackpadSetting).toHaveBeenNthCalledWith(3, "splitShowStatusRow", false);
  });

  it("keeps the theme selection separate from color mode", () => {
    const setTheme = vi.fn();
    const setThemeMode = vi.fn();
    render(<SettingsDrawer {...baseProps} setTheme={setTheme} setThemeMode={setThemeMode} />);
    fireEvent.click(screen.getByText("Appearance"));
    fireEvent.click(screen.getByRole("button", { name: "Theme, Air" }));
    const picker = within(screen.getByRole("dialog", { name: "Theme" }));
    expect(picker.getByRole("button", { name: "Air", pressed: true })).toBeTruthy();
    expect(picker.getAllByRole("button", { pressed: false })).toHaveLength(10);
    fireEvent.click(picker.getByRole("button", { name: "Matrix" }));
    expect(setTheme).toHaveBeenCalledExactlyOnceWith("matrix");
    expect(setThemeMode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(setThemeMode).toHaveBeenCalledExactlyOnceWith("light");
  });

  it("sets the current device mode-button preference from Appearance", () => {
    const setHostShowModeButtons = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        setHostShowModeButtons={setHostShowModeButtons}
        showModeButtons
      />,
    );

    fireEvent.click(screen.getByText("Appearance"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Show mode buttons" }));

    expect(setHostShowModeButtons).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("sets the current device control-depth preference from Appearance", () => {
    const setHostControlDepth = vi.fn();
    render(
      <SettingsDrawer {...baseProps} controlDepth setHostControlDepth={setHostControlDepth} />,
    );

    fireEvent.click(screen.getByText("Appearance"));
    fireEvent.click(screen.getByRole("checkbox", { name: "3D effect on controls" }));

    expect(setHostControlDepth).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("applies a canonical per-device accent and can restore the PC default", async () => {
    const setHostAccentColor = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        accentColor="#5FC8B4"
        accentColorOverridden
        accentColorSupported
        setHostAccentColor={setHostAccentColor}
      />,
    );

    // Wait for both lazy modules explicitly instead of racing module loading
    // against a DOM-query timeout in the parallel full suite.
    await act(async () => {
      fireEvent.click(screen.getByText("Appearance"));
      await vi.dynamicImportSettled();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /#5FC8B4/u }));
      await vi.dynamicImportSettled();
    });
    const input = await screen.findByLabelText("Hex color");
    const colorSurface = await screen.findByRole("slider", { name: "Saturation and brightness" });
    const initialColorDescription = colorSurface.getAttribute("aria-valuetext");
    expect(initialColorDescription).toMatch(/^Saturation \d+%, brightness \d+%$/u);
    fireEvent.keyDown(colorSurface, { key: "ArrowLeft", shiftKey: true });
    expect(colorSurface.getAttribute("aria-valuetext")).not.toBe(initialColorDescription);
    fireEvent.change(input, { target: { value: "#FFCC00" } });
    fireEvent.submit(input.closest("form")!);
    expect(setHostAccentColor).toHaveBeenCalledWith("#FFCC00");

    fireEvent.click(screen.getByRole("button", { name: "Use PC default" }));
    expect(setHostAccentColor).toHaveBeenCalledWith(null);
  }, 10_000);

  it("updates haptic feedback when browser vibration is available", () => {
    const updateTrackpadSetting = vi.fn();
    render(<SettingsDrawer {...baseProps} updateTrackpadSetting={updateTrackpadSetting} />);

    fireEvent.click(screen.getByText("Trackpad"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Haptic feedback" }));

    expect(updateTrackpadSetting).toHaveBeenCalledExactlyOnceWith("hapticFeedback", true);
  });

  it("updates the remote mode setting", () => {
    const updateRemoteSetting = vi.fn();
    render(<SettingsDrawer {...baseProps} updateRemoteSetting={updateRemoteSetting} />);

    fireEvent.click(getRemoteSectionSummary());
    fireEvent.click(screen.getByRole("button", { name: "Kodi" }));

    expect(updateRemoteSetting).toHaveBeenCalledExactlyOnceWith("mode", "kodi");
  });

  it("shows launch action settings only when the host allows remote launch", () => {
    const { rerender } = render(<SettingsDrawer {...baseProps} />);

    fireEvent.click(getRemoteSectionSummary());
    expect(screen.queryByRole("checkbox", { name: "Open YouTube from Remote" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Start Kodi from Remote" })).toBeNull();

    rerender(<SettingsDrawer {...baseProps} supportsRemoteLaunch />);

    expect(screen.getByRole("checkbox", { name: "Open YouTube from Remote" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Start Kodi from Remote" })).toBeTruthy();
  });

  it("keeps View PC screen discoverable when its PC developer toggle is off", () => {
    const onOpenScreenView = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        onOpenScreenView={onOpenScreenView}
        screenViewCapability={{
          enabled: false,
          permissionGranted: true,
          canView: false,
          requiresRepair: false,
          encrypted: true,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFramesPerSecond: 30,
          systemAudio: { codec: "opus", sampleRate: 48_000, channels: 2 },
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View PC screen" }));
    expect(onOpenScreenView).toHaveBeenCalledOnce();
  });

  it("shows sound quality only for supporting hosts and sends overrides or PC default", () => {
    const setHostScreenSoundQuality = vi.fn();
    const { rerender } = render(<SettingsDrawer {...baseProps} />);

    expect(screen.queryByText("Screen viewing")).toBeNull();

    rerender(
      <SettingsDrawer
        {...baseProps}
        screenSoundQuality="high"
        screenSoundQualityOverridden={false}
        setHostScreenSoundQuality={setHostScreenSoundQuality}
      />,
    );
    fireEvent.click(screen.getByText("Screen viewing"));
    const selector = screen.getByRole<HTMLSelectElement>("combobox", { name: "Sound quality" });
    expect(selector.value).toBe("default");
    expect(screen.getByText(/Using PC default: High/)).toBeTruthy();

    fireEvent.change(selector, { target: { value: "low" } });
    fireEvent.change(selector, { target: { value: "default" } });

    expect(setHostScreenSoundQuality).toHaveBeenNthCalledWith(1, "low");
    expect(setHostScreenSoundQuality).toHaveBeenNthCalledWith(2, null);
  });

  it("updates local remote launch action settings", () => {
    const updateRemoteSetting = vi.fn();
    render(
      <SettingsDrawer
        {...baseProps}
        supportsRemoteLaunch
        updateRemoteSetting={updateRemoteSetting}
      />,
    );

    fireEvent.click(getRemoteSectionSummary());
    fireEvent.click(screen.getByRole("checkbox", { name: "Open YouTube from Remote" }));

    expect(updateRemoteSetting).toHaveBeenCalledExactlyOnceWith("openYoutube", false);
  });

  it("updates the app auto refresh setting", () => {
    const updateAppSetting = vi.fn();
    render(<SettingsDrawer {...baseProps} updateAppSetting={updateAppSetting} />);

    fireEvent.click(screen.getByText("App"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Auto refresh" }));

    expect(updateAppSetting).toHaveBeenCalledExactlyOnceWith("autoRefresh", false);
  });

  it("hides gesture debug unless the host enables it", () => {
    const { rerender } = render(<SettingsDrawer {...baseProps} />);

    fireEvent.click(screen.getByText("Trackpad"));
    expect(screen.queryByRole("button", { name: "Open gesture debug" })).toBeNull();

    rerender(<SettingsDrawer {...baseProps} showGestureDebug />);
    expect(screen.getByRole("button", { name: "Open gesture debug" })).toBeTruthy();
  });
});
