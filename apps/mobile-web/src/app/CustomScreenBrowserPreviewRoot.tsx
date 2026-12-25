import { lazy } from "react";
import { WorkspaceErrorBoundary } from "../ui/feedback/WorkspaceErrorBoundary";
import { useAppTheme } from "./useAppTheme";

const CustomScreenBrowserPreview = lazy(() =>
  import("../features/custom-screens").then((module) => ({
    default: module.CustomScreenBrowserPreview,
  })),
);

const validScreenId = /^[A-Za-z0-9._-]{1,64}$/;

interface PreviewOptions {
  controlDepth: boolean;
  screenId: string;
}

export function readCustomScreenPreview(url: string): PreviewOptions | null {
  try {
    const params = new URL(url).searchParams;
    const screenId = params.get("customScreenPreview");
    return screenId !== null && validScreenId.test(screenId)
      ? { screenId, controlDepth: params.get("controlDepth") === "true" }
      : null;
  } catch {
    return null;
  }
}

export function CustomScreenBrowserPreviewRoot({ controlDepth, screenId }: PreviewOptions) {
  useAppTheme();
  return (
    <WorkspaceErrorBoundary
      featureName="Custom screen preview"
      onBack={() => window.location.assign("/")}
    >
      <CustomScreenBrowserPreview controlDepth={controlDepth} screenId={screenId} />
    </WorkspaceErrorBoundary>
  );
}
