import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, it, vi, expect } from "vitest";
import { copyTextToClipboard } from "../../../foundation/diagnostics/mobileDiagnostics";
import type { ClipboardGetResultMessage } from "../../../foundation/protocol/messages";
import { ClipboardReadMode } from "./ClipboardReadMode";
const deviceClipboardWrite = vi.hoisted(() => vi.fn());
vi.mock("../../../foundation/diagnostics/mobileDiagnostics", () => ({
  canCopyTextToClipboard: () => true,
  copyTextToClipboard: vi.fn(),
}));
vi.mock("../../../foundation/platform/deviceClipboard", () => ({
  canWriteDeferredTextToDeviceClipboard: () => true,
  writeDeferredTextToDeviceClipboard: (value: Promise<Blob>) =>
    value.then(
      (blob) => {
        deviceClipboardWrite(blob);
        return { status: "copied" };
      },
      () => ({ status: "failed" }),
    ),
}));
const successfulDeviceRead = (): Promise<ClipboardGetResultMessage> =>
  Promise.resolve({
    type: "clipboard.get.result",
    operationId: "device-copy",
    succeeded: true,
    message: "Read",
    text: "Fresh PC text",
  });
beforeEach(() => vi.clearAllMocks());
it.each(["unmount", "selection", "Select All", "text"])(
  "does not restore stale selected-copy UI after %s",
  async (reason) => {
    let complete!: (value: "copied") => void;
    vi.mocked(copyTextToClipboard).mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const feedback = vi.fn();
    const props = {
      clientId: "client",
      permission: true,
      pending: false,
      result: null,
      text: "Original text",
      onCancelGetTextForDevice: vi.fn(),
      onCopyFeedback: feedback,
      onGetText: vi.fn(),
      onGetTextForDevice: successfulDeviceRead,
      onLoadSnippet: vi.fn(),
      onTextChange: vi.fn(),
    };
    const view = render(<ClipboardReadMode {...props} />);
    const input = screen.getByLabelText<HTMLTextAreaElement>("Text from PC");
    input.setSelectionRange(0, 8);
    fireEvent.select(input);
    fireEvent.click(screen.getByRole("button", { name: "Copy selected text" }));
    if (reason === "unmount") {
      view.unmount();
    } else if (reason === "text") {
      view.rerender(<ClipboardReadMode {...props} text="New" />);
    } else if (reason === "Select All") {
      fireEvent.click(screen.getByRole("button", { name: "Select All" }));
    } else {
      input.setSelectionRange(9, 13);
      fireEvent.select(input);
    }
    await act(async () => {
      await Promise.resolve(complete("copied"));
    });
    expect(feedback).not.toHaveBeenCalled();
    if (reason === "selection") {
      expect(input.selectionStart).toBe(9);
    } else if (reason === "Select All") {
      expect(input.selectionEnd).toBe("Original text".length);
    }
  },
);

it("keeps a pending direct device copy through a callback identity change", async () => {
  let complete!: (value: ClipboardGetResultMessage) => void;
  const pending = new Promise<ClipboardGetResultMessage>((resolve) => {
    complete = resolve;
  });
  const cancel = vi.fn();
  const replacementCancel = vi.fn();
  const feedback = vi.fn();
  const props = {
    clientId: "client",
    permission: true,
    pending: false,
    result: null,
    text: "",
    onCancelGetTextForDevice: cancel,
    onCopyFeedback: feedback,
    onGetText: vi.fn(),
    onGetTextForDevice: () => pending,
    onLoadSnippet: vi.fn(),
    onTextChange: vi.fn(),
  };
  const view = render(<ClipboardReadMode {...props} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Get PC clipboard text into this device's clipboard" }),
  );
  view.rerender(<ClipboardReadMode {...props} onCancelGetTextForDevice={replacementCancel} />);
  expect(cancel).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.resolve(
      complete({
        type: "clipboard.get.result",
        operationId: "pending",
        succeeded: true,
        message: "Ready",
        text: "Text",
      }),
    );
  });
  await waitFor(() => expect(feedback).toHaveBeenCalled());
  view.unmount();
  expect(replacementCancel).toHaveBeenCalledOnce();
});

it.each(["identity", "permission"])(
  "cancels the pending direct write when %s changes",
  async (reason) => {
    let complete!: (value: ClipboardGetResultMessage) => void;
    const pending = new Promise<ClipboardGetResultMessage>((resolve) => {
      complete = resolve;
    });
    const cancel = vi.fn();
    const feedback = vi.fn();
    const props = {
      clientId: "client",
      permission: true,
      pending: false,
      result: null,
      text: "",
      onCancelGetTextForDevice: cancel,
      onCopyFeedback: feedback,
      onGetText: vi.fn(),
      onGetTextForDevice: () => pending,
      onLoadSnippet: vi.fn(),
      onTextChange: vi.fn(),
    };
    const view = render(<ClipboardReadMode {...props} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Get PC clipboard text into this device's clipboard" }),
    );
    view.rerender(
      <ClipboardReadMode
        {...props}
        clientId={reason === "identity" ? "new-client" : props.clientId}
        permission={reason !== "permission"}
      />,
    );
    const ready = await successfulDeviceRead();
    await act(async () => {
      complete(ready);
      await pending;
    });

    expect(cancel).toHaveBeenCalledOnce();
    expect(deviceClipboardWrite).not.toHaveBeenCalled();
    expect(feedback).not.toHaveBeenCalled();
  },
);

