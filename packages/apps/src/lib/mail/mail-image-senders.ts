import { useEffect, useSyncExternalStore } from "react";
import type {
  MailImageSender,
  MailImageSenders,
  MailImageSendersState,
} from "@/lib/models/mail-types";

/** Where the list lives: the server, plus an optional copy on the device for offline. */
export type MailImageSendersTransport = {
  list: () => Promise<MailImageSender[]>;
  add: (address: string) => Promise<MailImageSender>;
  remove: (id: string) => Promise<void>;
  readCached?: () => Promise<MailImageSender[] | null>;
  writeCached?: (senders: readonly MailImageSender[]) => Promise<void>;
};

const PENDING_PREFIX = "pending:";

export function normaliseMailSenderAddress(address: string): string {
  return address.trim().toLowerCase();
}

/** True when the sender is on the list (addresses compare lower-case). */
export function mailSenderAllowed(state: MailImageSendersState, address: string | undefined) {
  if (!address) return false;
  const wanted = normaliseMailSenderAddress(address);
  return state.senders.some((sender) => sender.address === wanted);
}

/**
 * The allow list as a small store: read once (device copy first, then the server), updated at
 * once on add and remove, rolled back when the server refuses. No per-message requests.
 */
export function createMailImageSendersStore(
  transport: MailImageSendersTransport,
): MailImageSenders {
  let state: MailImageSendersState = { senders: [], loaded: false };
  let started = false;
  const listeners = new Set<() => void>();

  const set = (senders: readonly MailImageSender[], loaded = true) => {
    state = { senders: [...senders].sort((a, b) => a.address.localeCompare(b.address)), loaded };
    for (const listener of listeners) listener();
  };
  const persist = () => {
    const kept = state.senders.filter((sender) => !sender.id.startsWith(PENDING_PREFIX));
    void transport.writeCached?.(kept).catch(() => {});
  };

  const ensureLoaded = () => {
    if (started) return;
    started = true;
    void (async () => {
      const cached = await transport.readCached?.().catch(() => null);
      if (cached && !state.loaded) set(cached);
      try {
        set(await transport.list());
        persist();
      } catch {
        // Offline or a failed read: the device copy (or an empty list) stays; asked again next load.
        if (!state.loaded) set([]);
        started = false;
      }
    })();
  };

  const add = async (address: string) => {
    const wanted = normaliseMailSenderAddress(address);
    if (state.senders.some((sender) => sender.address === wanted)) return;
    const pending = { id: `${PENDING_PREFIX}${wanted}`, address: wanted };
    set([...state.senders, pending], state.loaded);
    try {
      const row = await transport.add(wanted);
      set([...state.senders.filter((sender) => sender.id !== pending.id), row], state.loaded);
      persist();
    } catch (error) {
      set(
        state.senders.filter((sender) => sender.id !== pending.id),
        state.loaded,
      );
      throw error;
    }
  };

  const remove = async (id: string) => {
    const gone = state.senders.find((sender) => sender.id === id);
    if (!gone) return;
    set(
      state.senders.filter((sender) => sender.id !== id),
      state.loaded,
    );
    try {
      await transport.remove(id);
      persist();
    } catch (error) {
      set([...state.senders, gone], state.loaded);
      throw error;
    }
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensureLoaded,
    add,
    remove,
  };
}

/** A list kept in memory: stories, tests and a build without an API. */
export function createMemoryMailImageSenders(initial: readonly string[] = []): MailImageSenders {
  let next = 1;
  let rows: MailImageSender[] = initial.map((address) => ({
    id: String(next++),
    address: normaliseMailSenderAddress(address),
  }));
  return createMailImageSendersStore({
    list: async () => rows,
    add: async (address) => {
      const row = { id: String(next++), address };
      rows = [...rows, row];
      return row;
    },
    remove: async (id) => {
      rows = rows.filter((row) => row.id !== id);
    },
  });
}

const EMPTY: MailImageSendersState = { senders: [], loaded: false };
const NO_SUBSCRIPTION = () => () => {};

/** The list, read once per session when first used. Without a store: empty. */
export function useMailImageSenders(store: MailImageSenders | undefined): MailImageSendersState {
  useEffect(() => store?.ensureLoaded(), [store]);
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? (() => EMPTY),
    store?.getSnapshot ?? (() => EMPTY),
  );
}
