import { createChatMessageUlid } from "@/lib/offline/meet-chat/chat-ulid";
import type { WgwOfflineDatabase } from "@/lib/offline/core/offline-db";
import type {
  VersionCheckpointBaseRow,
  VersionCheckpointRow,
} from "@/lib/offline/versions/versions-schema";
import { sha256Hex, utf8ByteLength } from "@/lib/versions/line-diff";
import { decideCapture, replayCheckpoints } from "@/lib/versions/offline-checkpoint-rules";
import {
  deleteCheckpoint,
  listRunCheckpoints,
  putCheckpoint,
  putRun,
  readLatestBase,
  readOpenRun,
  versionsDb,
  writeLatestBase,
} from "@/lib/versions/offline-checkpoint-store";
import { textOfSidecar } from "@/lib/versions/offline-sidecar-text";
import { serialPerRoom } from "@/lib/versions/offline-room-queue";
import { notifyOfflineVersionChange } from "@/lib/versions/offline-version-events";

/**
 * Offline checkpoints of a collab file (Epic #2399, spec § Offline,
 * Checkpoints). While the browser edits a file without a connection, it keeps
 * checkpoints with the server's rolling-head rules: the newest one takes every
 * write until 60 s after it opened or 60 s after its last write.
 *
 * The first checkpoint starts a run: a copy of the room's `latest` base (the
 * version and text of the last collab GET or PUT). Without such a base there
 * is nothing to upload against, so nothing is kept.
 */

export type CaptureInput = {
  room: string;
  /** The FileNode the editor opened; required to upload. */
  nodeId: string | null | undefined;
  /** The document's stored-text form now (Markdown or `.ycsv`). */
  text: string;
  now?: number;
  /** An offline restore: its own checkpoint, labelled `restored_from` on upload. */
  restoredFrom?: string | null;
  /** Name the version (seals the head under that name). */
  name?: string | null;
};

export type CaptureResult = "captured" | "unchanged" | "no-base" | "no-account";

/** Captures the text now, in order with every other capture of the room. */
export async function captureOfflineCheckpoint(input: CaptureInput): Promise<CaptureResult> {
  const result = await serialPerRoom(input.room, () => captureNow(input));
  if (result.status === "captured") notifyOfflineVersionChange(result.nodeId);
  return result.status;
}

async function captureNow(input: CaptureInput): Promise<{ status: CaptureResult; nodeId: string }> {
  const result = await captureIntoRun(input);
  return typeof result === "string"
    ? { status: result, nodeId: "" }
    : { status: "captured", nodeId: result.nodeId };
}

async function captureIntoRun(input: CaptureInput): Promise<CaptureResult | { nodeId: string }> {
  const db = versionsDb();
  if (!db) return "no-account";
  const now = input.now ?? Date.now();
  let run = await readOpenRun(db, input.room);
  if (!run) {
    const latest = await readLatestBaseText(db, input.room);
    const nodeId = input.nodeId ?? latest?.nodeId ?? null;
    if (!latest || !nodeId) return "no-base";
    // Nothing typed since the last read or save: no run yet.
    if (input.text === latest.text && input.name == null && input.restoredFrom == null) {
      return "unchanged";
    }
    run = {
      ...latest,
      id: createChatMessageUlid(now),
      kind: "run",
      nodeId,
      createdAt: now,
      closedAt: null,
      mergedInto: null,
      uploadedTip: null,
    };
    await putRun(db, run);
  }
  const nodeId = run.nodeId!;
  const checkpoints = await listRunCheckpoints(db, run.id);
  const head = checkpoints.at(-1) ?? null;
  const { headContent, previousContent } = lastContents(run.text, checkpoints);
  const name = input.name ?? null;
  const restoredFrom = input.restoredFrom ?? null;

  // Naming an unchanged open head seals it under that name, as on the server.
  if (name !== null && head && input.text === headContent && !head.name && !head.restoredFrom) {
    await putCheckpoint(db, { ...head, name });
    return { nodeId };
  }
  const step = decideCapture({
    text: input.text,
    head,
    headContent,
    previousContent,
    now,
    forceAppend: name !== null || restoredFrom !== null,
  });
  if (step.kind === "none") return "unchanged";
  if (step.kind === "drop" && head) {
    await deleteCheckpoint(db, head.checkpointId);
    return { nodeId };
  }
  if (step.kind === "drop") return "unchanged";
  const sha256 = await sha256Hex(input.text);
  const sizeBytes = utf8ByteLength(input.text);
  if (step.kind === "update" && head) {
    await putCheckpoint(db, { ...head, script: step.script, sha256, sizeBytes, lastWriteAt: now });
    rememberContent(head.checkpointId, sha256, input.text);
    return { nodeId };
  }
  const row: VersionCheckpointRow = {
    checkpointId: createChatMessageUlid(now),
    runId: run.id,
    nodeId,
    seq: (head?.seq ?? -1) + 1,
    openedAt: now,
    lastWriteAt: now,
    name,
    restoredFrom,
    sha256,
    script: step.script,
    sizeBytes,
    versionId: null,
  };
  await putCheckpoint(db, row);
  rememberContent(row.checkpointId, sha256, input.text);
  return { nodeId };
}

