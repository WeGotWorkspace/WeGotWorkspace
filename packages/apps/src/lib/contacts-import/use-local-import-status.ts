import { useImportStatus } from "@/lib/local-import/use-import-status";
import { contactsImportStore, type LocalImportRecord } from "./import-record";
import { resumeLocalImport } from "./local-import";

export function useLocalImportStatus(
  username: string | null | undefined,
): LocalImportRecord | null {
  return useImportStatus(contactsImportStore, username, resumeLocalImport);
}
