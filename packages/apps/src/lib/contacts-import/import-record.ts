/** Contacts' binding of the shared import store (`lib/local-import`). */
import { createImportStore, dbFor } from "@/lib/local-import/import-store";
import type { LocalImportRecord } from "@/lib/local-import/types";

export type { LocalImportRecord };
export const contactsImportStore = createImportStore("contacts");
export const IMPORT_RECORD_KEY = contactsImportStore.recordKey;
export const IMPORT_SOURCE_KEY = contactsImportStore.sourceKey;
export const { emptyRecord, readImportRecord, bumpRecord } = contactsImportStore;
export { dbFor };
