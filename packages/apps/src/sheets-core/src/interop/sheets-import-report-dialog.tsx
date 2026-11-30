import { useEffect, useState } from "react";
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

function Cells({ cells }: { cells?: string[] }) {
  if (!cells?.length) return null;
  const rest = cells.length - SHOWN_CELLS;
  return (
    <span className="sheets-import-report__cells">
      {cells.slice(0, SHOWN_CELLS).join(", ")}
      {rest > 0 ? ` ${labels.more(rest)}` : ""}
    </span>
  );
}

function Group({ title, items }: { title: string; items: ReportItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="sheets-import-report__group">
      <h3 className="sheets-import-report__title">{title}</h3>
      <ul className="sheets-import-report__list">
        {items.map((item) => (
          <li key={item.what} className="sheets-import-report__item">
            <span>{item.what}</span>
            <Cells cells={item.cells} />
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
}: {
  report: ImportReport | null;
  onClose: () => void;
}) {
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
          <Group title={labels.notesTitle} items={of("note")} />
          <Group title={labels.lostTitle} items={of("lost")} />
          <Group title={labels.changedTitle} items={of("changed")} />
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
                      <td>{item.cells?.[0]}</td>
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
export function SheetsImportReportFor({ apiPath }: { apiPath: string | null }) {
  const [report, setReport] = useState<ImportReport | null>(null);
  useEffect(() => {
    if (!apiPath) return;
    const next = peekPendingImportReport(apiPath);
    if (next) setReport(next);
  }, [apiPath]);
  return (
    <SheetsImportReportDialog
      report={report}
      onClose={() => {
        if (apiPath) clearPendingImportReport(apiPath);
        setReport(null);
      }}
    />
  );
}
