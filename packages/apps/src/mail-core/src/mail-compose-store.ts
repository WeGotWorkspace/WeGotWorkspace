import { useRef, useState, useSyncExternalStore, type SetStateAction } from "react";
import type { MailComposeDraft } from "@/mail-core/src/mail-compose-model";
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

/** True when two drafts differ in more than the text: the editor shows the text by itself. */
function draftFieldsChanged(a: MailComposeDraft, b: MailComposeDraft): boolean {
  for (const key of Object.keys(b) as (keyof MailComposeDraft)[]) {
    if (key === "html" || key === "text") continue;
    if (a[key] !== b[key]) return true;
  }
  return Object.keys(a).length !== Object.keys(b).length;
}

/**
 * The compose state for the compose window. Typing in the text changes nothing it shows (the
 * editor holds the text), so the window renders again only for recipients, subject, files,
 * From, signature and the save state (and why a save failed). The `html` and `text` it sees can be behind: read the
 * latest draft from `store.current`.
 */
export function useMailComposeView(store: MailComposeStore): MailComposeState | null {
  const last = useRef<MailComposeState | null>(null);
  const read = () => {
    const state = store.current;
    const prev = last.current;
    if (
      state &&
      prev &&
      prev.sessionKey === state.sessionKey &&
      prev.saveState === state.saveState &&
      prev.saveError === state.saveError &&
      prev.draftThreadId === state.draftThreadId &&
      !draftFieldsChanged(prev.draft, state.draft)
    ) {
      return prev;
    }
    return (last.current = state);
  };
  return useSyncExternalStore(store.subscribe, read);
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
