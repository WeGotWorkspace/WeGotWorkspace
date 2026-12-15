import { crossTabTopic } from "@/lib/offline/core/cross-tab-topic";
import { withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import {
  copyAppMemoryToDurable,
  discardAppMemory,
  wipeAllMemory,
  type CopyUndo,
} from "@/lib/offline/core/memory-offline-data";
import { MEMORY_TAB_ID, otherMemoryTabIds } from "@/lib/offline/core/memory-tab-presence";
import {
  setStorageMode,
  storagePolicy,
  type StorageApp,
  type StorageMode,
} from "@/lib/offline/core/storage-policy";

/**
 * Changing an app's mode while it holds changes only in memory (#2642). Raising `off` to `lean`
 * or `full` must never drop an edit that exists only in a tab: every tab that holds memory
 * copies it into the durable backend first, and only when all copies are there is the mode
 * saved and the memory discarded. Each tab copies twice before the mode is saved (prepare, then
 * commit, so an edit that landed in between is in the second copy); if any copy fails the mode
 * stays `off`, every copy is undone and every tab keeps its memory. Every copy runs while the
 * mode is still `off`: once it is saved, other tabs write the durable database, and nothing may
 * be copied over it. A `finalize` after the save only discards memory.
 */

type Message =
  | { kind: "prepare"; requestId: string; app: StorageApp; from: string }
  | { kind: "ack"; requestId: string; from: string; ok: boolean }
  | { kind: "commit"; requestId: string; app: StorageApp }
  | { kind: "finalize"; requestId: string; app: StorageApp }
  | { kind: "abort"; requestId: string }
  | { kind: "wipe"; requestId: string; from: string };

function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false;
  const message = value as { kind?: unknown; requestId?: unknown };
  return (
    typeof message.requestId === "string" &&
    (message.kind === "prepare" ||
      message.kind === "ack" ||
      message.kind === "commit" ||
      message.kind === "finalize" ||
      message.kind === "abort" ||
      message.kind === "wipe")
  );
}

/** The channel of mode changes; a test plays several tabs with one channel name each. */
export function storageModeTopic(channelName = "wgw-storage-mode-change") {
  return crossTabTopic<Message>(channelName, isMessage);
}

const topic = storageModeTopic();

/** What a tab needs to take part: swappable so a test can play several tabs. */
export type StorageModeTab = {
  id: string;
  copyToDurable: (app: StorageApp) => Promise<CopyUndo>;
  discardMemory: (app: StorageApp) => Promise<void>;
  /** Drop everything this tab holds in memory without copying it (sign-out). */
  wipeMemory?: () => Promise<void>;
};

export type StorageModeChangeDeps = {
  self: StorageModeTab;
  topic: typeof topic;
  otherTabIds: () => Promise<string[]>;
  /** How long to wait for every other tab to report its copy. */
  ackTimeoutMs: number;
  applyMode: (app: StorageApp, mode: StorageMode) => void;
  readMode: (app: StorageApp) => StorageMode;
};

const realTab: StorageModeTab = {
  id: MEMORY_TAB_ID,
  copyToDurable: copyAppMemoryToDurable,
  discardMemory: discardAppMemory,
  wipeMemory: wipeAllMemory,
};

export type StorageModeChangeResult =
  { ok: true } | { ok: false; reason: "copy-failed" | "tab-unreachable"; detail?: string };

/** The id a tab answers a `commit` under, so its ack is not mistaken for the prepare ack. */
const commitAckId = (requestId: string) => `${requestId}:commit`;

/**
 * A tab's side of the protocol. `prepare` copies and keeps the undo; `commit` copies once more
 * (an edit may have landed since) and answers; `finalize`, after the mode is saved, only
 * discards (outbox rows written since the last copy move to the durable outbox); `abort` undoes the copies. A failed copy keeps the memory: the change
 * is still held in this tab and still counted as unsaved.
 */
