import { crossTabTopic } from "@/lib/offline/core/cross-tab-topic";
import { STORAGE_APPS } from "@/lib/offline/core/storage-policy";
import { getUnsavedInMemory } from "@/lib/offline/core/unsaved-in-memory";
import { MEMORY_TAB_ID, otherMemoryTabIds } from "@/lib/offline/core/memory-tab-presence";

/**
 * Sign-out clears the memory of every tab (#2642). An app in mode `off` keeps its rows, outbox
 * and collab rooms in the memory of the tab that opened them, so the tab that signs out must
 * make the others drop theirs too, and wait for them: a tab that kept its memory could still
 * sync the previous account's changes after the sign-out.
 */

type Message =
  | { kind: "wipe"; requestId: string; from: string }
  | { kind: "wiped"; requestId: string; from: string; ok: boolean }
  | { kind: "count"; requestId: string; from: string }
  | { kind: "counted"; requestId: string; from: string; count: number };

function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false;
  const message = value as { kind?: unknown; requestId?: unknown };
  return (
    typeof message.requestId === "string" &&
    (message.kind === "wipe" ||
      message.kind === "wiped" ||
      message.kind === "count" ||
      message.kind === "counted")
  );
}

export function memoryWipeTopic(channelName = "wgw-memory-wipe") {
  return crossTabTopic<Message>(channelName, isMessage);
}

const topic = memoryWipeTopic();

/**
 * A tab's side: answer how many unsaved changes it holds (the sign-out screen is a page of its
 * own and cannot see another tab's memory), and wipe this tab's memory when another tab signs out.
 */
export function startMemoryWipeResponder(
  wipe: () => Promise<void>,
  tabId: string = MEMORY_TAB_ID,
  channel: typeof topic = topic,
  countUnsaved: () => number = () => 0,
): () => void {
  return channel.subscribe((message) => {
    if (message.kind === "count" && message.from !== tabId) {
      channel.publish(
        { kind: "counted", requestId: message.requestId, from: tabId, count: countUnsaved() },
        { otherTabsOnly: true },
      );
      return;
    }
    if (message.kind !== "wipe" || message.from === tabId) return;
    void wipe().then(
      () =>
        channel.publish(
          { kind: "wiped", requestId: message.requestId, from: tabId, ok: true },
          { otherTabsOnly: true },
        ),
      () =>
        channel.publish(
          { kind: "wiped", requestId: message.requestId, from: tabId, ok: false },
          { otherTabsOnly: true },
        ),
    );
  });
}

let responderStarted = false;

/** Start this tab's responder once. Called when the tab first keeps data in memory. */
export function ensureMemoryWipeResponder(): void {
  if (responderStarted) return;
  responderStarted = true;
  startMemoryWipeResponder(
    async () => {
      const { wipeAllMemory } = await import("@/lib/offline/core/memory-offline-data");
      await wipeAllMemory();
    },
    MEMORY_TAB_ID,
    topic,
    () => STORAGE_APPS.reduce((sum, app) => sum + getUnsavedInMemory(app).count, 0),
  );
}

export type MemoryWipeDeps = {
  channel: typeof topic;
  tabId: string;
  otherTabIds: () => Promise<string[]>;
  timeoutMs: number;
};

const defaultDeps: MemoryWipeDeps = {
  channel: topic,
  tabId: MEMORY_TAB_ID,
  otherTabIds: otherMemoryTabIds,
  timeoutMs: 5_000,
};

/**
 * Ask every other tab that holds memory to drop it, and wait until each has. Resolves false when
 * a tab failed or did not answer in time: sign-out goes on, the tab keeps what it has.
 */
export async function wipeMemoryInOtherTabs(deps: Partial<MemoryWipeDeps> = {}): Promise<boolean> {
  const { channel, tabId, otherTabIds, timeoutMs } = { ...defaultDeps, ...deps };
  const expected = new Set(await otherTabIds());
  if (expected.size === 0) return true;
  const requestId = crypto.randomUUID();
  return new Promise<boolean>((resolve) => {
    const seen = new Set<string>();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const unsubscribe = channel.subscribe((message) => {
      if (message.kind !== "wiped" || message.requestId !== requestId) return;
      if (!message.ok) return finish(false);
      seen.add(message.from);
      if ([...expected].every((id) => seen.has(id))) finish(true);
    });
    channel.publish({ kind: "wipe", requestId, from: tabId }, { otherTabsOnly: true });
  });
}

/**
 * Unsaved changes the other tabs of this browser hold in memory. A tab that never answers counts
 * as none, after the timeout: the count is a warning, and the tab's own warning on close stays.
 */
export async function countUnsavedInOtherTabs(deps: Partial<MemoryWipeDeps> = {}): Promise<number> {
  const { channel, tabId, otherTabIds, timeoutMs } = { ...defaultDeps, ...deps };
  const expected = new Set(await otherTabIds());
  if (expected.size === 0) return 0;
  const requestId = crypto.randomUUID();
  return new Promise<number>((resolve) => {
    const seen = new Map<string, number>();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve([...seen.values()].reduce((sum, n) => sum + n, 0));
    };
    const timer = setTimeout(finish, timeoutMs);
    const unsubscribe = channel.subscribe((message) => {
      if (message.kind !== "counted" || message.requestId !== requestId) return;
      seen.set(message.from, message.count);
      if ([...expected].every((id) => seen.has(id))) finish();
    });
    channel.publish({ kind: "count", requestId, from: tabId }, { otherTabsOnly: true });
  });
}
