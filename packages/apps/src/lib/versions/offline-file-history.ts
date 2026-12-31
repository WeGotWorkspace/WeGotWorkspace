import { isServerUnreachableError } from "@/lib/offline/core/browser-online";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";
import { replayCheckpoints } from "@/lib/versions/offline-checkpoint-rules";
import {
  listNodeCheckpoints,
  listRunCheckpoints,
  listRuns,
  versionsDb,
} from "@/lib/versions/offline-checkpoint-store";
import {
  cachedContentIds,
  fillOfflineVersionCache,
  readCachedHistory,
  readCachedVersionContent,
} from "@/lib/versions/offline-version-cache";
import type { FileVersion } from "@/lib/versions/types";

/**
 * What the history panel reads (Epic #2399, spec § Offline): the server's
 * list online, the cached list offline, and the checkpoints this browser made
 * that are not on the server yet.
 */

/** A checkpoint made on this device that the server does not list yet. */
export type LocalCheckpoint = {
  checkpointId: string;
  /** When its text was last written, ISO 8601. */
  clientTime: string;
  name: string | null;
  restoredFrom: string | null;
  sizeBytes: number;
};

export type FileHistoryPage = {
  versions: FileVersion[];
  nextBefore: string | null;
  /** `cache`: the list stored for offline use; older versions may be missing. */
  source: "server" | "cache";
  cachedAt: number | null;
  /** Versions whose content can be read without a connection. */
  offlineContentIds: Set<string>;
};

export type FileRef = { nodeId: string; path?: string | null };

export async function loadFileHistoryPage(input: {
  file: FileRef;
  before: string | null;
  online: boolean;
  source: FileVersionsSource;
  signal?: AbortSignal;
  /** Page size, to reload a range that is longer than one page. */
  limit?: number;
}): Promise<FileHistoryPage> {
  const { file, before, online, source } = input;
  const db = versionsDb();
  if (online) {
    try {
      const page = await source.list(file.nodeId, before, input.signal, input.limit);
      if (before === null) {
        // Fill the offline cache from the list just read; contents come after.
        void fillOfflineVersionCache(
          file,
          { fetchVersions: async () => page.versions, fetchContent: (id) => source.content(id) },
          page.versions,
        ).catch((error: unknown) => console.warn("[versions] history cache fill failed", error));
      }
      return {
        ...page,
        source: "server",
        cachedAt: null,
        offlineContentIds: db ? await cachedContentIds(db, file.nodeId) : new Set(),
      };
    } catch (error) {
      if (!isServerUnreachableError(error)) throw error;
    }
  }
  const cached = db ? await readCachedHistory(db, file.nodeId) : null;
  return {
    versions: before === null ? (cached?.versions ?? []) : [],
    nextBefore: null,
    source: "cache",
    cachedAt: cached?.cachedAt ?? null,
    offlineContentIds: db ? await cachedContentIds(db, file.nodeId) : new Set(),
  };
}

/** This device's checkpoints of a file that are not uploaded yet, newest first. */
export async function listLocalCheckpoints(nodeId: string): Promise<LocalCheckpoint[]> {
  const db = versionsDb();
  if (!db) return [];
  const rows = await listNodeCheckpoints(db, nodeId);
  return rows
    .filter((row) => !row.versionId)
    .sort((a, b) => b.lastWriteAt - a.lastWriteAt || b.seq - a.seq)
    .map((row) => ({
      checkpointId: row.checkpointId,
      clientTime: new Date(row.lastWriteAt).toISOString(),
      name: row.name,
      restoredFrom: row.restoredFrom,
      sizeBytes: row.sizeBytes,
    }));
}

/** The text of a local checkpoint: its run base with the scripts up to it replayed. */
export async function readLocalCheckpointContent(checkpointId: string): Promise<string | null> {
  const db = versionsDb();
  if (!db) return null;
  for (const run of await listRuns(db)) {
    const rows = await listRunCheckpoints(db, run.id);
    const index = rows.findIndex((row) => row.checkpointId === checkpointId);
    if (index !== -1) return replayCheckpoints(run.text, rows.slice(0, index + 1)).at(-1) ?? null;
  }
  return null;
}

/**
 * The text of a server version: from the server online, else from the cache.
 * Null when it is only on the server ("Available when online").
 */
export async function readVersionContent(input: {
  versionId: string;
  online: boolean;
  source: FileVersionsSource;
  signal?: AbortSignal;
}): Promise<string | null> {
  const db = versionsDb();
  if (input.online) {
    try {
      return await input.source.content(input.versionId, input.signal);
    } catch (error) {
      if (!isServerUnreachableError(error)) throw error;
    }
  }
  return db ? readCachedVersionContent(db, input.versionId) : null;
}
