import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, EllipsisVertical } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { SegmentedControl } from "@/segmented-control/src/segmented-control";
import type { VersionHistoryController } from "./use-version-history";
import type { VersionRow } from "./version-history-list";
import { versionHistoryLabels as L, versionWhen } from "./version-history-labels";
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
  | { status: "ready"; newer: string; older: string | null };

/**
 * A version shown read-only in place of the document (spec § UI behaviour, Viewing a
 * version): a bar with who and when, "Compare with now | with previous", Copy text,
 * Name version and Restore; the body marks the differences.
 */
export function VersionView({
  history,
  row,
  renderBody,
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
    setTexts({ status: "loading" });
    const load = async () => {
      const own = await readText(versionId);
      if (own === null) return null;
      if (mode === "previous") {
        const before = previousId ? await readText(previousId) : null;
        return { newer: own, older: before };
      }
      const now = await readNow();
      return now === null ? { newer: own, older: null } : { newer: now, older: own };
    };
    load().then(
      (result) => {
        if (!result) console.warn("[versions] version text unavailable", versionId);
        if (live) setTexts(result ? { status: "ready", ...result } : { status: "error" });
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

  const body =
    texts.status === "loading" ? null : texts.status === "error" ? (
      <p className="version-view__note">{L.versionUnreadable}</p>
    ) : renderBody ? (
      // Keyed: a new comparison is a new body (an editor is built for its texts).
      <Fragment key={`${versionId}:${mode}`}>
        {renderBody({ newer: texts.newer, older: texts.older })}
      </Fragment>
    ) : (
      <VersionTextBody newer={texts.newer} older={texts.older} />
    );

  const restoreAction = (
    <span className="version-view__restore">
      <Button
        size="sm"
        variant="outline"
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

  return (
    <div className="version-view" data-phone={onBack ? "" : undefined}>
      <div className="version-view__bar" role="toolbar" aria-label={L.title}>
        {onBack ? (
          <IconButton
            label={L.back}
            icon={<ArrowLeft className="size-4" aria-hidden />}
            size="md"
            variant="ghost"
            onClick={onBack}
          />
        ) : null}
        <span className="version-view__who">
          {row.version.name ?? versionWhen(row.time)} · {row.authors.join(", ")}
          <span className="version-view__muted"> {L.readOnly}</span>
        </span>
        <SegmentedControl<VersionCompare>
          value={mode}
          onChange={setCompare}
          disabled={previousId === null}
          size="sm"
          aria-label={L.compareLabel}
          options={[
            { value: "now", label: onBack ? L.compareNowShort : L.compareNow },
            { value: "previous", label: L.comparePrevious },
          ]}
        />
        <span className="version-view__spacer" />
        {onBack ? null : (
          <>
            <Button variant="ghost" size="sm" onClick={() => onCopy(row)}>
              {L.copyText}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={history.data.offline}
              onClick={() => onName(row)}
            >
              {L.nameVersion}
            </Button>
          </>
        )}
        {onBack ? (
          <DropdownMenu
            align="end"
            trigger={
              <IconButton label={L.more} icon={<EllipsisVertical aria-hidden />} variant="ghost" />
            }
            items={[
              { label: L.copyText, onClick: () => onCopy(row) },
              { label: L.nameVersion, disabled: history.data.offline, onClick: () => onName(row) },
            ]}
          />
        ) : (
          restoreAction
        )}
      </div>
      <div className="version-view__body">{body}</div>
      {/* Phone: "Restore this version" is the full-width action at the bottom. */}
      {onBack ? <div className="version-view__footer">{restoreAction}</div> : null}
    </div>
  );
}
