import { Component, type ReactNode } from "react";
import { recordUnexpectedError } from "@/lib/diagnostics/error-diagnostics-recorder";

type Props = { onFail: () => void; children: ReactNode };

/**
 * Keeps a failure of version history (its code did not download, or it crashed) away from
 * the open document: history goes, the editor stays. The error is kept for diagnostics.
 */
export class VersionHistoryBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    void recordUnexpectedError(error, "render");
    this.props.onFail();
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
