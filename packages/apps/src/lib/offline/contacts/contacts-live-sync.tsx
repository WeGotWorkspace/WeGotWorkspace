import { useEffect } from "react";
import { refreshCachedContacts } from "@/lib/offline/contacts/contacts-hybrid-operations";
import {
  useContactsLiveInbound,
  type UseContactsLiveInboundArgs,
} from "@/lib/offline/contacts/use-contacts-live-inbound";

/**
 * The live inbound Contacts sync as a component, for views outside the Contacts app that
 * load it lazily (Home): the JMAP adapter then stays out of the entry bundle.
 *
 * The live adapter starts from the server's current state, not the stored tokens, so it
 * first catches the cache up once (as Contacts and Calendar do): changes made while no tab
 * was open reach the cache too.
 */
export default function ContactsLiveSync(props: UseContactsLiveInboundArgs): null {
  const { username, enabled, patchFromCache } = props;
  useEffect(() => {
    if (!username || !enabled) return;
    let cancelled = false;
    void refreshCachedContacts(username)
      .then(() => {
        if (!cancelled) return patchFromCache();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [username, enabled, patchFromCache]);

  useContactsLiveInbound(props);
  return null;
}
