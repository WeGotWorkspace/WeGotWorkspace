import { useEffect, useState } from "react";
import type { ImportStore } from "./import-store";
import type { LocalImportRecord } from "./types";

const POLL_MS = 1000;

/**
 * The active import of a domain, re-read every second from the shared account
 * database (a second tab and a reloaded tab show the same progress), plus the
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
    let alive = true;
    (window as unknown as Record<string, unknown>).__importRecord = () =>
      store.readImportRecord(username);
    void resume(username).catch(() => undefined);
    const read = () =>
      void store
        .readImportRecord(username)
        .then((next) => {
          if (!alive) return;
          setRecord((prev) => (prev && next && prev.updatedAt === next.updatedAt ? prev : next));
        })
        .catch(() => undefined);
    read();
    const id = window.setInterval(read, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [store, username, resume]);
  return record;
}