it.each(["replacement text", "client identity"])(
  "discards the selection after %s changes, even when the original text returns",
  (change) => {
    const props = {
      clientId: "client",
      permission: true,
      pending: false,
      result: null,
      text: "Original text",
      onCancelGetTextForDevice: vi.fn(),
      onCopyFeedback: vi.fn(),
      onGetText: vi.fn(),
      onGetTextForDevice: successfulDeviceRead,
      onLoadSnippet: vi.fn(),
      onTextChange: vi.fn(),
    };
    const view = render(<ClipboardReadMode {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Select All" }));
    expect(screen.getByRole("button", { name: "Cut" })).toHaveProperty("disabled", false);
    view.rerender(
      change === "replacement text" ? (
        <ClipboardReadMode {...props} text="Replacement" />
      ) : (
        <ClipboardReadMode {...props} clientId="another-client" />
      ),
    );
    view.rerender(<ClipboardReadMode {...props} />);
    expect(screen.getByRole("button", { name: "Cut" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Copy selected text" })).toHaveProperty(
      "disabled",
      true,
    );
  },
);

it("does not refocus the clipboard or change its caret after a cut was superseded", async () => {
  const props = {
    clientId: "client",
    permission: true,
    pending: false,
    result: null,
    text: "Original text",
    onCancelGetTextForDevice: vi.fn(),
    onCopyFeedback: vi.fn(),
    onGetText: vi.fn(),
    onGetTextForDevice: successfulDeviceRead,
    onLoadSnippet: vi.fn(),
    onTextChange: vi.fn(),
  };
  const view = render(<ClipboardReadMode {...props} />);
  const input = screen.getByLabelText<HTMLTextAreaElement>("Text from PC");
  input.setSelectionRange(2, 8);
  fireEvent.select(input);
  fireEvent.click(screen.getByRole("button", { name: "Cut" }));
  expect(props.onTextChange).toHaveBeenCalledExactlyOnceWith("Or text");
  view.rerender(<ClipboardReadMode {...props} text="Replacement" />);
  const otherControl = screen.getByRole("button", { name: "Show snippets" });
  otherControl.focus();
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  expect(document.activeElement).toBe(otherControl);
  expect(input.selectionEnd).toBe("Replacement".length);
});

it("restores focus when the error closes without stealing a later focus change", async () => {
  render(
    <ClipboardReadMode
      clientId="client"
      permission
      pending={false}
      result={{
        type: "clipboard.get.result",
        operationId: "failed",
        succeeded: false,
        code: "VAIR-CLIPBOARD-NO-TEXT",
        message: "The clipboard has no text.",
      }}
      text=""
      onCancelGetTextForDevice={vi.fn()}
      onCopyFeedback={vi.fn()}
      onGetText={vi.fn()}
      onGetTextForDevice={successfulDeviceRead}
      onLoadSnippet={vi.fn()}
      onTextChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Get PC clipboard text into this box" }),
  );
  const next = screen.getByRole("button", { name: "Show snippets" });
  next.focus();
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  expect(document.activeElement).toBe(next);
});

it("retires an outstanding direct device copy on pagehide", async () => {
  let resolve!: (value: ClipboardGetResultMessage) => void;
  const promise = new Promise<ClipboardGetResultMessage>((done) => {
    resolve = done;
  });
  const onCopyFeedback = vi.fn();
  const cancel = vi.fn();
  render(
    <ClipboardReadMode
      clientId="owner"
      permission
      pending={false}
      result={null}
      text=""
      onCancelGetTextForDevice={cancel}
      onCopyFeedback={onCopyFeedback}
      onGetText={vi.fn()}
      onGetTextForDevice={() => promise}
      onLoadSnippet={vi.fn()}
      onTextChange={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Get PC clipboard text into this device's clipboard" }),
  );
  window.dispatchEvent(new Event("pagehide"));
  await act(async () => {
    resolve(await successfulDeviceRead());
    await promise;
  });
  expect(deviceClipboardWrite).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
  expect(onCopyFeedback).not.toHaveBeenCalled();
});

it("does not steal focus from another control after copying selected text", async () => {
  let resolve!: (value: "copied") => void;
  const promise = new Promise<"copied">((done) => {
    resolve = done;
  });
  vi.mocked(copyTextToClipboard).mockReturnValueOnce(promise);
  render(
    <ClipboardReadMode
      clientId="owner"
      permission
      pending={false}
      result={null}
      text="Text"
      onCancelGetTextForDevice={vi.fn()}
      onCopyFeedback={vi.fn()}
      onGetText={vi.fn()}
      onGetTextForDevice={successfulDeviceRead}
      onLoadSnippet={vi.fn()}
      onTextChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Select All" }));
  fireEvent.click(screen.getByRole("button", { name: "Copy selected text" }));
  const other = screen.getByRole("button", { name: "Show snippets" });
  other.focus();
  await act(async () => {
    resolve("copied");
    await promise;
  });
  expect(document.activeElement).toBe(other);
});
