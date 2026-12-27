import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  saveTextSnippets,
  textSnippetsKey,
  type SavedTextSnippet,
} from "../../../foundation/settings/textSnippets";
import { SavedTextSnippets } from "./SavedTextSnippets";
import { useSnippetReorder } from "./useSnippetReorder";

const initial = [
  { id: "a", name: "Alpha", text: "First" },
  { id: "b", name: "Beta", text: "Second" },
];
function Harness({
  mode = "text-transfer-mode",
  onLoad,
}: { mode?: string; onLoad?: (id: string) => void } = {}) {
  const [snippets, setSnippets] = useState<SavedTextSnippet[]>(initial);
  const reorder = useSnippetReorder({ clientId: "reorder-regression", snippets, setSnippets });
  return (
    <div className={mode}>
      <ul className="saved-snippets">
        {snippets.map((snippet) => (
          <li
            key={snippet.id}
            data-snippet-id={snippet.id}
            onTouchStart={(event) => reorder.startSnippetLongPress(event, snippet)}
            onTouchMove={reorder.moveSnippet}
            onTouchEnd={reorder.finishSnippetDrag}
            onTouchCancel={reorder.cancelSnippetDrag}
            onClickCapture={reorder.suppressSnippetClick}
          >
            <button onClick={() => onLoad?.(snippet.id)}>{snippet.name}</button>
          </li>
        ))}
      </ul>
      <button
        onClick={() =>
          setSnippets((current) =>
            current.map((snippet) => ({ ...snippet, name: `${snippet.name} updated` })),
          )
        }
      >
        Rename while dragging
      </button>
      <button
        onClick={() =>
          setSnippets((current) => [...current, { id: "c", name: "Gamma", text: "Third" }])
        }
      >
        Add while dragging
      </button>
      <button
        onClick={() => setSnippets((current) => current.filter((snippet) => snippet.id !== "b"))}
      >
        Delete while dragging
      </button>
      <output>{reorder.draggingSnippetId ?? "idle"}</output>
    </div>
  );
}
const touch = (id = 1) => ({ identifier: id, clientX: 20, clientY: 100 });
function setup() {
  vi.useFakeTimers();
  render(<Harness />);
  const card = screen.getByRole("button", { name: "Alpha" }).closest("li")!;
  fireEvent.touchStart(card, { touches: [touch()] });
  return card;
}
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.restoreAllMocks();
});
it("cancels a pending long press when a second finger starts", () => {
  const card = setup();
  fireEvent.touchStart(card, { touches: [touch(), touch(2)] });
  act(() => {
    vi.advanceTimersByTime(500);
  });
  expect(screen.getByText("idle")).toBeTruthy();
});
it("does not leave an orphaned timer after a replacement touch start", () => {
  const card = setup();
  fireEvent.touchStart(card, { touches: [touch(2)] });
  fireEvent.touchEnd(card, { changedTouches: [touch()], touches: [] });
  act(() => {
    vi.advanceTimersByTime(500);
  });
  expect(screen.getByText("idle")).toBeTruthy();
});
it.each(["end", "cancel"])("ignores an unrelated finger's %s event", (kind) => {
  const card = setup();
  act(() => {
    vi.advanceTimersByTime(500);
  });
  if (kind === "end") {
    fireEvent.touchEnd(card, { changedTouches: [touch(2)], touches: [touch()] });
  } else {
    fireEvent.touchCancel(card, { changedTouches: [touch(2)], touches: [touch()] });
  }
  expect(screen.getByText("a")).toBeTruthy();
});
it.each(["hidden", "blur", "pagehide"])("cancels an active reorder after %s", (kind) => {
  setup();
  act(() => {
    vi.advanceTimersByTime(500);
  });
  if (kind === "hidden") {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));
  } else {
    fireEvent(window, new Event(kind));
  }
  expect(screen.getByText("idle")).toBeTruthy();
});
it("cancels a drag when its tracked finger disappears from movement", () => {
  const card = setup();
  act(() => {
    vi.advanceTimersByTime(500);
  });
  fireEvent.touchMove(card, { touches: [touch(2)] });
  expect(screen.getByText("idle")).toBeTruthy();
});

it.each(["Rename", "Add", "Delete"])(
  "preserves a concurrent %s when canceling an active reorder",
  (kind) => {
    const card = setup();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.click(screen.getByRole("button", { name: `${kind} while dragging` }));
    fireEvent.touchCancel(card, { changedTouches: [touch()] });
    if (kind === "Rename") {
      expect(screen.getByRole("button", { name: "Alpha updated" })).toBeTruthy();
    }
    if (kind === "Add") {
      expect(screen.getByRole("button", { name: "Gamma" })).toBeTruthy();
    }
    if (kind === "Delete") {
      expect(screen.queryByRole("button", { name: "Beta" })).toBeNull();
    }
    expect(screen.getByText("idle")).toBeTruthy();
  },
);

