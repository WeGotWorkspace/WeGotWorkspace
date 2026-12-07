import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import type { LocalImportRecord } from "./types";

export function dbFor(username: string): WgwOfflineDatabase {
  return offlineDbForAccount(offlineAccountKeyFromUsername(username));
}

/** The record + source rows of one domain's import, in the account's shared `meta` table. */
export function createImportStore(domain: string) {
  const recordKey = `${domain}:import:active`;
  const sourceKey = `${domain}:import:source`;

  const emptyRecord = (
    id: string,
    fileName: string,
    containerId: string,
    total: number,
  ): LocalImportRecord => {
    const now = Date.now();
    return {
      id,
      fileName,
      containerId,
      phase: "saving",
      total,
      saved: 0,
      skipped: 0,
      failedLocal: 0,
      empty: 0,
      unconverted: 0,
      synced: 0,
      alreadyOnServer: 0,
      failedServer: 0,
      startedAt: now,
      updatedAt: now,
    };
  };

  const readImportRecord = async (username: string): Promise<LocalImportRecord | null> => {
    const row = await dbFor(username).meta.get(recordKey);
    if (!row) return null;
    try {
      return JSON.parse(row.value) as LocalImportRecord;
    } catch {
      return null;
    }
  };

  /** Read-modify-write inside the caller's transaction (the meta table must be in it). */
  const bumpRecord = async (
    db: WgwOfflineDatabase,
    change: (record: LocalImportRecord) => void,
  ): Promise<LocalImportRecord | null> => {
    const row = await db.meta.get(recordKey);
    if (!row) return null;
    const record = JSON.parse(row.value) as LocalImportRecord;
    change(record);
    record.updatedAt = Date.now();
    await db.meta.put({ key: recordKey, value: JSON.stringify(record) });
    return record;
  };

  return { domain, recordKey, sourceKey, emptyRecord, readImportRecord, bumpRecord };
}

export type ImportStore = ReturnType<typeof createImportStore>;
