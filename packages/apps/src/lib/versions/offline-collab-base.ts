import { sha256Hex } from "@/lib/versions/line-diff";
import { flushOfflineCollabEdits } from "@/lib/versions/offline-checkpoint-edits";
import {
  deleteRun,
  listRuns,
  listRunsOfRoom,
  readLatestBase,
  updateRun,
  versionsDb,
  writeLatestBase,
} from "@/lib/versions/offline-checkpoint-store";
import { scheduleOfflineCheckpointSync } from "@/lib/versions/offline-checkpoint-sync";
import { serialPerRoom } from "@/lib/versions/offline-room-queue";
import { VERSION_HEADERS, VERSION_RESPONSE_HEADERS } from "@/lib/versions/types";

/**
 * The collab GET and PUT side of offline checkpoints (Epic #2399, spec §
 * Offline, Base and Upload order):
 *
 * - every GET or PUT that names the document's version stores it, with the
 *   text this browser read or sent, as the room's `latest` base;
 * - the first save after a checkpoint upload names the upload's last version
 *   (`X-Wgw-Merges-Checkpoint`); a save that went first closes the run and
 *   becomes its `mergedInto`.
 *
 * None of this ever holds back or fails a save: errors are logged.
 */

/** The collab room (`path` query) of a `files/collaboration` URL. */
export function collabRoomFromUrl(url: string): string | null {
  try {
    const params = new URL(url, "http://local").searchParams;
    const path = params.get("path");
    return path ? path.replace(/^\/+/, "") : null;
  } catch {
    return null;
  }
}

function collabNodeFromUrl(url: string): string | null {
  try {
    return new URL(url, "http://local").searchParams.get("node");
  } catch {
    return null;
  }
}

let leftoverChecked = false;

/** Once per page: runs from an earlier page (or a closed tab) start the sync. */
async function syncLeftoverRuns(): Promise<void> {
  if (leftoverChecked) return;
  leftoverChecked = true;
  const db = versionsDb();
  try {
    if (db && (await listRuns(db)).length > 0) scheduleOfflineCheckpointSync();
  } catch (error) {
    logFailure(error);
  }
}

/** Yjs reads have no text: the editor's codec text fills the base when it binds. */
const basesAwaitingText = new Map<string, { versionId: string; nodeId: string | null }>();

/**
 * A collab GET. `text` is the stored text it returned, or null for a
 * `?format=yjs` read, whose text the editor supplies through
 * {@link noteCollabTextReady}.
 */
export function noteCollabVersionRead(
  url: string,
  headers: Headers,
  text: string | null,
  /** The room's FileNode when the URL has no `&node=` (a pinned file's hydrate). */
  knownNodeId?: string | null,
): void {
  // Runs a closed tab left behind upload once an editor opens online.
  void syncLeftoverRuns();
  const versionId = headers.get(VERSION_RESPONSE_HEADERS.versionId);
  const room = collabRoomFromUrl(url);
  if (!versionId || !room) return;
  const nodeId = collabNodeFromUrl(url) ?? knownNodeId ?? null;
  if (text === null) {
    void serialPerRoom(room, async () => {
      const db = versionsDb();
      const latest = db ? await readLatestBase(db, room) : undefined;
      // A save or a text read of this same version already stored its exact text.
      if (latest?.baseVersionId === versionId) return;
      basesAwaitingText.set(room, { versionId, nodeId });
    });
    return;
  }
  storeLatestBase(room, nodeId, versionId, text);
}

/**
 * The editor bound its text getter after a `?format=yjs` read: its codec text
 * becomes the base. A codec round trip that differs from the server's text
 * ends in `base_changed` and a rebase, never in a stuck upload.
 */
export function noteCollabTextReady(
  room: string,
  nodeId: string | undefined,
  getText: () => string,
): void {
  const awaiting = basesAwaitingText.get(room);
  if (!awaiting) return;
  basesAwaitingText.delete(room);
  let text: string;
  try {
    text = getText();
  } catch (error) {
    logFailure(error);
    return;
  }
  void storeLatestBase(room, awaiting.nodeId ?? nodeId ?? null, awaiting.versionId, text);
}

/**
 * A pinned file's hydrate read the sidecar (`?format=yjs`) with no editor open:
 * the sidecar is stored as it came in, so the pinned file has an offline base
 * after a reload even if it was never opened online. Its text is computed only
 * when a checkpoint needs it (#3307): background sync never serialises a
 * document on the main thread. Runs after the read's own bookkeeping (same
 * room queue); a save or text read that stored an exact base meanwhile wins.
 */
export function noteCollabHydratedSidecar(
  room: string,
  nodeId: string | null | undefined,
  /** The version the sidecar belongs to; a newer read waiting meanwhile keeps its own. */
  versionId: string,
  sidecar: Uint8Array,
): Promise<void> {
  return serialPerRoom(room, async () => {
    const awaiting = basesAwaitingText.get(room);
    if (!awaiting || awaiting.versionId !== versionId) return;
    basesAwaitingText.delete(room);
    await writeBase(room, awaiting.nodeId ?? nodeId ?? null, awaiting.versionId, { sidecar });
  }).catch(logFailure);
}