/**
 * The room's `latest` base with its text. A base background body sync stored
 * as a sidecar gets its text now, once, and is written back (#3307). A sidecar
 * that cannot be read leaves the room without a base, as before.
 */
async function readLatestBaseText(
  db: WgwOfflineDatabase,
  room: string,
): Promise<VersionCheckpointBaseRow | undefined> {
  const latest = await readLatestBase(db, room);
  if (!latest?.sidecar) return latest;
  const { sidecar, ...base } = latest;
  let text: string;
  try {
    text = await textOfSidecar(room, sidecar);
  } catch (error) {
    console.warn("[versions] pinned file base unavailable", error);
    return undefined;
  }
  const row = { ...base, text, baseSha256: await sha256Hex(text) };
  await writeLatestBase(db, row);
  return row;
}

/**
 * Contents of recent checkpoints, so a capture does not replay the whole run
 * on every edit. Keyed by id and hash, so a rewritten head never matches an
 * old entry; a miss replays from the base.
 */
const recentContents = new Map<string, string>();
const RECENT_CONTENTS_KEPT = 4;

function contentKey(checkpointId: string, sha256: string): string {
  return `${checkpointId}:${sha256}`;
}

function rememberContent(checkpointId: string, sha256: string, text: string): void {
  const key = contentKey(checkpointId, sha256);
  recentContents.delete(key);
  recentContents.set(key, text);
  while (recentContents.size > RECENT_CONTENTS_KEPT) {
    recentContents.delete(recentContents.keys().next().value!);
  }
}

function lastContents(
  baseText: string,
  checkpoints: VersionCheckpointRow[],
): { headContent: string; previousContent: string } {
  const head = checkpoints.at(-1);
  const previous = checkpoints.at(-2);
  const headHit = head ? recentContents.get(contentKey(head.checkpointId, head.sha256)) : baseText;
  const previousHit = previous
    ? recentContents.get(contentKey(previous.checkpointId, previous.sha256))
    : baseText;
  if (headHit !== undefined && previousHit !== undefined) {
    return { headContent: headHit, previousContent: previousHit };
  }
  const contents = replayCheckpoints(baseText, checkpoints);
  return {
    headContent: contents.at(-1) ?? baseText,
    previousContent: contents.at(-2) ?? baseText,
  };
}

/** For unit tests only. */
export function resetOfflineCaptureMemoForTests(): void {
  recentContents.clear();
}

/**
 * An offline restore (spec § Recording, Restore labels): the text before it
 * is captured first, so it stays a version, then the restored text is its own
 * checkpoint with `restoredFrom`. It never rides on a later edit.
 */
export async function recordOfflineRestoreCheckpoint(input: {
  room: string;
  nodeId: string | null | undefined;
  textBefore: string;
  textAfter: string;
  restoredFrom: string;
  now?: number;
}): Promise<CaptureResult> {
  const { textBefore, textAfter, restoredFrom, ...rest } = input;
  const before = await captureOfflineCheckpoint({ ...rest, text: textBefore });
  if (before === "no-base" || before === "no-account") return before;
  return captureOfflineCheckpoint({ ...rest, text: textAfter, restoredFrom });
}

/** Names the current offline text: the head is sealed under `name`. */
export function nameOfflineCheckpoint(input: {
  room: string;
  nodeId: string | null | undefined;
  text: string;
  name: string;
  now?: number;
}): Promise<CaptureResult> {
  return captureOfflineCheckpoint(input);
}
