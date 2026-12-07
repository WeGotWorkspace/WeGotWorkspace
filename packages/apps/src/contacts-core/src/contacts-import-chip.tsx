import { ImportStatusChip } from "@/lib/local-import/import-status-chip";
import { importStatusLabel } from "@/lib/local-import/status";
import type { LocalImportRecord } from "@/lib/local-import/types";

export { importStatusLabel };

/** Contacts declares the shared chip; nothing Contacts-specific is left in it. */
export function ContactsImportChip(props: { record: LocalImportRecord; online: boolean }) {
  return <ImportStatusChip {...props} />;
}
