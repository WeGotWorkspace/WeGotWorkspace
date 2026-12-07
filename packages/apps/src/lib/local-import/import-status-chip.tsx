import { Tag } from "@/tag/src/tag";
import { importStatusLabel } from "./status";
import type { LocalImportRecord } from "./types";

/** Seam (d): the chip. An app renders it where its header has room; no new view. */
export function ImportStatusChip({
  record,
  online,
}: {
  record: LocalImportRecord;
  online: boolean;
}) {
  const failed = record.failedLocal + record.failedServer;
  const tone = record.phase === "done" ? (failed > 0 ? "danger" : "success") : "pending";
  return (
    <span data-testid="import-status-chip" aria-live="polite">
      <Tag label={importStatusLabel(record, online)} tone={tone} dot />
    </span>
  );
}
