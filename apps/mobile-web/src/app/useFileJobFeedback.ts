import { useEffect, useState } from "react";
import {
  isTerminalJob,
  subscribeFileManagerResults,
} from "../foundation/connection/fileManagerResultBus";
import type { AppToastMessage } from "../ui/feedback/AppToast";

export function useFileJobFeedback(
  pcId: string | undefined,
  notify: (message: AppToastMessage) => void,
) {
  const [badge, setBadge] = useState({ pcId, count: 0 });
  if (badge.pcId !== pcId) {
    setBadge({ pcId, count: 0 });
  }
  useEffect(() => {
    if (!pcId) {
      return;
    }
    // The host sends a complete, bounded snapshot. Keep only the previous active IDs.
    let active = new Set<string>();
    return subscribeFileManagerResults((result) => {
      if (result.type !== "file.jobs.status") {
        return;
      }
      const next = new Set<string>();
      for (const job of result.jobs) {
        if (!isTerminalJob(job.state)) {
          next.add(job.jobId);
        } else if (active.has(job.jobId)) {
          if (job.state === "completed") {
            notify({ tone: "success", message: `${job.operation} completed on the PC.` });
          } else if (job.state === "failed" || job.state === "interrupted") {
            notify({ tone: "error", message: job.message ?? `${job.operation} did not complete.` });
          }
        }
      }
      if (next.size !== active.size) {
        setBadge({ pcId, count: next.size });
      }
      active = next;
    });
  }, [pcId, notify]);
  return badge.count;
}