function storeLatestBase(
  room: string,
  nodeId: string | null,
  versionId: string,
  text: string,
): Promise<void> {
  basesAwaitingText.delete(room);
  return serialPerRoom(room, () => writeBase(room, nodeId, versionId, { text })).catch(logFailure);
}

/** Inside the room queue. */
async function writeBase(
  room: string,
  nodeId: string | null,
  versionId: string,
  content: { text: string } | { sidecar: Uint8Array },
): Promise<void> {
  const db = versionsDb();
  if (!db) return;
  const previous = await readLatestBase(db, room);
  const fileNodeId = nodeId ?? previous?.nodeId ?? null;
  // Only files opened by FileNode id keep checkpoints (Notes and task texts don't).
  if (!fileNodeId) return;
  const base = { room, nodeId: fileNodeId, baseVersionId: versionId, createdAt: Date.now() };
  await writeLatestBase(
    db,
    "text" in content
      ? { ...base, text: content.text, baseSha256: await sha256Hex(content.text) }
      : { ...base, text: "", baseSha256: "", sidecar: content.sidecar },
  );
}

/**
 * The version to send as `X-Wgw-Merges-Checkpoint` on this save, or null: the
 * last uploaded checkpoint of a run whose merge save has not landed yet.
 */
export async function collabMergeCheckpointFor(url: string): Promise<string | null> {
  const room = collabRoomFromUrl(url);
  const db = versionsDb();
  if (!room || !db) return null;
  try {
    const runs = await listRunsOfRoom(db, room);
    return runs.find((run) => run.uploadedTip && !run.mergedInto)?.uploadedTip ?? null;
  } catch (error) {
    logFailure(error);
    return null;
  }
}

/** Optional request headers of a collab PUT from this chunk. */
export async function collabSaveVersionHeaders(url: string): Promise<Record<string, string>> {
  const tip = await collabMergeCheckpointFor(url);
  return tip ? { [VERSION_HEADERS.mergesCheckpoint]: tip } : {};
}

/**
 * A collab PUT landed. `body` is its JSON (`FileVersionCollabSaveResponse`),
 * `sentMergeCheckpoint` the header it carried.
 */
export function noteCollabSaved(input: {
  url: string;
  markdown: string;
  body: unknown;
  sentMergeCheckpoint: string | null;
}): void {
  const room = collabRoomFromUrl(input.url);
  if (!room) return;
  const { versionId } = readSaveBody(input.body);
  void (async () => {
    // Edits typed offline and not captured yet belong to the run this save closes.
    await flushOfflineCollabEdits(room);
    await serialPerRoom(room, () => closeRuns(room, versionId, input.sentMergeCheckpoint));
    if (versionId)
      await storeLatestBase(room, collabNodeFromUrl(input.url), versionId, input.markdown);
  })().catch(logFailure);
}

/**
 * The save named a checkpoint that is not this file's (`version_not_in_file`,
 * for example after the file was replaced): the run's versions are stored,
 * only its merge link cannot be set. The run is dropped, so the retry and
 * every later save go without the header.
 */
export function dropCollabMergeCheckpoint(url: string, tip: string): Promise<void> {
  const room = collabRoomFromUrl(url);
  const db = versionsDb();
  if (!room || !db) return Promise.resolve();
  return serialPerRoom(room, async () => {
    for (const run of await listRunsOfRoom(db, room)) {
      if (run.uploadedTip === tip) await deleteRun(db, run.id);
    }
    console.warn("[versions] merge checkpoint refused by the server; link skipped", { room, tip });
  }).catch(logFailure);
}

async function closeRuns(
  room: string,
  versionId: string | null,
  sentMergeCheckpoint: string | null,
): Promise<void> {
  const db = versionsDb();
  if (!db) return;
  let needsSync = false;
  for (const run of await listRunsOfRoom(db, room)) {
    if (sentMergeCheckpoint && run.uploadedTip === sentMergeCheckpoint && !run.mergedInto) {
      // Upload, then the save that names it: both landed (spec § Upload order 3).
      await deleteRun(db, run.id);
      continue;
    }
    const changes: { closedAt?: number; mergedInto?: string } = {};
    if (!run.closedAt) changes.closedAt = Date.now();
    if (!run.mergedInto && versionId) changes.mergedInto = versionId;
    if (Object.keys(changes).length > 0) {
      await updateRun(db, run.id, changes);
      needsSync = true;
    }
  }
  if (needsSync) scheduleOfflineCheckpointSync();
}

function readSaveBody(body: unknown): { versionId: string | null } {
  if (typeof body !== "object" || body === null) return { versionId: null };
  const versionId = (body as { versionId?: unknown }).versionId;
  return { versionId: typeof versionId === "string" && versionId ? versionId : null };
}

function logFailure(error: unknown): void {
  console.warn("[versions] offline checkpoint bookkeeping failed", error);
}

/** For unit tests only. */
export function resetOfflineCollabBaseForTests(): void {
  basesAwaitingText.clear();
  leftoverChecked = false;
}
