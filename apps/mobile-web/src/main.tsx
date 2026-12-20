import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import {
  CustomScreenBrowserPreviewRoot,
  readCustomScreenPreview,
} from "./app/CustomScreenBrowserPreviewRoot";
import { recoverFromChunkLoadError } from "./foundation/pwa/freshAppRefresh";
import { getDisplayMode } from "./foundation/platform/clientEnvironment";
import "./styles.css";

if (import.meta.env.PROD) {
  window.addEventListener("vite:preloadError", (event) => {
    void recoverFromChunkLoadError(event, {
      showUpdateNotice: import.meta.env.BASE_URL === "/air/app/",
    });
  });
}

document.documentElement.dataset.displayMode = getDisplayMode();
const preview = readCustomScreenPreview(window.location.href);
const screenViewPreview =
  import.meta.env.DEV && new URL(window.location.href).searchParams.get("screenPreview") === "1";
const fileManagerPreview =
  import.meta.env.DEV && new URL(window.location.href).searchParams.get("filesPreview") === "1";
const ScreenViewBrowserPreviewRoot = import.meta.env.DEV
  ? lazy(() => import("./app/ScreenViewBrowserPreviewRoot"))
  : () => null;
const FileManagerBrowserPreviewRoot = import.meta.env.DEV
  ? lazy(() =>
      import("./app/FileManagerBrowserPreviewRoot").then((module) => ({
        default: module.FileManagerBrowserPreviewRoot,
      })),
    )
  : () => null;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {fileManagerPreview ? (
      <Suspense fallback={null}>
        <FileManagerBrowserPreviewRoot />
      </Suspense>
    ) : screenViewPreview ? (
      <Suspense fallback={null}>
        <ScreenViewBrowserPreviewRoot />
      </Suspense>
    ) : preview === null ? (
      <App />
    ) : (
      <CustomScreenBrowserPreviewRoot {...preview} />
    )}
  </StrictMode>,
);

if (
  !fileManagerPreview &&
  !screenViewPreview &&
  preview === null &&
  "serviceWorker" in navigator
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js?build=${encodeURIComponent(__WEB_BUILD_ID__)}`, {
        scope: import.meta.env.BASE_URL,
      })
      .catch(() => {
        // The app still works without offline caching.
      });
  });
}
