import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { publishFileManagerResult } from "../foundation/connection/fileManagerResultBus";
import type { FileJobSnapshot } from "../foundation/protocol/messages";
import { useFileJobFeedback } from "./useFileJobFeedback";

function status(state: FileJobSnapshot["state"], jobId = "one") {
  const job: FileJobSnapshot = {
    jobId,
    operation: "copy",
    state,
    queuePosition: 0,
    itemsCompleted: 0,
    itemsTotal: 1,
    bytesCompleted: 0,
    bytesTotal: 10,
    canPause: false,
    canResume: false,
    canCancel: false,
  };
  act(() => publishFileManagerResult({ type: "file.jobs.status", jobs: [job] }));
}
describe("file job feedback", () => {
  it("tracks only the current PC and the last snapshot", () => {
    const notify = vi.fn();
    const hook = renderHook((id: string) => useFileJobFeedback(id, notify), { initialProps: "a" });
    status("running");
    expect(hook.result.current).toBe(1);
    hook.rerender("b");
    expect(hook.result.current).toBe(0);
    status("completed");
    status("running");
    status("queued", "two");
    status("failed");
    expect(notify).not.toHaveBeenCalled();
    status("running");
    status("completed");
    status("completed");
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      tone: "success",
      message: "copy completed on the PC.",
    });
    expect(hook.result.current).toBe(0);
    hook.unmount();
    status("running");
    status("failed");
    expect(notify).toHaveBeenCalledOnce();
  });
  it("shows a failure once and never treats cancellation as success", () => {
    const notify = vi.fn();
    renderHook(() => useFileJobFeedback("pc", notify));
    status("running");
    status("canceled");
    status("running");
    status("interrupted");
    status("interrupted");
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      tone: "error",
      message: "copy did not complete.",
    });
  });
});
