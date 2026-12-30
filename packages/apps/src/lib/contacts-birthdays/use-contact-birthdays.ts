import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { contactBirthdays, type ContactBirthday } from "@/lib/contacts-birthdays/contact-birthdays";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";
import { subscribeContactsCacheChanged } from "@/lib/offline/contacts/contacts-cache-changed";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";
import { useSharedValue } from "@/lib/offline/core/use-shared-value";
import type { UseContactsLiveInboundArgs } from "@/lib/offline/contacts/use-contacts-live-inbound";
import { useAddressBooksHiddenByProject } from "@/lib/projects/address-book-scope";

type ContactsSnapshot = { cards: ContactCard[]; addressBooks: AddressBook[] };

export type ContactsCacheSnapshot = ContactsSnapshot & {
  /** Props for `ContactsCacheLiveSync`, which keeps the snapshot current. */
  liveSync: UseContactsLiveInboundArgs;
};

const EMPTY: ContactsSnapshot = { cards: [], addressBooks: [] };

/**
 * The Contacts offline cache for a reader outside the Contacts app (Home). It re-reads on
 * every cache change in any tab. Render `ContactsCacheLiveSync` with `liveSync` to keep the
 * cache current once the first download is finished (one syncing tab per browser); it loads
 * lazily. It never starts a download: without a cache the snapshot stays empty.
 */
export function useContactsCacheSnapshot(username?: string): ContactsCacheSnapshot {
  const account = username?.trim() ?? "";
  const [snapshot, setSnapshot] = useState<ContactsSnapshot>(EMPTY);
  const [cacheComplete, setCacheComplete] = useState(false);
  const online = useSyncExternalStore(subscribeBrowserOnline, getConnectivitySnapshot, () => true);
  const gen = useRef(0);

  const reread = useCallback(async () => {
    if (!account) return;
    const mine = ++gen.current;
    // Loaded on demand: Home carries this reader, and the store is not in its entry bundle.
    const { readContactsBootstrapFromCache, readContactsColdDownload } =
      await import("@/lib/offline/contacts/contacts-offline-store");
    const cached = await readContactsBootstrapFromCache(account);
    const cold = cached ? await readContactsColdDownload(account) : null;
    if (gen.current !== mine) return;
    setCacheComplete(Boolean(cached) && !cold);
    // A page that changed a few cards keeps the others, and the snapshot when none (#3270).
    setSnapshot((prev) => shareUnchanged(prev, cached ? cached.data : EMPTY));
  }, [account]);

  useEffect(() => {
    setSnapshot(EMPTY);
    setCacheComplete(false);
    if (!account) return;
    void reread();
    return subscribeContactsCacheChanged(account, () => void reread());
  }, [account, reread]);

  const enabled = cacheComplete && online && wgwLiveApiEnabled();
  const liveSync = useMemo(
    () => ({ username: account || null, enabled, patchFromCache: reread }),
    [account, enabled, reread],
  );
  return useMemo(() => ({ ...snapshot, liveSync }), [snapshot, liveSync]);
}

/** Birthdays of the given cards in the address books the suite Project filter keeps. */
export function useScopedContactBirthdays(
  cards: readonly ContactCard[],
  addressBooks: readonly AddressBook[],
): ContactBirthday[] {
  const hidden = useAddressBooksHiddenByProject(addressBooks);
  const birthdays = useMemo(
    () => contactBirthdays(cards, addressBooks, hidden),
    [cards, addressBooks, hidden],
  );
  // Most sync pages change no birthday: keep the list, so Calendar and Home do not repaint.
  return useSharedValue(birthdays);
}
