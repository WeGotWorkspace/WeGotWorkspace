import type { EntityTable } from "dexie";
import {
  registerOfflineDomainTables,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import { VERSIONS_OFFLINE_VERSION } from "@/lib/offline/core/offline-version-allocation";
import type { FileVersion, FileVersionEditScript } from "@/lib/versions/types";

export const VERSIONS_DOMAIN = "versions";

/**
 * The text an offline run's checkpoints start from (spec § Offline, Base).
 *
 * Two kinds of row share the table:
 * - `latest` (id `latest:<room>`): the version and stored text of the last
 *   collab GET or PUT of a room. Replaced on every read and save.
 * - `run` (id = ULID): a copy of the `latest` row taken when an offline run
 *   made its first checkpoint. It stays until the run's upload and merge link
 *   have both succeeded.
 */
export type VersionCheckpointBaseRow = {
  id: string;
  kind: "latest" | "run";
  /** Collab room: the Drive path without its leading slash. */
  room: string;
  /** FileNode id the checkpoints are uploaded for. Null until known. */
  nodeId: string | null;
  baseVersionId: string;
  /** sha256 of `text` as this browser stored it, never the server's hash. Empty while `sidecar` is set. */
  baseSha256: string;
  /** Empty while `sidecar` is set. */
  text: string;
  /**
   * A `latest` base from background body sync (#3307): the sidecar update as it
   * came in. Its text is computed when a checkpoint first needs it, never during
   * the sync; then the row is written again with `text` and without `sidecar`.
   */
  sidecar?: Uint8Array;
  /** When the row was written (ms). */
  createdAt: number;
  /** A collab save landed after this run: it takes no more checkpoints. */
  closedAt?: number | null;
  /** That save's `versionId`, sent as `mergedInto` when the upload comes later. */
  mergedInto?: string | null;
  /** Last uploaded checkpoint version: the next save sends it as `X-Wgw-Merges-Checkpoint`. */
  uploadedTip?: string | null;
};

/**
 * One offline checkpoint (spec § Offline, Checkpoints). Its content is the
 * previous checkpoint's content (the run base for the first) with `script`
 * applied; there is no full copy per checkpoint.
 */
export type VersionCheckpointRow = {
  /** ULID, the upload's idempotency key. */
  checkpointId: string;
  runId: string;
  nodeId: string;
  /** Order within the run, from 0. */
  seq: number;
  /** When the checkpoint opened (ms): rolling-head window. */
  openedAt: number;
  /** Its last write (ms): rolling-head idle rule, and `clientTime` on upload. */
  lastWriteAt: number;
  name: string | null;
  restoredFrom: string | null;
  sha256: string;
  /** Forward script from the previous checkpoint's content. */
  script: FileVersionEditScript;
  /** Byte size of the content, for the batch and blob decision. */
  sizeBytes: number;
  /** Server version id once uploaded. */
  versionId?: string | null;
};

/**
 * History cache of offline files (spec § Offline, History cache): the version
 * list (`list:<nodeId>`) and version contents of the last
 * `HISTORY_CACHE_DAYS` days (`content:<versionId>`).
 */
export type VersionCacheRow = {
  id: string;
  nodeId: string;
  kind: "list" | "content";
  cachedAt: number;
  versions?: FileVersion[];
  versionId?: string;
  effectiveTime?: string;
  text?: string;
};

/**
 * Version history Dexie tables (Epic #2399, chunk C), registered as additive
 * versions on top of the core baseline:
 *
 * - **v70** introduces `version_checkpoints`, `version_checkpoint_bases` and
 *   `version_cache`.
 */
registerOfflineDomainTables({
  domain: VERSIONS_DOMAIN,
  localOnlyTables: ["version_checkpoints", "version_checkpoint_bases"],
  versions: [
    {
      version: VERSIONS_OFFLINE_VERSION.tables,
      stores: {
        version_checkpoints: "checkpointId, runId, nodeId, [runId+seq]",
        version_checkpoint_bases: "id, kind, room, nodeId",
        version_cache: "id, nodeId, kind, cachedAt",
      },
    },
  ],
});

export function versionCheckpointsTable(
  db: WgwOfflineDatabase,
): EntityTable<VersionCheckpointRow, "checkpointId"> {
  return db.table<VersionCheckpointRow, string>("version_checkpoints") as EntityTable<
    VersionCheckpointRow,
    "checkpointId"
  >;
}

export function versionCheckpointBasesTable(
  db: WgwOfflineDatabase,
): EntityTable<VersionCheckpointBaseRow, "id"> {
  return db.table<VersionCheckpointBaseRow, string>("version_checkpoint_bases") as EntityTable<
    VersionCheckpointBaseRow,
    "id"
  >;
}

export function versionCacheTable(db: WgwOfflineDatabase): EntityTable<VersionCacheRow, "id"> {
  return db.table<VersionCacheRow, string>("version_cache") as EntityTable<VersionCacheRow, "id">;
}
