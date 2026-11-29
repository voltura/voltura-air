import { useEffect, useRef, useState } from "react";
import { Camera, Image } from "lucide-react";
import { createQrDecoderSession } from "../../foundation/pairing/qrCode";
import { ModalDialog } from "../../ui/overlays/ModalDialog";

const liveFrameIntervalMs = 250;
const liveFrameMaximumDimension = 640;
const cameraFrameTimeoutMs = 5000;

interface PairingQrScannerDialogProps {
  attemptId: number | null;
  onAccept: (attemptId: number, scannedText: string) => boolean;
  onFallback: (attemptId: number, message: string, openPhoto: boolean) => void;
}

export function PairingQrScannerDialog({
  attemptId,
  onAccept,
  onFallback,
}: PairingQrScannerDialogProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onAcceptRef = useRef(onAccept);
  const onFallbackRef = useRef(onFallback);
  const releaseAttemptRef = useRef<() => void>(() => undefined);
  const [cameraReady, setCameraReady] = useState(false);
  const [status, setStatus] = useState("Waiting for camera permission…");
  const [previousAttemptId, setPreviousAttemptId] = useState(attemptId);
  if (previousAttemptId !== attemptId) {
    setPreviousAttemptId(attemptId);
    setCameraReady(false);
    setStatus("Waiting for camera permission…");
  }

  useEffect(() => {
    onAcceptRef.current = onAccept;
    onFallbackRef.current = onFallback;
  }, [onAccept, onFallback]);

  useEffect(() => {
    if (attemptId === null) {
      return;
    }

    let active = true;
    let finished = false;
    let timer = 0;
    let frameTimeout: number | undefined;
    let videoFrameRequest: number | undefined;
    let frameGeneration = 0;
    let lastFrameProgress: number | undefined;
    let hasPresentedFrame = false;
    let stream: MediaStream | null = null;
    let videoTrack: MediaStreamTrack | null = null;
    let decoder: ReturnType<typeof createQrDecoderSession> | null = null;
    let preview: HTMLVideoElement | null = null;
    let context: CanvasRenderingContext2D | null = null;
    const canvas = document.createElement("canvas");

    const release = () => {
      if (!active) {
        return;
      }
      active = false;
      document.removeEventListener("visibilitychange", leaveForeground);
      window.removeEventListener("pagehide", pageHide);
      window.clearTimeout(timer);
      window.clearTimeout(frameTimeout);
      videoTrack?.removeEventListener("ended", cameraEnded);
      videoTrack?.removeEventListener("mute", cameraMuted);
      videoTrack = null;
      decoder?.dispose();
      decoder = null;
      stream?.getTracks().forEach((track) => {
        track.stop();
      });
      stream = null;
      if (preview) {
        if (videoFrameRequest !== undefined) {
          preview.cancelVideoFrameCallback(videoFrameRequest);
        }
        preview.srcObject = null;
        preview = null;
      }
    };
    releaseAttemptRef.current = release;
    const fallback = (message: string) => {
      if (!active || finished) {
        return;
      }
      finished = true;
      release();
      onFallbackRef.current(attemptId, message, false);
    };
    const scheduleFrame = (delay = liveFrameIntervalMs) => {
      watchForFrame();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const video = preview;
        if (!video || videoTrack?.muted) {
          if (video) {
            scheduleFrame(100);
          }
          return;
        }
        if (
          typeof video.requestVideoFrameCallback === "function" &&
          typeof video.cancelVideoFrameCallback === "function"
        ) {
          videoFrameRequest = video.requestVideoFrameCallback(() => {
            videoFrameRequest = undefined;
            void decodeFrame(video, true);
          });
        } else {
          void decodeFrame(video, false);
        }
      }, delay);
    };
    const watchForFrame = () => {
      if (frameTimeout !== undefined) {
        return;
      }
      frameTimeout = window.setTimeout(() => {
        fallback(
          hasPresentedFrame
            ? "The camera stopped producing frames. Take a photo of the QR code instead."
            : "The camera preview did not become ready. Take a photo of the QR code instead.",
        );
      }, cameraFrameTimeoutMs);
    };
    const decodeFrame = async (video: HTMLVideoElement, presented: boolean) => {
      if (!active || finished || !decoder) {
        return;
      }
      if (
        videoTrack?.muted ||
        video.paused ||
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
        video.videoWidth <= 0 ||
        video.videoHeight <= 0
      ) {
        setCameraReady(false);
        scheduleFrame(100);
        return;
      }
      if (!presented) {
        // Older browsers lack frame callbacks. Prefer frame count over the playback clock.
        const quality = video.getVideoPlaybackQuality?.();
        const hasFrameCount = quality && quality.totalVideoFrames > 0;
        const progress = hasFrameCount
          ? quality.totalVideoFrames - quality.droppedVideoFrames
          : video.currentTime;
        if (
          !Number.isFinite(progress) ||
          (hasFrameCount && progress <= 0) ||
          progress === lastFrameProgress
        ) {
          scheduleFrame(100);
          return;
        }
        lastFrameProgress = progress;
      }
      hasPresentedFrame = true;
      setCameraReady(true);
      window.clearTimeout(frameTimeout);
      frameTimeout = undefined;
      const generation = frameGeneration;

      const sourceDimension = Math.min(video.videoWidth, video.videoHeight);
      const targetDimension = Math.min(sourceDimension, liveFrameMaximumDimension);
      const sourceX = Math.floor((video.videoWidth - sourceDimension) / 2);
      const sourceY = Math.floor((video.videoHeight - sourceDimension) / 2);
      if (canvas.width !== targetDimension || canvas.height !== targetDimension) {
        canvas.width = targetDimension;
        canvas.height = targetDimension;
      }
      try {
        context ??= canvas.getContext("2d", { alpha: false, willReadFrequently: true });
        if (!context) {
          fallback("Live QR scanning is unavailable. Take a photo of the QR code instead.");
          return;
        }
        context.drawImage(
          video,
          sourceX,
          sourceY,
          sourceDimension,
          sourceDimension,
          0,
          0,
          targetDimension,
          targetDimension,
        );
        const scannedText = await decoder.decode(
          context.getImageData(0, 0, targetDimension, targetDimension),
          { transferPixels: true },
        );
        if (!active || finished) {
          return;
        }
        if (scannedText && generation === frameGeneration) {
          if (onAcceptRef.current(attemptId, scannedText)) {
            finished = true;
            release();
            return;
          }
          setStatus(
            "That is not a Voltura Air pairing code. Point the camera at the QR code shown on the PC.",
          );
        }
        scheduleFrame();
      } catch {
        if (active && !finished) {
          fallback("Live QR scanning stopped. Take a photo of the QR code instead.");
        }
      }
    };
    const leaveForeground = () => {
      if (document.visibilityState === "hidden") {
        fallback(
          "Camera scanning stopped when Voltura Air left the foreground. Take a photo of the QR code instead.",
        );
      }
    };
    const pageHide = () => {
      fallback(
        "Camera scanning stopped when Voltura Air left the foreground. Take a photo of the QR code instead.",
      );
    };
    const cameraEnded = () => {
      fallback("The camera stopped. Take a photo of the QR code instead.");
    };
    const cameraMuted = () => {
      frameGeneration += 1;
      setCameraReady(false);
      watchForFrame();
    };

    document.addEventListener("visibilitychange", leaveForeground);
    window.addEventListener("pagehide", pageHide);
    const requestCamera = async () => {
      // Let React retire a superseded effect before requesting an uncancellable camera stream.
      await Promise.resolve();
      if (!active) {
        return null;
      }
      if (document.visibilityState === "hidden") {
        pageHide();
        return null;
      }
      return navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      });
    };
    void requestCamera()
      .then((candidate) => {
        if (!candidate) {
          return;
        }
        if (!active || finished) {
          candidate.getTracks().forEach((track) => {
            track.stop();
          });
          return;
        }

        stream = candidate;
        videoTrack = candidate.getVideoTracks()[0] ?? null;
        if (!videoTrack || videoTrack.readyState === "ended") {
          fallback("No camera is available. Take a photo of the QR code instead.");
          return;
        }
        videoTrack.addEventListener("ended", cameraEnded);
        videoTrack.addEventListener("mute", cameraMuted);
        try {
          decoder = createQrDecoderSession();
        } catch {
          fallback("Live QR scanning is unavailable. Take a photo of the QR code instead.");
          return;
        }

        const video = videoRef.current;
        if (!video) {
          fallback("Live QR scanning is unavailable. Take a photo of the QR code instead.");
          return;
        }
        preview = video;
        video.srcObject = candidate;
        watchForFrame();
        setStatus("Point the camera at the QR code shown on the PC.");
        void video
          .play()
          .then(() => {
            if (!active || finished) {
              return;
            }
            scheduleFrame(0);
          })
          .catch(() => {
            fallback("The camera preview could not start. Take a photo of the QR code instead.");
          });
      })
      .catch(() => {
        if (active && !finished) {
          fallback("Camera access was not allowed. Take a photo of the QR code instead.");
        }
      });

    return () => {
      release();
      if (releaseAttemptRef.current === release) {
        releaseAttemptRef.current = () => undefined;
      }
    };
  }, [attemptId]);

  const usePhoto = () => {
    if (attemptId !== null) {
      releaseAttemptRef.current();
      onFallbackRef.current(attemptId, "Take a clear photo of the QR code shown on the PC.", true);
    }
  };
  const cancel = () => {
    if (attemptId !== null) {
      releaseAttemptRef.current();
      onFallbackRef.current(
        attemptId,
        "Live scanning was cancelled. Take a photo of the QR code instead.",
        false,
      );
    }
  };

  return (
    <ModalDialog
      actions={
        <>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
          <button className="pairing-qr-photo-action" type="button" onClick={usePhoto}>
            <Image aria-hidden="true" />
            <span>Take photo instead</span>
          </button>
        </>
      }
      actionsClassName="pairing-qr-scanner-actions"
      className="pairing-qr-scanner-dialog"
      dismissLabel="Cancel"
      isOpen={attemptId !== null}
      landscapeSize="wide"
      onClose={cancel}
      title="Scan pairing QR code"
    >
      <div className="pairing-qr-scanner">
        <div className="pairing-qr-preview">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            aria-label="Camera view for pairing QR code"
          />
          <div className="pairing-qr-guide" aria-hidden="true" />
          {!cameraReady && (
            <div className="pairing-qr-waiting" aria-hidden="true">
              <Camera />
            </div>
          )}
        </div>
        <p role="status">{status}</p>
      </div>
    </ModalDialog>
  );
}

export default PairingQrScannerDialog;
