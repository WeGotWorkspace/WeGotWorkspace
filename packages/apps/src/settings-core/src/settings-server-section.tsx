import type { ReactNode } from "react";
import { Button } from "@/button/src/button";
import { LoadingSpinner } from "@/loading-spinner/src/loading-spinner";
import type { ServerSettingsPhase } from "@/lib/server-settings-load";
import { FieldLabelRow } from "@/ui/field-label-row";
import "./settings-server-section.css";

/**
 * The body of a settings section stored on the server, by load phase. While loading, the
 * section's switch row is drawn with a spinner where the switch goes, so nothing shifts when it
 * arrives. Offline and error say so; error offers a retry. Ready renders `children`.
 */
export function SettingsServerSectionBody({
  phase,
  ready,
  retry,
  labels,
  children,
}: {
  phase: ServerSettingsPhase;
  /** False while ready but without settings (treated as an error). */
  ready: boolean;
  retry: () => void;
  labels: {
    switch: string;
    hint: string;
    loading: string;
    offline: string;
    loadError: string;
    retry: string;
  };
  children: ReactNode;
}) {
  if (phase === "loading") {
    return (
      <FieldLabelRow layout="inline" label={labels.switch} description={labels.hint}>
        <span
          className="settings-server-section__pending"
          role="status"
          aria-label={labels.loading}
        >
          <LoadingSpinner size="sm" />
        </span>
      </FieldLabelRow>
    );
  }
  if (phase === "offline") {
    return (
      <p className="settings-server-section__status" role="status">
        {labels.offline}
      </p>
    );
  }
  if (phase === "error" || !ready) {
    return (
      <div className="settings-server-section__error" role="alert">
        <p className="settings-server-section__status">{labels.loadError}</p>
        <Button type="button" variant="outline" size="sm" label={labels.retry} onClick={retry} />
      </div>
    );
  }
  return children;
}
