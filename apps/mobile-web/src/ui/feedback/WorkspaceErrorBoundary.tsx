import { Component, Suspense, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  featureName: string;
  onBack: () => void;
  recoveryMessage?: string;
  onFailure?: () => void;
}

interface State {
  failed: boolean;
}

export class WorkspaceErrorBoundary extends Component<Props, State> {
  public state: State = { failed: false };

  public static getDerivedStateFromError(): State {
    return { failed: true };
  }

  public componentDidCatch() {
    this.props.onFailure?.();
  }

  public render() {
    if (this.state.failed) {
      return (
        <section className="workspace-error" role="alert">
          <strong>{this.props.featureName} could not open</strong>
          <span>{this.props.recoveryMessage ?? "Return to the app and try again."}</span>
          <button type="button" onClick={this.props.onBack}>
            Back
          </button>
        </section>
      );
    }

    return (
      <Suspense
        fallback={<div className="workspace-loading">Opening {this.props.featureName}…</div>}
      >
        {this.props.children}
      </Suspense>
    );
  }
}
