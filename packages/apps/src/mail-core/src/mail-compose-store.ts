import { useRef, useState, useSyncExternalStore, type SetStateAction } from "react";
import type { MailComposeState } from "@/mail-core/src/use-mail-compose";

/**
 * The open draft lives outside React state, so a keystroke re-renders the compose window only,
 * not the whole workspace (list, conversation, sidebar). `current` is always the latest draft.
 */
export type MailComposeStore = {
  current: MailComposeState | null;
  set: (next: SetStateAction<MailComposeState | null>) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createMailComposeStore(): MailComposeStore {
  const listeners = new Set<() => void>();
  const store: MailComposeStore = {
    current: null,
    set(next) {
      const value = typeof next === "function" ? next(store.current) : next;
      if (value === store.current) return;
      store.current = value;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

/** One store for the life of the component. */
export function useMailComposeStoreInstance(): MailComposeStore {
  const [store] = useState(createMailComposeStore);
  return store;
}

/** The whole compose state: for the compose window, which shows every keystroke. */
export function useMailComposeState(store: MailComposeStore): MailComposeState | null {
  return useSyncExternalStore(store.subscribe, () => store.current);
}

/** What the workspace needs of the open draft: changes when a draft opens, closes or changes From. */
export type MailComposeSession = { sessionKey: string; accountId: string };

export function useMailComposeSession(store: MailComposeStore): MailComposeSession | null {
  const last = useRef<MailComposeSession | null>(null);
  const read = () => {
    const state = store.current;
    if (!state) return (last.current = null);
    const prev = last.current;
    if (prev?.sessionKey === state.sessionKey && prev.accountId === state.draft.accountId) {
      return prev;
    }
    return (last.current = { sessionKey: state.sessionKey, accountId: state.draft.accountId });
  };
  return useSyncExternalStore(store.subscribe, read);
}