export function startStorageModeResponder(
  tab: StorageModeTab,
  channel: typeof topic = topic,
): () => void {
  const undos = new Map<string, CopyUndo>();
  // Requests whose copy is still running, and those aborted meanwhile: a copy that settles after
  // its abort undoes itself, as nobody else will.
  const copying = new Set<string>();
  const aborted = new Set<string>();
  const pendingFirst = new Map<string, CopyUndo>();
  const undoPending = async (requestId: string) => {
    const late = pendingFirst.get(requestId);
    pendingFirst.delete(requestId);
    await late?.().catch(() => undefined);
  };
  const copy = async (message: { requestId: string; app: StorageApp }) => {
    copying.add(message.requestId);
    try {
      const undo = await tab.copyToDurable(message.app);
      if (aborted.has(message.requestId)) {
        await undo().catch(() => undefined);
        return null;
      }
      return undo;
    } finally {
      copying.delete(message.requestId);
      aborted.delete(message.requestId);
    }
  };
  return channel.subscribe((message) => {
    void (async () => {
      if (message.kind === "prepare" && message.from !== tab.id) {
        // A repeated prepare (sent for a tab that joined late) must not replace this tab's undo:
        // a tab that already copied only answers again.
        if (copying.has(message.requestId)) return;
        if (undos.has(message.requestId)) {
          channel.publish(
            { kind: "ack", requestId: message.requestId, from: tab.id, ok: true },
            { otherTabsOnly: true },
          );
          return;
        }
        try {
          const undo = await copy(message);
          if (!undo) return;
          undos.set(message.requestId, undo);
          channel.publish(
            { kind: "ack", requestId: message.requestId, from: tab.id, ok: true },
            { otherTabsOnly: true },
          );
        } catch {
          channel.publish(
            { kind: "ack", requestId: message.requestId, from: tab.id, ok: false },
            { otherTabsOnly: true },
          );
        }
      } else if (message.kind === "commit") {
        const first = undos.get(message.requestId);
        if (!first) return;
        let ok = true;
        try {
          const second = await copy(message);
          if (!second) {
            await undoPending(message.requestId);
            return;
          }
          undos.set(message.requestId, async () => {
            await second().catch(() => undefined);
            await first();
          });
        } catch {
          ok = false;
          await undoPending(message.requestId);
        }
        channel.publish(
          { kind: "ack", requestId: commitAckId(message.requestId), from: tab.id, ok },
          { otherTabsOnly: true },
        );
      } else if (message.kind === "finalize") {
        if (!undos.has(message.requestId)) return;
        undos.delete(message.requestId);
        try {
          await tab.discardMemory(message.app);
        } catch {
          // The memory stays; the unsaved state keeps saying so.
        }
      } else if (message.kind === "wipe") {
        if (message.from === tab.id) return;
        let ok = true;
        try {
          await tab.wipeMemory?.();
        } catch {
          ok = false;
        }
        channel.publish(
          { kind: "ack", requestId: message.requestId, from: tab.id, ok },
          { otherTabsOnly: true },
        );
      } else if (message.kind === "abort") {
        const undo = undos.get(message.requestId);
        undos.delete(message.requestId);
        // A commit copy still running undoes itself first, then the prepare copy: its snapshot
        // holds the prepare copy's rows, so undoing the prepare copy first would be put back.
        if (copying.has(message.requestId)) {
          aborted.add(message.requestId);
          if (undo) pendingFirst.set(message.requestId, undo);
          return;
        }
        await undo?.().catch(() => undefined);
      }
    })();
  });
}

let responderStarted = false;

/** Start this tab's responder once. Called when the tab first keeps data in memory. */
export function ensureStorageModeResponder(): void {
  if (responderStarted) return;
  responderStarted = true;
  startStorageModeResponder(realTab);
}

type AckResult =
  { ok: true } | { ok: false; reason: "copy-failed" | "tab-unreachable"; detail: string };

function collectAcks(
  deps: StorageModeChangeDeps,
  requestId: string,
  expected: ReadonlySet<string>,
): Promise<AckResult> {
  return new Promise((resolve) => {
    const seen = new Set<string>();
    let settled = false;
    const finish = (result: AckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(result);
    };
    const timer = setTimeout(
      () =>
        finish({ ok: false, reason: "tab-unreachable", detail: "A tab did not answer in time." }),
      deps.ackTimeoutMs,
    );
    const unsubscribe = deps.topic.subscribe((message) => {
      if (message.kind !== "ack" || message.requestId !== requestId) return;
      if (!message.ok) {
        return finish({
          ok: false,
          reason: "copy-failed",
          detail: `Tab ${message.from} could not copy.`,
        });
      }
      seen.add(message.from);
      if ([...expected].every((id) => seen.has(id))) finish({ ok: true });
    });
    if (expected.size === 0) finish({ ok: true });
  });
}

