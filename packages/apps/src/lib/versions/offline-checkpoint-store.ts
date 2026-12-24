import { resolveOfflineUsername } from "@/lib/offline/core/offline-account";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import {
  versionCheckpointBasesTable,
  versionCheckpointsTable,
  type VersionCheckpointBaseRow,
  type VersionCheckpointRow,
} from "@/lib/offline/versions/versions-schema";

/**
 * Dexie access of offline checkpoints and their bases (Epic #2399, chunk C).
 * Rows live in the signed-in account's offline database.
 */

let accountOverride: string | null = null;

/**
 * The account whose database holds the checkpoints: the Docs or Drive
 * account this browser last used, unless it was explicitly signed out.
 */
export function versionsAccountUsername(): string | null {
  if (accountOverride !== null) return accountOverride;
  return resolveOfflineUsername("docs", undefined) ?? resolveOfflineUsername("drive", undefined);
}

/** For unit tests only. */
export function setVersionsAccountForTests(username: string | null): void {
  accountOverride = username;
}

export function versionsDb(): WgwOfflineDatabase | null {
  const username = versionsAccountUsername();
  return username ? offlineDbForAccount(offlineAccountKeyFromUsername(username), "versions") : null;
}

export function latestBaseId(room: string): string {
  return `latest:${room}`;
}

export async function readLatestBase(
  db: WgwOfflineDatabase,
  room: string,
): Promise<VersionCheckpointBaseRow | undefined> {
  return versionCheckpointBasesTable(db).get(latestBaseId(room));
}

export async function writeLatestBase(
  db: WgwOfflineDatabase,
  row: Omit<VersionCheckpointBaseRow, "id" | "kind">,
): Promise<void> {
  await versionCheckpointBasesTable(db).put({ ...row, id: latestBaseId(row.room), kind: "latest" });
}

/** Drops `latest` bases not touched since `before`: the file was not opened in that window. */
export async function pruneLatestBases(db: WgwOfflineDatabase, before: number): Promise<void> {
  await versionCheckpointBasesTable(db)
    .where("kind")
    .equals("latest")
    .filter((row) => row.createdAt < before)
    .delete();
}

/** The run of a room that still takes checkpoints: no save landed and no upload began. */
export async function readOpenRun(
  db: WgwOfflineDatabase,
  room: string,
): Promise<VersionCheckpointBaseRow | undefined> {
  const rows = await versionCheckpointBasesTable(db).where("room").equals(room).toArray();
  return rows
    .filter((row) => row.kind === "run" && !row.closedAt && !row.uploadedTip)
    .sort((a, b) => a.createdAt - b.createdAt)
    .at(-1);
}

export async function listRuns(db: WgwOfflineDatabase): Promise<VersionCheckpointBaseRow[]> {
  const rows = await versionCheckpointBasesTable(db).where("kind").equals("run").toArray();
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function listRunsOfRoom(
  db: WgwOfflineDatabase,
  room: string,
): Promise<VersionCheckpointBaseRow[]> {
  const rows = await versionCheckpointBasesTable(db).where("room").equals(room).toArray();
  return rows.filter((row) => row.kind === "run").sort((a, b) => a.createdAt - b.createdAt);
}

export async function putRun(db: WgwOfflineDatabase, row: VersionCheckpointBaseRow): Promise<void> {
  await versionCheckpointBasesTable(db).put(row);
}

export async function updateRun(
  db: WgwOfflineDatabase,
  runId: string,
  changes: Partial<VersionCheckpointBaseRow>,
): Promise<void> {
  await versionCheckpointBasesTable(db).update(runId, changes);
}

export async function listRunCheckpoints(
  db: WgwOfflineDatabase,
  runId: string,
): Promise<VersionCheckpointRow[]> {
  return versionCheckpointsTable(db)
    .where("[runId+seq]")
    .between([runId, -Infinity], [runId, Infinity])
    .toArray();
}

export async function listNodeCheckpoints(
  db: WgwOfflineDatabase,
  nodeId: string,
): Promise<VersionCheckpointRow[]> {
  return versionCheckpointsTable(db).where("nodeId").equals(nodeId).toArray();
}

export async function putCheckpoint(
  db: WgwOfflineDatabase,
  row: VersionCheckpointRow,
): Promise<void> {
  await versionCheckpointsTable(db).put(row);
}

export async function deleteCheckpoint(
  db: WgwOfflineDatabase,
  checkpointId: string,
): Promise<void> {
  await versionCheckpointsTable(db).delete(checkpointId);
}

export async function markCheckpointsUploaded(
  db: WgwOfflineDatabase,
  uploaded: Array<{ checkpointId: string; versionId: string }>,
): Promise<void> {
  const table = versionCheckpointsTable(db);
  await db.transaction("rw", table, async () => {
    for (const { checkpointId, versionId } of uploaded) {
      await table.update(checkpointId, { versionId });
    }
  });
}

/**
 * Stores a rebase in one transaction: the server head becomes the run's base,
 * the first waiting checkpoint gets its script against it, and checkpoints
 * already on the server leave the run.
 */
export async function rebaseRun(
  db: WgwOfflineDatabase,
  input: {
    runId: string;
    base: Pick<VersionCheckpointBaseRow, "baseVersionId" | "baseSha256" | "text">;
    checkpointId: string;
    script: VersionCheckpointRow["script"];
    uploadedIds: string[];
  },
): Promise<void> {
  const checkpoints = versionCheckpointsTable(db);
  const bases = versionCheckpointBasesTable(db);
  await db.transaction("rw", checkpoints, bases, async () => {
    await checkpoints.bulkDelete(input.uploadedIds);
    await checkpoints.update(input.checkpointId, { script: input.script });
    await bases.update(input.runId, input.base);
  });
}

/** Removes a run and its checkpoints: its upload and merge link both landed. */
export async function deleteRun(db: WgwOfflineDatabase, runId: string): Promise<void> {
  const checkpoints = versionCheckpointsTable(db);
  const bases = versionCheckpointBasesTable(db);
  await db.transaction("rw", checkpoints, bases, async () => {
    await checkpoints.where("runId").equals(runId).delete();
    await bases.delete(runId);
  });
}
