import { useCallback, useEffect, useRef, useState } from "react";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { useConnectivity } from "@/hooks/use-connectivity";
import { useContactsLiveInbound } from "@/lib/offline/contacts/use-contacts-live-inbound";
import {
  readContactsBootstrapFromCache,
  readContactsColdDownload,
} from "@/lib/offline/contacts/contacts-offline-store";
import {
  ensureContactsDownloaded,
  refreshCachedContacts,
} from "@/lib/offline/contacts/contacts-hybrid-operations";
import { subscribeContactsCacheChanged } from "@/lib/offline/contacts/contacts-cache-changed";
import { createSharedStore, useStoreSelector } from "@/lib/offline/core/shared-store";
import {
  EMPTY_CALENDAR_CONTACTS,
  type CalendarContactsSnapshot,
  type CalendarContactsStore,
} from "@/calendar-core/src/calendar-contact-cards-context";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";

const selectCacheComplete = (snapshot: CalendarContactsSnapshot) => snapshot.cacheComplete;

export type CalendarContactInviteesState = {
  /**
   * The cached cards and address books. A first-download page lands here, not in the
   * Calendar root's state, so only the invitee picker and the Birthdays overlay react.
   */
  store: CalendarContactsStore;
  refreshCards: () => void;
  /** The Contacts first download in this browser is finished. */
  cacheComplete: boolean;
  /**
   * Starts or joins the shared, paced Contacts first download (Birthdays, #2934). Unlike
   * `refreshCards` it is not tied to a load generation: the cache-changed topic re-reads.
   */
  startDownload: () => void;
};

/**
 * Invitee suggestions come from the Contacts app's offline cache, which its
 * paced first download and live sync keep current. Calendar never downloads
 * the whole address book itself: that doubled the Contacts download as an
 * unpaced burst (shared hosting traffic budget). Without a cache the list
 * starts empty; teammates and a typed email still work.
 *
 * Typing in the invitee search re-reads the cache, which the Contacts live
 * inbound sync keeps current (mounted below, one syncing tab per browser).
 * When this browser has no complete contacts cache, a search starts (or
 * joins) the shared Contacts first download: paced, in large photo-less
 * pages, once for every app. A search during that download shows what is
 * cached so far; this resolves with the cards once the download is done.
 */
export async function refreshCalendarContactCards(username: string): Promise<ContactCard[] | null> {
  const account = username.trim();
  if (!account) return null;
  const cached = await readContactsBootstrapFromCache(account);
  if (cached && !(await readContactsColdDownload(account))) return cached.data.cards;
  try {
    await ensureContactsDownloaded();
  } catch {
    // Keep what is cached; the next search tries again. Null means "do not replace".
    return null;
  }
  return (await readContactsBootstrapFromCache(account))?.data.cards ?? null;
}

export function useCalendarContactInvitees(username?: string): CalendarContactInviteesState {
  const [store] = useState(() => createSharedStore(EMPTY_CALENDAR_CONTACTS));
  // A cache exists and its first download is finished, so sync tokens are stored.
  const cacheComplete = useStoreSelector(store, selectCacheComplete);
  const loadGen = useRef(0);
  const { online } = useConnectivity();
  const account = username?.trim() ?? "";

  const rereadCache = useCallback(async () => {
    if (!account) return;
    const cached = await readContactsBootstrapFromCache(account);
    if (cached) store.set({ ...store.get(), ...contactsOf(cached.data) });
  }, [account, store]);

  const readCacheState = useCallback(
    async (gen: number) => {
      const cached = await readContactsBootstrapFromCache(account);
      const coldDownload = cached ? await readContactsColdDownload(account) : null;
      if (loadGen.current !== gen) return;
      // Keeps the cards a sync page did not change, and renders nothing here (#3270).
      const prev = store.get();
      store.set({
        ...(cached ? contactsOf(cached.data) : prev),
        cacheComplete: Boolean(cached) && !coldDownload,
      });
    },
    [account, store],
  );

  // The live adapter starts from the server's current state, not the stored
  // tokens: catch the cache up once, as the Contacts app does, then re-read it.
  useEffect(() => {
    if (!account || !cacheComplete || !online || !wgwLiveApiEnabled()) return;
    let cancelled = false;
    void refreshCachedContacts(account)
      .then(() => {
        if (!cancelled) return rereadCache();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [account, cacheComplete, online, rereadCache]);

  // Keeps the cache current without a full download: a push or a /changes
  // round, run by one tab per browser. Needs a finished first download first.
  useContactsLiveInbound({
    username: account || null,
    enabled: cacheComplete && online && wgwLiveApiEnabled(),
    patchFromCache: rereadCache,
  });

  useEffect(() => {
    store.set(EMPTY_CALENDAR_CONTACTS);
    if (!account) return;
    const gen = ++loadGen.current;
    void readCacheState(gen);
  }, [account, readCacheState, store]);

  // A first-download page, the detail pass (birthdays) or another tab wrote the cache.
  useEffect(() => {
    if (!account) return;
    return subscribeContactsCacheChanged(account, () => void readCacheState(loadGen.current));
  }, [account, readCacheState]);

  const refreshCards = useCallback(() => {
    if (!account) return;
    const gen = ++loadGen.current;
    // Contacts (maybe in another tab) may have written the cache since: pick it
    // up, and start the live sync once its first download is finished.
    void readCacheState(gen).then(async () => {
      if (loadGen.current !== gen) return;
      const next = await refreshCalendarContactCards(account);
      if (next == null || loadGen.current !== gen) return;
      store.set({ ...store.get(), cards: next });
      // A first download may have just finished: start the live sync.
      await readCacheState(gen);
    });
  }, [account, readCacheState, store]);

  return {
    store,
    refreshCards,
    cacheComplete,
    startDownload: startSharedContactsDownload,
  };
}

function contactsOf(data: { cards: ContactCard[]; addressBooks: AddressBook[] }) {
  return { cards: data.cards, addressBooks: data.addressBooks };
}

function startSharedContactsDownload(): void {
  void ensureContactsDownloaded().catch(() => undefined);
}
