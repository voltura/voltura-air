import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRefreshBlocked } from "../../../foundation/pwa/refreshActivity";
import { RemoteMode } from "./RemoteMode";
import { renderRemote } from "./remoteModeTestUtils";

const powerCapabilities = {
  lock: true,
  blackoutDisplay: true,
  displayOff: true,
  screenSaver: true,
  screenSaverAvailable: true,
  signOut: true,
  restart: true,
  shutdown: true,
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
function openAddress(onUrlOpen = vi.fn<() => string | null>(() => "op-1")) {
  const view = renderRemote({ onUrlOpen });
  fireEvent.click(button("Fn"));
  fireEvent.click(button("Open URL"));
  const field = screen.getByLabelText<HTMLInputElement>("Web address");
  fireEvent.change(field, { target: { value: "example.com" } });
  return { view, field };
}
const success = {
  type: "url.open.result",
  operationId: "op-1",
  succeeded: true,
  message: "Opened.",
} as const;

describe("Remote session and dialog lifetime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Element.prototype, "setPointerCapture").mockReturnValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("retires queued pointer taps and held repeats on a paired session replacement", () => {
    const view = renderRemote();
    const pad = button("Mini trackpad");
    fireEvent.pointerDown(pad, { pointerId: 1, button: 0 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    fireEvent.pointerDown(button("Volume up"), { pointerId: 2, button: 0 });
    view.rerender(<RemoteMode {...view} sessionKey={2} />);
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(view.onPointerButtonClick).not.toHaveBeenCalled();
    expect(view.sendSpecial).toHaveBeenCalledOnce();
  });

  it("cancels a power confirmation hold on a paired session replacement", () => {
    const view = renderRemote({ powerCapabilities });
    fireEvent.click(button("Power"));
    fireEvent.click(button(/Restart PC/));
    fireEvent.keyDown(button(/Hold to restart/), { key: "Enter" });
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    view.rerender(<RemoteMode {...view} sessionKey={2} />);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(view.onPowerAction).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not reopen Power after host controls disappear and return", () => {
    const view = renderRemote({ powerCapabilities });
    fireEvent.click(button("Power"));
    view.rerender(<RemoteMode {...view} powerCapabilities={null} />);
    view.rerender(<RemoteMode {...view} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button("Power").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps keyboard focus in Power through the confirmation and back to the chosen row", () => {
    renderRemote({ powerCapabilities });
    fireEvent.click(button("Power"));
    const action = button(/Restart PC/);
    action.focus();
    fireEvent.click(action);
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(button(/Restart PC/));
  });

  it("lets a short switcher press finish if pointer capture throws", () => {
    const view = renderRemote();
    const target = button("Switch app");
    vi.spyOn(target, "setPointerCapture").mockImplementation(() => {
      throw new DOMException("Retired", "NotFoundError");
    });
    fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(target, { pointerId: 1 });
    expect(view.sendSpecial).toHaveBeenCalledExactlyOnceWith("Tab", ["Alt"]);
  });

  it("ends an uncaptured switcher press on pointer leave", () => {
    const view = renderRemote();
    const target = button("Switch app");
    vi.spyOn(target, "hasPointerCapture").mockReturnValue(false);
    fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
    fireEvent.pointerLeave(target, { pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(view.sendSpecial).not.toHaveBeenCalled();
  });

  it("accepts keyboard activation after a cancelled switcher touch", () => {
    const view = renderRemote();
    const target = button("Switch app");
    fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
    fireEvent.pointerCancel(target, { pointerId: 1 });
    fireEvent.click(target, { detail: 0 });
    expect(view.sendSpecial).toHaveBeenCalledExactlyOnceWith("Tab", ["Alt"]);
  });

  it("cancels the switcher when Main hides its controls", () => {
    const view = renderRemote();
    fireEvent.click(button("Fn"));
    const target = button("Switch app");
    fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    fireEvent.click(button("Main"));
    fireEvent.pointerUp(target, { pointerId: 1 });
    expect(view.sendSpecial).toHaveBeenLastCalledWith("Escape");
    expect(view.sendSpecial).not.toHaveBeenCalledWith("Enter");
  });

  it("does not send Enter when Windows switcher activation was refused", () => {
    const sendSpecial = vi.fn().mockReturnValueOnce(false);
    renderRemote({ sendSpecial });
    const target = button("Switch app");
    fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    fireEvent.pointerUp(target, { pointerId: 1 });
    expect(sendSpecial).toHaveBeenCalledExactlyOnceWith("Tab", ["Control", "Alt"]);
    expect(screen.queryByText("Slide left or right to choose")).toBeNull();
  });

  it("abandons an old switcher without sending Escape or Enter into the replacement PC", () => {
    const view = renderRemote();
    const target = button("Switch app");
    fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    view.rerender(<RemoteMode {...view} sessionKey={2} />);
    fireEvent.pointerUp(target, { pointerId: 1 });
    expect(view.sendSpecial).toHaveBeenCalledExactlyOnceWith("Tab", ["Control", "Alt"]);
    expect(screen.queryByText("Slide left or right to choose")).toBeNull();
  });

  it("keeps a failed URL draft but does not reopen a dismissed surface on reconnect", () => {
    const { view } = openAddress();
    view.rerender(<RemoteMode {...view} isConnected={false} />);
    view.rerender(<RemoteMode {...view} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button("Open URL"));
    expect(screen.getByLabelText<HTMLInputElement>("Web address").value).toBe("example.com");
  });

  it("does not offer the previous PC's URL draft to the next PC", () => {
    const { view } = openAddress();
    view.rerender(<RemoteMode {...view} pcId="second" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button("Open URL"));
    expect(screen.getByLabelText<HTMLInputElement>("Web address").value).toBe("");
  });

  it.each([true, false])(
    "does not associate a URL response with edits, changed while waiting %s",
    (pending) => {
      const { view, field } = openAddress();
      fireEvent.click(button("Open"));
      view.rerender(
        <RemoteMode {...view} pendingUrlOpen={pending} urlOpenResult={pending ? null : success} />,
      );
      fireEvent.change(field, { target: { value: "another.example.com" } });
      view.rerender(<RemoteMode {...view} urlOpenResult={success} />);
      expect(screen.queryByText("Opened.")).toBeNull();
      expect(field.value).toBe("another.example.com");
    },
  );

  it("reports a refused address submission and allows retry", () => {
    const request = vi.fn<() => string | null>().mockReturnValueOnce(null).mockReturnValue("op-2");
    const { field } = openAddress(request);
    fireEvent.click(button("Open"));
    expect(screen.getByRole("alert").textContent).toMatch(/could not send/i);
    expect(field.value).toBe("example.com");
    fireEvent.click(button("Retry"));
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("releases the refresh hold on success even after the toast expires", () => {
    const { view } = openAddress();
    fireEvent.click(button("Open"));
    view.rerender(<RemoteMode {...view} urlOpenResult={success} />);
    expect(appRefreshBlocked()).toBe(false);
    view.rerender(<RemoteMode {...view} />);
    expect(appRefreshBlocked()).toBe(false);
  });

  it("holds automatic refresh while a web address is being edited and releases on Clear", () => {
    const { view } = openAddress();
    expect(appRefreshBlocked()).toBe(true);
    fireEvent.click(button("Clear"));
    expect(appRefreshBlocked()).toBe(false);
    view.unmount();
  });
});
