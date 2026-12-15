import { crossTabTopic } from "@/lib/offline/core/cross-tab-topic";
import { withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import {
  copyAppMemoryToDurable,
  discardAppMemory,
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
 * saved and the memory discarded. If any copy fails the mode stays `off` and every tab keeps
 * its memory.
 */

type Message =
  | { kind: "prepare"; requestId: string; app: StorageApp; from: string }
  | { kind: "ack"; requestId: string; from: string; ok: boolean }
  | { kind: "commit"; requestId: string; app: StorageApp }
  | { kind: "abort"; requestId: string };

function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false;
  const message = value as { kind?: unknown; requestId?: unknown };
  return (
    typeof message.requestId === "string" &&
    (message.kind === "prepare" ||
      message.kind === "ack" ||
      message.kind === "commit" ||
      message.kind === "abort")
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
};

export type StorageModeChangeResult =
  { ok: true } | { ok: false; reason: "copy-failed" | "tab-unreachable"; detail?: string };

/**
 * A tab's side of the protocol. `prepare` copies and keeps the undo; `commit` copies once more
 * (an edit may have landed since) and discards; `abort` undoes the copy. A failed final copy
 * keeps the memory: the change is still held in this tab and still counted as unsaved.
 */
export function startStorageModeResponder(
  tab: StorageModeTab,
  channel: typeof topic = topic,
): () => void {
  const undos = new Map<string, CopyUndo>();
  return channel.subscribe((message) => {
    void (async () => {
      if (message.kind === "prepare" && message.from !== tab.id) {
        try {
          undos.set(message.requestId, await tab.copyToDurable(message.app));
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
        if (!undos.has(message.requestId)) return;
        undos.delete(message.requestId);
        try {
          await tab.copyToDurable(message.app);
          await tab.discardMemory(message.app);
        } catch {
          // The memory stays; the unsaved state keeps saying so.
        }
      } else if (message.kind === "abort") {
        const undo = undos.get(message.requestId);
        undos.delete(message.requestId);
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

function collectAcks(
  deps: StorageModeChangeDeps,
  requestId: string,
  expected: ReadonlySet<string>,
): Promise<{ ok: boolean; detail?: string }> {
  return new Promise((resolve) => {
    const seen = new Set<string>();
    let settled = false;
    const finish = (result: { ok: boolean; detail?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, detail: "A tab did not answer in time." }),
      deps.ackTimeoutMs,
    );
    const unsubscribe = deps.topic.subscribe((message) => {
      if (message.kind !== "ack" || message.requestId !== requestId) return;
      if (!message.ok) return finish({ ok: false, detail: `Tab ${message.from} could not copy.` });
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
  let undoOwn: CopyUndo;
  try {
    undoOwn = await deps.self.copyToDurable(app);
  } catch (error) {
    return { ok: false, reason: "copy-failed", detail: String(error) };
  }
  const others = new Set(await deps.otherTabIds());
  const acks = collectAcks(deps, requestId, others);
  deps.topic.publish(
    { kind: "prepare", requestId, app, from: deps.self.id },
    { otherTabsOnly: true },
  );
  const result = await acks;
  if (!result.ok) {
    deps.topic.publish({ kind: "abort", requestId }, { otherTabsOnly: true });
    await undoOwn().catch(() => undefined);
    const copyFailed = result.detail?.includes("could not copy");
    return {
      ok: false,
      reason: copyFailed ? "copy-failed" : "tab-unreachable",
      detail: result.detail,
    };
  }
  deps.applyMode(app, mode);
  deps.topic.publish({ kind: "commit", requestId, app }, { otherTabsOnly: true });
  try {
    await deps.self.copyToDurable(app);
    await deps.self.discardMemory(app);
  } catch {
    // The mode is saved; what could not be copied stays in memory and stays counted.
  }
  return { ok: true };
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
