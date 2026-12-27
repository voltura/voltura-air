import { lazy, Suspense, useState, type ComponentProps } from "react";
import { WorkspaceErrorBoundary } from "../../ui/feedback/WorkspaceErrorBoundary";
import { DictationMode } from "./dictation/DictationMode";
import { KeyboardMode } from "./keyboard/KeyboardMode";
import { TrackpadMode } from "./trackpad/TrackpadMode";
import type { AppTab as Tab } from "./modeTypes";

const PresentationMode = lazy(() =>
  import("./presentation/PresentationMode").then((module) => ({
    default: module.PresentationMode,
  })),
);

const RemoteMode = lazy(() =>
  import("./remote/RemoteMode").then((module) => ({ default: module.RemoteMode })),
);

const TextTransferMode = lazy(() =>
  import("./text-transfer/TextTransferMode").then((module) => ({
    default: module.TextTransferMode,
  })),
);

const ClipboardReadMode = lazy(() =>
  import("./clipboard-read/ClipboardReadMode").then((module) => ({
    default: module.ClipboardReadMode,
  })),
);

const GestureDebugMode = lazy(() =>
  import("./gesture-debug/GestureDebugMode").then((module) => ({
    default: module.GestureDebugMode,
  })),
);

interface AppModeContentProps {
  connectionEpoch: number;
  tab: Tab;
  onBackToTrackpad: () => void;
  shouldShowSplitMode: boolean;
  supportsGestureDebug: boolean;
  trackpadMode: ComponentProps<typeof TrackpadMode>;
  keyboardMode: ComponentProps<typeof KeyboardMode>;
  presentationMode: Omit<ComponentProps<typeof PresentationMode>, "renderTrackpad">;
  remoteMode: ComponentProps<typeof RemoteMode>;
  dictationMode: ComponentProps<typeof DictationMode>;
  textTransferMode: ComponentProps<typeof TextTransferMode>;
  clipboardReadMode: ComponentProps<typeof ClipboardReadMode>;
  gestureDebugMode: ComponentProps<typeof GestureDebugMode>;
}

export function AppModeContent({
  connectionEpoch,
  tab,
  onBackToTrackpad,
  shouldShowSplitMode,
  supportsGestureDebug,
  trackpadMode,
  keyboardMode,
  presentationMode,
  remoteMode,
  dictationMode,
  textTransferMode,
  clipboardReadMode,
  gestureDebugMode,
}: AppModeContentProps) {
  const [isLiveTypingInfoOpen, setIsLiveTypingInfoOpen] = useState(false);
  const trackpad = <TrackpadMode key={connectionEpoch} {...trackpadMode} />;
  const keyboard = (
    <KeyboardMode
      {...keyboardMode}
      liveTypingInfoOpen={isLiveTypingInfoOpen}
      onLiveTypingInfoOpenChange={setIsLiveTypingInfoOpen}
    />
  );

  if (tab === "trackpad" || tab === "keyboard") {
    if (!shouldShowSplitMode) {
      return tab === "trackpad" ? trackpad : keyboard;
    }
    return (
      <div
        className={`split-mode-shell split-trackpad-${trackpadMode.trackpadSettings.splitTrackpadPlacement}`}
      >
        <div className="split-keyboard-pane" aria-label="Split keyboard panel">
          {keyboard}
        </div>
        <div className="split-trackpad-pane" aria-label="Split trackpad panel">
          {trackpad}
        </div>
      </div>
    );
  }

  if (tab === "remote") {
    return (
      <WorkspaceErrorBoundary key="remote" featureName="Remote" onBack={onBackToTrackpad}>
        <Suspense
          fallback={
            <div className="workspace-loading" role="status">
              Opening Remote…
            </div>
          }
        >
          <RemoteMode {...remoteMode} />
        </Suspense>
      </WorkspaceErrorBoundary>
    );
  }

  if (tab === "presentation") {
    return (
      <WorkspaceErrorBoundary
        key="presentation"
        featureName="Presentation"
        onBack={onBackToTrackpad}
      >
        <PresentationMode
          {...presentationMode}
          renderTrackpad={({ isFullscreen, onToggleFullscreen }) => (
            <TrackpadMode
              key={connectionEpoch}
              {...trackpadMode}
              audioState={null}
              compactModeSelector={undefined}
              isExpanded={isFullscreen}
              onToggleExpanded={onToggleFullscreen}
              showRestoredMouseButtons={false}
              supportsVolumeControl={false}
            />
          )}
        />
      </WorkspaceErrorBoundary>
    );
  }

  if (tab === "dictation") {
    return <DictationMode {...dictationMode} />;
  }

  if (tab === "text-transfer") {
    return (
      <WorkspaceErrorBoundary
        key="text-transfer"
        featureName="Send text to PC"
        onBack={onBackToTrackpad}
        recoveryMessage="Go back to Trackpad. To reopen the editor, use Refresh app in Settings."
      >
        <TextTransferMode {...textTransferMode} />
      </WorkspaceErrorBoundary>
    );
  }

  if (tab === "clipboard-read") {
    return (
      <WorkspaceErrorBoundary
        key="clipboard-read"
        featureName="Get text from PC"
        onBack={onBackToTrackpad}
      >
        <ClipboardReadMode {...clipboardReadMode} />
      </WorkspaceErrorBoundary>
    );
  }

  return supportsGestureDebug ? (
    <WorkspaceErrorBoundary key="debug" featureName="Gesture debug" onBack={onBackToTrackpad}>
      <GestureDebugMode {...gestureDebugMode} />
    </WorkspaceErrorBoundary>
  ) : null;
}
