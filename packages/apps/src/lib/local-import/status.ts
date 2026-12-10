import type { LocalImportRecord } from "./types";

const fmt = (n: number) => n.toLocaleString("en");

/** Seam (d): the status as one sentence, the same for every domain. */
export function importStatusLabel(record: LocalImportRecord, online: boolean): string {
  const toSend = Math.max(record.total - record.skipped - record.empty, 0);
  const failed = record.failedLocal + record.failedServer;
  if (record.phase === "saving") {
    const done = record.saved + record.skipped + record.failedLocal;
    return `Saving ${fmt(done)} of ${fmt(record.total)} on this device`;
  }
  if (record.phase === "syncing") {
    const answered = record.synced + record.failedServer + record.failedLocal;
    return online
      ? `Syncing ${fmt(answered)} of ${fmt(toSend)}`
      : `Waiting for connection · ${fmt(record.synced)} of ${fmt(toSend)} synced`;
  }
  if (record.phase === "incomplete") {
    return "Import finished but the numbers do not add up: the original file is kept";
  }
  return failed > 0
    ? `${fmt(record.synced)} synced · ${fmt(failed)} failed`
    : `${fmt(record.synced)} synced`;
}
