import { useEffect } from "react";
import { setLocalImportAccount } from "./import-active";
import { useImportStatus } from "@/lib/local-import/use-import-status";
import { contactsImportStore, type LocalImportRecord } from "./import-record";
import { resumeLocalImport } from "./local-import";

export function useLocalImportStatus(
  username: string | null | undefined,
): LocalImportRecord | null {
  useEffect(() => {
    setLocalImportAccount(username);
  }, [username]);
  return useImportStatus(contactsImportStore, username, resumeLocalImport);
}
