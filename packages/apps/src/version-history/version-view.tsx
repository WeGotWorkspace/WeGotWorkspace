import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { FormatBar } from "@/format-bar/src/format-bar";
import { cn } from "@/lib/utils";
import { SegmentedControl } from "@/segmented-control/src/segmented-control";
import type { VersionHistoryController } from "./use-version-history";
import type { VersionRow } from "./version-history-list";
import { VersionRowMenu } from "./version-history-row";
import { versionHistoryLabels as L } from "./version-history-labels";
import { VersionTextBody, type VersionBodyProps } from "./version-view-bodies";
import "./version-view.css";

export type VersionCompare = "now" | "previous";

export type VersionViewProps = {
  history: VersionHistoryController;
  row: VersionRow;
  /**
   * The body for this file type (Docs: the Markdown editor, Sheets: the grid), with the
   * differences marked. Unset: plain text with line numbers and a line diff.
   */
  renderBody?: (texts: VersionBodyProps) => ReactNode;
  /**
   * The body puts the bar in its own format bar slot, with this class (Docs:
   * `text-editor-format-bar`, Sheets: `format-bar--top`), so the bar has the format bar's
   * place and height and the page does not move. Unset: the bar sits above the body.
   */
  toolbarClassName?: string;
  onCopy: (row: VersionRow) => void;
  onName: (row: VersionRow) => void;
  onRestore: (row: VersionRow) => void;
  /** Restore is not possible here, with the reason shown under it. */
  restoreDisabledReason?: string | null;
  /** Phone: the view is full screen, with a back arrow to the list. */
  onBack?: () => void;
};

type Texts =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      id: string;
      newer: string;
      older: string | null;
      selected: "newer" | "older";
    };

/**
 * A version shown read-only in place of the document (spec § UI behaviour, Viewing a
 * version): a bar with "Compare with Now | Previous", Copy text,
 * Name version and Restore; the body marks the differences.
 */
export function VersionView({
  history,
  row,
  renderBody,
  toolbarClassName,
  onCopy,
  onName,
  onRestore,
  restoreDisabledReason = null,
  onBack,
}: VersionViewProps) {
  const [compare, setCompare] = useState<VersionCompare>("now");
  const [texts, setTexts] = useState<Texts>({ status: "loading" });
  const { previousId, readText, readNow } = history;
  const versionId = row.version.versionId;
  const mode: VersionCompare = previousId === null ? "now" : compare;

  useEffect(() => {
    let live = true;
    // The shown texts stay until the next ones arrive: no blank frame between versions.
    const load = async () => {
      const own = await readText(versionId);
      if (own === null) return null;
      if (mode === "previous") {
        const before = previousId ? await readText(previousId) : null;
        return { newer: own, older: before, selected: "newer" as const };
      }
      const now = await readNow();
      return now === null
        ? { newer: own, older: null, selected: "newer" as const }
        : { newer: now, older: own, selected: "older" as const };
    };
    load().then(
      (result) => {
        if (!result) console.warn("[versions] version text unavailable", versionId);
        if (!live) return;
        setTexts(
          result ? { status: "ready", id: `${versionId}:${mode}`, ...result } : { status: "error" },
        );
      },
      (error: unknown) => {
        console.warn("[versions] version could not be shown", error);
        if (live) setTexts({ status: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, [mode, previousId, readNow, readText, versionId]);

  const restoreAction = (
    <span className="version-view__restore">
      <Button
        size="md"
        variant="primary"
        disabled={restoreDisabledReason !== null}
        onClick={() => onRestore(row)}
      >
        {onBack ? L.restoreThis : L.restore}
      </Button>
      {restoreDisabledReason ? (
        <span className="version-view__muted">{restoreDisabledReason}</span>
      ) : null}
    </span>
  );

  // One bar for every file type: the suite format pill, in the host's format bar slot.
  const bar = (
    <FormatBar
      label={L.title}
      size="md"
      className={cn("version-view__toolbar", toolbarClassName ?? "format-bar--top")}
      end={
        <>
          {/* The same ⋮ as the version's row. */}
          <VersionRowMenu
            size="md"
            items={[
              { label: L.copyText, onClick: () => onCopy(row) },
              { label: L.nameVersion, disabled: history.data.offline, onClick: () => onName(row) },
            ]}
          />
          {onBack ? null : restoreAction}
        </>
      }
    >
      {onBack ? (
        <IconButton
          label={L.back}
          icon={<ArrowLeft className="size-4" aria-hidden />}
          size="md"
          variant="ghost"
          onClick={onBack}
        />
      ) : null}
      <span className="version-view__compare">
        <span className="version-view__compare-label" aria-hidden>
          {L.compareWith}
        </span>
        <SegmentedControl<VersionCompare>
          value={mode}
          onChange={setCompare}
          disabled={previousId === null}
          size="md"
          aria-label={L.compareWith}
          options={[
            { value: "now", label: L.compareNow },
            { value: "previous", label: L.comparePrevious },
          ]}
        />
      </span>
    </FormatBar>
  );

  const body =
    texts.status === "loading" ? null : texts.status === "error" ? (
      <p className="version-view__note">{L.versionUnreadable}</p>
    ) : renderBody ? (
      renderBody(toolbarClassName ? { ...texts, toolbar: bar } : texts)
    ) : (
      <VersionTextBody newer={texts.newer} older={texts.older} />
    );

  return (
    <div className="version-view" data-phone={onBack ? "" : undefined}>
      {toolbarClassName ? null : <div className="version-view__chrome">{bar}</div>}
      <div className="version-view__body">{body}</div>
      {/* Phone: "Restore this version" is the full-width action at the bottom. */}
      {onBack ? <div className="version-view__footer">{restoreAction}</div> : null}
    </div>
  );
}
