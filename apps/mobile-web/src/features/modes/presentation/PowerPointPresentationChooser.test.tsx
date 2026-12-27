import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { PowerPointPresentationChooser } from "./PowerPointPresentationChooser";
function setup(overrides: Partial<ComponentProps<typeof PowerPointPresentationChooser>>) {
  const onLaunchSaved = vi.fn();
  render(
    <PowerPointPresentationChooser
      capability={{
        state: "unavailable",
        presentations: [],
        availablePresentations: [
          { presentationId: "saved", title: "Saved deck", fileName: "deck.pptx" },
        ],
      }}
      launchPending={false}
      refreshPending={false}
      appLaunchPending={false}
      onBack={vi.fn()}
      onSelectOpen={vi.fn()}
      onSelectionChange={vi.fn()}
      selection={{ kind: "saved", id: "saved" }}
      onLaunchSaved={onLaunchSaved}
      {...overrides}
    />,
  );
  return onLaunchSaved;
}
it("does not launch a saved deck while PowerPoint itself is still starting", () => {
  const launch = setup({ appLaunchPending: true });
  fireEvent.click(screen.getByRole("button", { name: "Open and present" }));
  expect(launch).not.toHaveBeenCalled();
});
it("disables a saved deck commit when its connection becomes unavailable", () => {
  const launch = setup({ enabled: false });
  fireEvent.click(screen.getByRole("button", { name: "Open and present" }));
  expect(launch).not.toHaveBeenCalled();
});

it("explains busy automation without reporting that PowerPoint is not running", () => {
  setup({ capability: { state: "busy", presentations: [] } });
  expect(screen.queryByText(/PowerPoint is not running/u)).toBeNull();
  expect(screen.getByText(/PowerPoint is busy/u)).toBeTruthy();
});

it("removes a launch failure belonging to a different deck", () => {
  setup({
    launchResult: {
      type: "presentation.powerpoint.launch.result",
      presentationId: "unrelated",
      operationId: "one",
      succeeded: false,
      message: "Previous deck unavailable.",
    },
  });
  expect(screen.queryByText("Previous deck unavailable.")).toBeNull();
  expect(screen.getByText(/PowerPoint is not running/u)).toBeTruthy();
});

it("shows a launch failure for the selected deck", () => {
  setup({
    launchResult: {
      type: "presentation.powerpoint.launch.result",
      presentationId: "saved",
      operationId: "one",
      succeeded: false,
      message: "This deck unavailable.",
    },
  });
  expect(screen.getByRole("alert").textContent).toContain("This deck unavailable.");
});

it("disables Refresh when the host does not provide discovery", () => {
  setup({});
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(true);
});
