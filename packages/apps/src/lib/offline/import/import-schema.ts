import type { EntityTable } from "dexie";
import {
  registerOfflineDomainTables,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import { IMPORT_OFFLINE_VERSION } from "@/lib/offline/core/offline-version-allocation";
import type {
  OfflineImportBlobRow,
  OfflineImportJobRow,
} from "@/lib/offline/import/import-job-types";

export * from "@/lib/offline/import/import-job-types";

export const IMPORT_DOMAIN = "import";

/** Tables of the import queue (Epic #2388). Registered below in the `import` block. */
export const IMPORT_STORES = {
  import_jobs: "id, status, app, createdAt",
  import_blobs: "id, jobId",
} as const;

export const IMPORT_JOBS_STORE = "import_jobs";

export function importJobsTable(db: WgwOfflineDatabase): EntityTable<OfflineImportJobRow, "id"> {
  return db.table<OfflineImportJobRow, string>(IMPORT_JOBS_STORE) as EntityTable<
    OfflineImportJobRow,
    "id"
  >;
}

export function importBlobsTable(db: WgwOfflineDatabase): EntityTable<OfflineImportBlobRow, "id"> {
  return db.table<OfflineImportBlobRow, string>("import_blobs") as EntityTable<
    OfflineImportBlobRow,
    "id"
  >;
}

registerOfflineDomainTables({
  domain: IMPORT_DOMAIN,
  versions: [{ version: IMPORT_OFFLINE_VERSION.tables, stores: IMPORT_STORES }],
});
