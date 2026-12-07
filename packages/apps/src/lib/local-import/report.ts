import type { LocalImportRecord } from "./types";

/** What the person is told after an import. Every number comes from the record, nothing is estimated. */
export type ImportReport = {
  inFile: number;
  saved: number;
  duplicatesSkipped: number;
  failed: number;
  empty: number;
  /** Properties kept unconverted (in `vCardProps` or the domain's equivalent). */
  keptUnconverted: number;
  /** Of the saved objects: created on the server, or found there already. */
  confirmedOnServer: number;
  refusedByServer: number;
  /** In the file = saved + duplicates + failed + empty. */
  addsUp: boolean;
  /** Every saved object has been answered by the server (created, already there, or refused). */
  serverAnswered: boolean;
  /** The server confirmed every object and nothing failed: the source text may be deleted. */
  allConfirmed: boolean;
};

export function importReport(record: LocalImportRecord): ImportReport {
  const failed = record.failedLocal + record.failedServer;
  const addsUp = record.saved + record.skipped + record.failedLocal + record.empty === record.total;
  const serverAnswered = record.synced + record.failedServer === record.saved;
  return {
    inFile: record.total,
    saved: record.saved,
    duplicatesSkipped: record.skipped,
    failed,
    empty: record.empty,
    keptUnconverted: record.unconverted,
    confirmedOnServer: record.synced,
    refusedByServer: record.failedServer,
    addsUp,
    serverAnswered,
    allConfirmed: addsUp && serverAnswered && failed === 0,
  };
}
