import { useEffect, useState } from "react";
import { liveQuery } from "dexie";
import type { ImportStore } from "./import-store";
import type { LocalImportRecord } from "./types";

/**
 * The active import of a domain, observed live in the shared account database (a second tab and a
 * reloaded tab show the same progress; Dexie notifies across tabs, so there is no polling), plus the
 * resume of one a reload interrupted.
 */
export function useImportStatus(
  store: ImportStore,
  username: string | null | undefined,
  resume: (username: string) => Promise<void>,
): LocalImportRecord | null {
  const [record, setRecord] = useState<LocalImportRecord | null>(null);
  useEffect(() => {
    if (!username) return;
    void resume(username).catch(() => undefined);
    const subscription = liveQuery(() => store.readImportRecord(username)).subscribe({
      next: (next) =>
        setRecord((prev) => (prev && next && prev.updatedAt === next.updatedAt ? prev : next)),
      error: () => undefined,
    });
    return () => subscription.unsubscribe();
  }, [store, username, resume]);
  return record;
}
