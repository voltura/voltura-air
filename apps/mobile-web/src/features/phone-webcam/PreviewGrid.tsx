import { useLayoutEffect, useRef, type RefObject } from "react";

// Draw over the contained image, excluding letterboxing. Nothing is composited
// onto the track shared with the sender.
export function PreviewGrid({ video }: { video: RefObject<HTMLVideoElement | null> }) {
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = video.current;
    const overlay = grid.current;
    if (!target || !overlay) {
      return;
    }
    const fit = () => {
      const { videoWidth, videoHeight, clientWidth, clientHeight } = target;
      overlay.hidden = !videoWidth || !videoHeight || !target.srcObject;
      if (overlay.hidden) {
        return;
      }
      const scale = Math.min(clientWidth / videoWidth, clientHeight / videoHeight);
      overlay.style.width = `${videoWidth * scale}px`;
      overlay.style.height = `${videoHeight * scale}px`;
    };
    fit();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    observer?.observe(target);
    target.addEventListener("resize", fit);
    target.addEventListener("emptied", fit);
    window.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      target.removeEventListener("resize", fit);
      target.removeEventListener("emptied", fit);
      window.removeEventListener("resize", fit);
    };
  }, [video]);
  return <div ref={grid} className="phone-webcam-grid" aria-hidden="true" />;
}
