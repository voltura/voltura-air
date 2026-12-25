import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CustomScreenVolumeSlider } from "./CustomScreenVolumeSlider";

it("keeps the confirmed PC volume when the command transport refuses a change", () => {
  const send = vi.fn(() => false);
  render(
    <CustomScreenVolumeSlider
      audioState={{ type: "audio.state", volume: 50, muted: true }}
      enabled
      name="Volume"
      reason={null}
      send={send}
      state="paired"
    />,
  );
  fireEvent.change(screen.getByRole("slider"), { target: { value: "80" } });
  expect(send).toHaveBeenCalledWith({
    type: "audio.volume.set",
    inputContext: "custom-screens",
    volume: 80,
  });
  expect(screen.getByText("50%")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Unmute PC" })).toBeTruthy();
});

it("does not resurrect an optimistic volume after the first host state is cleared", () => {
  const props = {
    audioState: null,
    enabled: true,
    name: "Volume",
    reason: null,
    send: vi.fn(),
    state: "paired" as const,
  };
  const view = render(<CustomScreenVolumeSlider {...props} />);
  fireEvent.change(screen.getByRole("slider"), { target: { value: "80" } });
  view.rerender(
    <CustomScreenVolumeSlider
      {...props}
      audioState={{ type: "audio.state", volume: 70, muted: false }}
    />,
  );
  view.rerender(<CustomScreenVolumeSlider {...props} />);
  expect(screen.getByText("50%")).toBeTruthy();
});

it.each(["disconnect", "revoked"])(
  "retires an unacknowledged optimistic volume after %s",
  (reason) => {
    const audioState = { type: "audio.state" as const, volume: 50, muted: false };
    const props = {
      audioState,
      enabled: true,
      name: "Volume",
      reason: null,
      send: vi.fn(),
      state: "paired" as const,
    };
    const view = render(<CustomScreenVolumeSlider {...props} />);
    fireEvent.change(screen.getByRole("slider"), { target: { value: "80" } });
    expect(screen.getByText("80%")).toBeTruthy();
    view.rerender(
      <CustomScreenVolumeSlider
        {...props}
        enabled={reason !== "revoked"}
        state={reason === "disconnect" ? "connecting" : "paired"}
      />,
    );
    view.rerender(<CustomScreenVolumeSlider {...props} />);
    expect(screen.getByText("50%")).toBeTruthy();
  },
);
