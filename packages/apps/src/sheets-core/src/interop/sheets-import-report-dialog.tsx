import { Fragment, useEffect, useState } from "react";
import { Button } from "@/button/src/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { sheetsImportLabels as labels } from "./sheets-import-labels";
import type { ImportReport, ReportItem } from "./import";
import { clearPendingImportReport, peekPendingImportReport } from "./use-sheets-import";
import "./sheets-import-report.css";

const SHOWN_CELLS = 6;

/** Takes the person to a listed cell; `canGoTo` says which addresses are cells of the grid. */
type GoTo = { canGoTo: (address: string) => boolean; onGoTo: (address: string) => void };

function CellLink({ address, goTo }: { address: string; goTo?: GoTo }) {
  if (!goTo?.canGoTo(address)) return <>{address}</>;
  return (
    <button
      type="button"
      className="sheets-import-report__cell-link"
      onClick={() => goTo.onGoTo(address)}
    >
      {address}
    </button>
  );
}

function Cells({ cells, goTo }: { cells?: string[]; goTo?: GoTo }) {
  if (!cells?.length) return null;
  const rest = cells.length - SHOWN_CELLS;
  return (
    <span className="sheets-import-report__cells">
      {cells.slice(0, SHOWN_CELLS).map((address, i) => (
        <Fragment key={address}>
          {i > 0 ? ", " : null}
          <CellLink address={address} goTo={goTo} />
        </Fragment>
      ))}
      {rest > 0 ? ` ${labels.more(rest)}` : ""}
    </span>
  );
}

function Group({ title, items, goTo }: { title: string; items: ReportItem[]; goTo?: GoTo }) {
  if (items.length === 0) return null;
  return (
    <section className="sheets-import-report__group">
      <h3 className="sheets-import-report__title">{title}</h3>
      <ul className="sheets-import-report__list">
        {items.map((item) => (
          <li key={item.what} className="sheets-import-report__item">
            <span>{item.what}</span>
            <Cells cells={item.cells} goTo={goTo} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What an import left out or changed (ycsv-spec Appendix C), shown once on the new spreadsheet. */
export function SheetsImportReportDialog({
  report,
  onClose,
  canGoTo,
  onGoTo,
}: {
  report: ImportReport | null;
  onClose: () => void;
  /** Which listed addresses are cells of the grid; those become buttons. */
  canGoTo?: (address: string) => boolean;
  /** Select the cell at the address (the report is closed first). */
  onGoTo?: (address: string) => void;
}) {
  const goTo: GoTo | undefined =
    canGoTo && onGoTo
      ? {
          canGoTo,
          onGoTo: (address) => {
            onClose();
            onGoTo(address);
          },
        }
      : undefined;
  const items = report?.items ?? [];
  const of = (kind: ReportItem["kind"]) => items.filter((item) => item.kind === kind);
  const mismatches = of("mismatch");
  return (
    <Dialog open={report !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="docs-dialog-surface sheets-import-report sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{labels.reportTitle}</DialogTitle>
          <DialogDescription>
            {report
              ? `${report.source}: ${labels.reportSummary(report.sheets, report.cells, report.formulas)}${items.length === 0 ? ` ${labels.reportClean}` : ""}`
              : null}
          </DialogDescription>
        </DialogHeader>
        <div className="sheets-import-report__body" tabIndex={-1}>
          <Group title={labels.notesTitle} items={of("note")} goTo={goTo} />
          <Group title={labels.lostTitle} items={of("lost")} goTo={goTo} />
          <Group title={labels.changedTitle} items={of("changed")} goTo={goTo} />
          {mismatches.length > 0 ? (
            <section className="sheets-import-report__group">
              <h3 className="sheets-import-report__title">{labels.mismatchTitle}</h3>
              <p className="sheets-import-report__intro">{labels.mismatchIntro}</p>
              <table className="sheets-import-report__table">
                <thead>
                  <tr>
                    <th scope="col">{labels.mismatchCell}</th>
                    <th scope="col">{labels.mismatchFormula}</th>
                    <th scope="col">{labels.mismatchExpected}</th>
                    <th scope="col">{labels.mismatchGot}</th>
                  </tr>
                </thead>
                <tbody>
                  {mismatches.map((item) => (
                    <tr key={`${item.cells?.[0]}${item.what}`}>
                      <td>
                        {item.cells?.[0] ? <CellLink address={item.cells[0]} goTo={goTo} /> : null}
                      </td>
                      <td>
                        <code>{item.what}</code>
                      </td>
                      <td>{item.expected}</td>
                      <td>{item.got}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="primary" onClick={onClose} label={labels.close} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The pending import report for the spreadsheet at `apiPath`, shown once. */
export function SheetsImportReportFor({
  apiPath,
  canGoTo,
  onGoTo,
}: {
  apiPath: string | null;
  canGoTo?: (address: string) => boolean;
  onGoTo?: (address: string) => void;
}) {
  const [report, setReport] = useState<ImportReport | null>(null);
  useEffect(() => {
    if (!apiPath) return;
    const next = peekPendingImportReport(apiPath);
    if (next) setReport(next);
  }, [apiPath]);
  return (
    <SheetsImportReportDialog
      report={report}
      canGoTo={canGoTo}
      onGoTo={onGoTo}
      onClose={() => {
        if (apiPath) clearPendingImportReport(apiPath);
        setReport(null);
      }}
    />
  );
}