async function raiseFromOff(
  app: StorageApp,
  mode: StorageMode,
  deps: StorageModeChangeDeps,
): Promise<StorageModeChangeResult> {
  const requestId = crypto.randomUUID();
  const undos: CopyUndo[] = [];
  const abort = async (result: StorageModeChangeResult): Promise<StorageModeChangeResult> => {
    deps.topic.publish({ kind: "abort", requestId }, { otherTabsOnly: true });
    for (const undo of undos.reverse()) await undo().catch(() => undefined);
    return result;
  };
  try {
    undos.push(await deps.self.copyToDurable(app));
  } catch (error) {
    return abort({ ok: false, reason: "copy-failed", detail: String(error) });
  }
  const others = new Set(await deps.otherTabIds());
  const prepared = collectAcks(deps, requestId, others);
  deps.topic.publish(
    { kind: "prepare", requestId, app, from: deps.self.id },
    { otherTabsOnly: true },
  );
  const prepare = await prepared;
  if (!prepare.ok) return abort(prepare);

  // The final copy, still in mode `off`: reads and writes keep going to memory until every tab
  // has its copy, so no edit lands in the durable backend underneath it.
  const committed = collectAcks(deps, commitAckId(requestId), others);
  deps.topic.publish({ kind: "commit", requestId, app }, { otherTabsOnly: true });
  try {
    undos.push(await deps.self.copyToDurable(app));
  } catch (error) {
    return abort({ ok: false, reason: "copy-failed", detail: String(error) });
  }
  const commit = await committed;
  if (!commit.ok) return abort(commit);

  // A tab that started holding memory since `others` was read has not copied: bring it through
  // both copies too, still in mode `off`, until a fresh listing is covered.
  const covered = new Set(others);
  for (;;) {
    const late = new Set((await deps.otherTabIds()).filter((id) => !covered.has(id)));
    if (late.size === 0) break;
    const latePrepared = collectAcks(deps, requestId, late);
    deps.topic.publish(
      { kind: "prepare", requestId, app, from: deps.self.id },
      { otherTabsOnly: true },
    );
    const latePrepare = await latePrepared;
    if (!latePrepare.ok) return abort(latePrepare);
    const lateCommitted = collectAcks(deps, commitAckId(requestId), late);
    deps.topic.publish({ kind: "commit", requestId, app }, { otherTabsOnly: true });
    const lateCommit = await lateCommitted;
    if (!lateCommit.ok) return abort(lateCommit);
    for (const id of late) covered.add(id);
  }

  deps.applyMode(app, mode);
  deps.topic.publish({ kind: "finalize", requestId, app }, { otherTabsOnly: true });
  try {
    await deps.self.discardMemory(app);
  } catch {
    // The mode is saved; what could not be discarded stays in memory and stays counted.
  }
  return { ok: true };
}

/**
 * Sign-out on a shared device: every other tab that holds memory drops it too, and this waits
 * until they have, so a tab left open cannot keep or sync the previous account's rooms and
 * outbox. Best effort: a tab that does not answer in time is not waited for any longer.
 */
export async function wipeOtherMemoryTabs(
  deps: Pick<
    StorageModeChangeDeps,
    "self" | "topic" | "otherTabIds" | "ackTimeoutMs"
  > = defaultDeps,
): Promise<StorageModeChangeResult> {
  const others = new Set(await deps.otherTabIds());
  if (others.size === 0) return { ok: true };
  const requestId = crypto.randomUUID();
  const done = collectAcks(deps as StorageModeChangeDeps, requestId, others);
  deps.topic.publish({ kind: "wipe", requestId, from: deps.self.id }, { otherTabsOnly: true });
  return done;
}

const defaultDeps: StorageModeChangeDeps = {
  self: realTab,
  topic,
  otherTabIds: otherMemoryTabIds,
  ackTimeoutMs: 5_000,
  applyMode: (app, mode) => void setStorageMode(app, mode),
  readMode: (app) => storagePolicy(app).mode,
};

/**
 * Set an app's mode. Raising it from `off` goes through the copy-before-discard protocol above;
 * every other change is just a write of the setting (lowering is the wipe's business, with its
 * own confirm). Mode changes of one app at a time, across tabs.
 */
export function changeStorageMode(
  app: StorageApp,
  mode: StorageMode,
  deps: StorageModeChangeDeps = defaultDeps,
): Promise<StorageModeChangeResult> {
  return withCrossTabLock(`wgw-storage-mode:${app}`, async () => {
    const current = deps.readMode(app);
    if (current === mode) return { ok: true } as const;
    if (current !== "off") {
      deps.applyMode(app, mode);
      return { ok: true } as const;
    }
    if (mode === "off") return { ok: true } as const;
    return raiseFromOff(app, mode, deps);
  });
}
