import { captureOfflineCheckpoint } from "@/lib/versions/offline-checkpoint-capture";
import { ensureOfflineCheckpointSyncListener } from "@/lib/versions/offline-checkpoint-sync";

/**
 * Turns offline edits of an open collab file into checkpoint captures
 * (Epic #2399, chunk C). An edit arms one capture `CAPTURE_DELAY_MS` later;
 * edits in between ride on it, so steady typing captures every few seconds
 * and the rolling-head rules (not this delay) decide the checkpoints.
 */
export const CAPTURE_DELAY_MS = 3000;

type PendingCapture = {
  timer: ReturnType<typeof setTimeout>;
  nodeId: string | null | undefined;
  getText: () => string;
};

const pending = new Map<string, PendingCapture>();

/** An edit while the browser is offline. `getText` reads the stored-text form. */
export function noteOfflineCollabEdit(input: {
  room: string;
  nodeId: string | null | undefined;
  getText: () => string;
}): void {
  // Upload when the connection comes back, even if no save follows in this tab.
  ensureOfflineCheckpointSyncListener();
  const existing = pending.get(input.room);
  if (existing) {
    existing.getText = input.getText;
    existing.nodeId = input.nodeId ?? existing.nodeId;
    return;
  }
  const entry: PendingCapture = {
    nodeId: input.nodeId,
    getText: input.getText,
    timer: setTimeout(() => void runCapture(input.room), CAPTURE_DELAY_MS),
  };
  pending.set(input.room, entry);
}

async function runCapture(room: string): Promise<void> {
  const entry = pending.get(room);
  if (!entry) return;
  pending.delete(room);
  clearTimeout(entry.timer);
  let text: string;
  try {
    text = entry.getText();
  } catch (error) {
    console.warn("[versions] offline checkpoint text unavailable", error);
    return;
  }
  try {
    await captureOfflineCheckpoint({ room, nodeId: entry.nodeId, text });
  } catch (error) {
    console.warn("[versions] offline checkpoint capture failed", error);
  }
}

/** Captures pending edits now: before a save closes the run, or before an upload. */
export async function flushOfflineCollabEdits(room?: string): Promise<void> {
  const rooms = room === undefined ? [...pending.keys()] : pending.has(room) ? [room] : [];
  await Promise.all(rooms.map((each) => runCapture(each)));
}

/** For unit tests only. */
export function resetOfflineCollabEditsForTests(): void {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
}
