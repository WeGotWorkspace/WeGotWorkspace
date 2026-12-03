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
  return username ? offlineDbForAccount(offlineAccountKeyFromUsername(username)) : null;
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
 * Moves a run onto the server head in one transaction: the run's base and text
 * become the head's, the first waiting checkpoint takes the script from that
 * head, and checkpoints already uploaded (their scripts replayed from the old
 * base) are dropped. A retry then plans the same batches as the rebased send.
 */
export async function rebaseRun(
  db: WgwOfflineDatabase,
  input: {
    runId: string;
    baseVersionId: string;
    baseSha256: string;
    text: string;
    firstCheckpointId: string;
    firstScript: VersionCheckpointRow["script"];
    uploadedCheckpointIds: string[];
  },
): Promise<void> {
  const checkpoints = versionCheckpointsTable(db);
  const bases = versionCheckpointBasesTable(db);
  await db.transaction("rw", checkpoints, bases, async () => {
    await checkpoints.bulkDelete(input.uploadedCheckpointIds);
    await checkpoints.update(input.firstCheckpointId, { script: input.firstScript });
    await bases.update(input.runId, {
      baseVersionId: input.baseVersionId,
      baseSha256: input.baseSha256,
      text: input.text,
    });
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
