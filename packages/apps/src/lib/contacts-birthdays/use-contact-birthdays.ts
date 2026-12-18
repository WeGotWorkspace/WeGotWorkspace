import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { contactBirthdays, type ContactBirthday } from "@/lib/contacts-birthdays/contact-birthdays";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";
import { subscribeContactsCacheChanged } from "@/lib/offline/contacts/contacts-cache-changed";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  readContactsBootstrapFromCache,
  readContactsColdDownload,
} from "@/lib/offline/contacts/contacts-offline-store";
import { useContactsLiveInbound } from "@/lib/offline/contacts/use-contacts-live-inbound";
import { useAddressBooksHiddenByProject } from "@/lib/projects/address-book-scope";

type ContactsSnapshot = { cards: ContactCard[]; addressBooks: AddressBook[] };

const EMPTY: ContactsSnapshot = { cards: [], addressBooks: [] };

/**
 * The Contacts offline cache for a reader outside the Contacts app (Home). It re-reads on
 * every cache change in any tab and, once the first download is finished, keeps the cache
 * current with the live inbound sync (one syncing tab per browser). It never starts a
 * download: without a cache the snapshot stays empty.
 */
export function useContactsCacheSnapshot(username?: string): ContactsSnapshot {
  const account = username?.trim() ?? "";
  const [snapshot, setSnapshot] = useState<ContactsSnapshot>(EMPTY);
  const [cacheComplete, setCacheComplete] = useState(false);
  const online = useSyncExternalStore(subscribeBrowserOnline, getConnectivitySnapshot, () => true);
  const gen = useRef(0);

  const reread = useCallback(async () => {
    if (!account) return;
    const mine = ++gen.current;
    const cached = await readContactsBootstrapFromCache(account);
    const cold = cached ? await readContactsColdDownload(account) : null;
    if (gen.current !== mine) return;
    setCacheComplete(Boolean(cached) && !cold);
    setSnapshot(cached ? cached.data : EMPTY);
  }, [account]);

  useEffect(() => {
    setSnapshot(EMPTY);
    setCacheComplete(false);
    if (!account) return;
    void reread();
    return subscribeContactsCacheChanged(account, () => void reread());
  }, [account, reread]);

  useContactsLiveInbound({
    username: account || null,
    enabled: cacheComplete && online && wgwLiveApiEnabled(),
    patchFromCache: reread,
  });

  return snapshot;
}

/** Birthdays of the given cards in the address books the suite Project filter keeps. */
export function useScopedContactBirthdays(
  cards: readonly ContactCard[],
  addressBooks: readonly AddressBook[],
): ContactBirthday[] {
  const hidden = useAddressBooksHiddenByProject(addressBooks);
  return useMemo(
    () => contactBirthdays(cards, addressBooks, hidden),
    [cards, addressBooks, hidden],
  );
}