it("scrolls the Get text workspace when its snippets pane has no scroll of its own", () => {
  vi.useFakeTimers();
  render(<Harness mode="clipboard-read-mode" />);
  const card = screen.getByRole("button", { name: "Alpha" }).closest("li")!;
  const workspace = card.closest<HTMLElement>(".clipboard-read-mode")!;
  workspace.scrollTop = 20;
  fireEvent.touchStart(card, { touches: [touch()] });
  fireEvent.touchMove(card, { touches: [{ ...touch(), clientY: 70 }] });
  expect(workspace.scrollTop).toBe(50);
});

it("ignores a drop target from another snippet list", () => {
  vi.useFakeTimers();
  render(
    <>
      <Harness />
      <ul className="saved-snippets">
        <li data-snippet-id="b">Unrelated list</li>
      </ul>
    </>,
  );
  const card = screen.getByRole("button", { name: "Alpha" }).closest("li")!;
  const pane = card.closest("ul")!;
  vi.spyOn(pane.lastElementChild!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 120, 100, 60),
  );
  const elementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => screen.getByText("Unrelated list"),
  });
  try {
    fireEvent.touchStart(card, { touches: [touch()] });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    fireEvent.touchMove(card, { touches: [{ ...touch(), clientY: 130 }] });
    expect(pane.firstElementChild).toBe(card);
  } finally {
    if (elementFromPoint) {
      Object.defineProperty(document, "elementFromPoint", elementFromPoint);
    } else {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  }
});

it("suppresses a delayed touch click while allowing keyboard or assistive activation", () => {
  vi.useFakeTimers();
  const onLoad = vi.fn();
  render(<Harness onLoad={onLoad} />);
  const button = screen.getByRole("button", { name: "Alpha" });
  const card = button.closest("li")!;
  fireEvent.touchStart(card, { touches: [touch()] });
  fireEvent.touchMove(card, { touches: [{ ...touch(), clientY: 70 }] });
  fireEvent.touchEnd(card, { changedTouches: [touch()] });
  fireEvent.click(button, { detail: 1 });
  expect(onLoad).not.toHaveBeenCalled();
  fireEvent.click(button, { detail: 0 });
  expect(onLoad).toHaveBeenCalledExactlyOnceWith("a");
});

it("cancels a snippet long press when the user collapses its list", () => {
  vi.useFakeTimers();
  const clientId = "collapse-reorder-regression";
  saveTextSnippets(clientId, initial);
  try {
    render(
      <SavedTextSnippets clientId={clientId} draft="" initiallyOpen onLoadSnippet={vi.fn()} />,
    );
    const card = screen.getByRole("button", { name: "Alpha" }).closest("li")!;
    const details = card.closest("details")!;
    fireEvent.touchStart(card, { touches: [touch()] });
    details.open = false;
    fireEvent(details, new Event("toggle"));
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(card.classList.contains("snippet-dragging")).toBe(false);
  } finally {
    localStorage.removeItem(textSnippetsKey(clientId));
  }
});

it("lets a fresh tap load a snippet immediately after scrolling", () => {
  vi.useFakeTimers();
  const onLoad = vi.fn();
  render(<Harness onLoad={onLoad} />);
  const button = screen.getByRole("button", { name: "Alpha" });
  fireEvent.touchStart(button, { touches: [touch()] });
  fireEvent.touchMove(button, { touches: [{ ...touch(), clientY: 70 }] });
  fireEvent.touchEnd(button, { changedTouches: [touch()] });
  fireEvent.touchStart(button, { touches: [touch(2)] });
  fireEvent.touchEnd(button, { changedTouches: [touch(2)] });
  fireEvent.click(button, { detail: 1 });
  expect(onLoad).toHaveBeenCalledOnce();
});

it("warns when a snippet can only be kept in this tab and clears the warning after a successful save", () => {
  const clientId = "quota-snippets";
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  try {
    const view = render(
      <SavedTextSnippets
        clientId={clientId}
        draft="content"
        initiallyOpen
        onLoadSnippet={vi.fn()}
      />,
    );
    const save = (name: string) => {
      fireEvent.change(screen.getByLabelText("Snippet name"), { target: { value: name } });
      fireEvent.click(screen.getByRole("button", { name: "Save current text" }));
    };
    save("One");
    expect(screen.getByRole("alert").textContent).toMatch(/reload/);
    view.unmount();
    render(
      <SavedTextSnippets
        clientId={clientId}
        draft="second"
        initiallyOpen
        onLoadSnippet={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    save("Two");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(localStorage.getItem(textSnippetsKey(clientId))).toContain("One");
  } finally {
    setItem.mockRestore();
    saveTextSnippets(clientId, []);
    localStorage.removeItem(textSnippetsKey(clientId));
  }
});

it("cancels snippet replacement when the source changes during confirmation", () => {
  const clientId = "update-snippets";
  saveTextSnippets(clientId, initial);
  try {
    const view = render(
      <SavedTextSnippets clientId={clientId} draft="Draft" initiallyOpen onLoadSnippet={vi.fn()} />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Update" })[0]!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    view.rerender(
      <SavedTextSnippets
        clientId={clientId}
        draft="New PC read"
        initiallyOpen
        onLoadSnippet={vi.fn()}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem(textSnippetsKey(clientId))).toBe(JSON.stringify(initial));
  } finally {
    localStorage.removeItem(textSnippetsKey(clientId));
  }
});
