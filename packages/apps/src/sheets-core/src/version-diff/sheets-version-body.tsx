import { useId, useMemo, useState, type ReactNode } from "react";
import * as Y from "yjs";
import { versionHistoryLabels as L } from "@/version-history/version-history-labels";
import { MAX_VIEW_DIFF_CHARS } from "@/version-history/version-view-bodies";
import { SegmentedControl } from "@/segmented-control/src/segmented-control";
import { SheetGrid } from "@/sheets-core/src/grid/sheet-grid";
import { Tag } from "@/tag/src/tag";
import { WorkspaceDetailFooter } from "@/workspace-shell/src/workspace-detail-footer";
import { textToDoc } from "@/sheets-core/src/model/file";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import {
  diffSpreadsheetVersions,
  sheetChanged,
  sheetVersionDiffCss,
} from "@/sheets-core/src/version-diff/sheets-version-diff";
// The live sheet's frame classes (`sheets-workspace__visual`, `__paper`, `__footer`).
import "@/sheets-core/src/sheets-workspace.css";
import "./sheets-version-body.css";

type Props = {
  newer: string;
  older: string | null;
  /** The side to show as the grid, marked against the other: the selected version. */
  selected?: "newer" | "older";
  plainCsv?: boolean;
  /** The version bar, shown where the live sheet has its format bar. */
  toolbar?: ReactNode;
};

/**
 * A spreadsheet version (version history): the selected side as a read-only grid, with a
 * summary ("3 cells changed · 1 row removed") and a dot on the sheets that changed. Changed
 * cells and rows only this side has are marked: green on the newer side, red on the older
 * side (Compare with Now), where those rows count as removed. The grid is the editor's own `SheetGrid` on a scratch doc.
 */
export function SheetsVersionBody({
  newer,
  older,
  selected = "newer",
  plainCsv = false,
  toolbar,
}: Props) {
  // The grid shows the selected version; its cells are marked where they differ from the other side.
  const shownIsOlder = selected === "older" && older !== null;
  const shown = shownIsOlder ? older : newer;
  const other = shownIsOlder ? newer : older;
  const doc = useMemo(() => {
    const scratch = new Y.Doc();
    textToDoc(shown, scratch, {}, { plainCsv });
    return scratch;
  }, [shown, plainCsv]);
  const { book, values, undo } = useSheetsBook(doc);
  const diff = useMemo(
    () =>
      other === null || shown.length + other.length > MAX_VIEW_DIFF_CHARS
        ? null
        : diffSpreadsheetVersions(shown, other, plainCsv),
    [shown, other, plainCsv],
  );
  // The diff is taken from the shown side: when that is the older side (Now), rows only it has
  // are gone since, and rows only the other side has are new, so the two counts swap.
  const rowsAdded = diff ? (shownIsOlder ? diff.rowsRemoved : diff.rowsAdded) : 0;
  const rowsRemoved = diff ? (shownIsOlder ? diff.rowsAdded : diff.rowsRemoved) : 0;
  const sheetIds = book.sheetIds();
  const [picked, setPicked] = useState<string | null>(null);
  const sheetId = picked && sheetIds.includes(picked) ? picked : (sheetIds[0] ?? "");
  const refOf = (id: string) => book.view(id)?.ref ?? id;
  const scope = `version-sheet-${useId().replace(/:/g, "")}`;
  const summary = diff
    ? [
        diff.cells > 0 ? L.cellsChanged(diff.cells) : null,
        rowsAdded > 0 ? L.rowsAdded(rowsAdded) : null,
        rowsRemoved > 0 ? L.rowsRemoved(rowsRemoved) : null,
      ].filter(Boolean)
    : [];

  // The live sheet's own frame, read-only: the chrome (the version bar in the format bar's
  // place), the paper with the grid, and the footer (the summary and, with more than one
  // sheet, the sheet switch), so nothing moves between a version and the current sheet.
  return (
    <div className={`sheets-version-body ${scope}`}>
      <div className="sheets-workspace__visual">
        {toolbar ? <div className="sheets-workspace__chrome">{toolbar}</div> : null}
        <div className="sheets-workspace__paper">
          <style>
            {sheetVersionDiffCss(diff?.sheets.get(refOf(sheetId)), `.${scope}`, shownIsOlder)}
          </style>
          {sheetId ? (
            <SheetGrid
              key={sheetId}
              book={book}
              sheetId={sheetId}
              values={values}
              undo={undo}
              readOnly
              showStatus={false}
            />
          ) : null}
        </div>
      </div>
      <WorkspaceDetailFooter
        className="sheets-workspace__footer"
        start={
          sheetIds.length > 1 ? (
            <SegmentedControl
              size="sm"
              value={sheetId}
              onChange={setPicked}
              options={sheetIds.map((id) => ({
                value: id,
                label: book.view(id)?.name ?? id,
                showLabel: true,
                icon: sheetChanged(diff?.sheets.get(refOf(id))) ? (
                  <span className="sheets-version-body__dot" aria-label={L.sheetChanged} />
                ) : undefined,
              }))}
            />
          ) : null
        }
        tags={summary.length > 0 ? <Tag label={summary.join(" · ")} /> : null}
      />
    </div>
  );
}
