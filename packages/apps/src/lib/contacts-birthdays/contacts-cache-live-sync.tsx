import { lazy, Suspense, type ReactElement } from "react";
import type { UseContactsLiveInboundArgs } from "@/lib/offline/contacts/use-contacts-live-inbound";

const ContactsLiveSync = lazy(() => import("@/lib/offline/contacts/contacts-live-sync"));

/**
 * Keeps a cache snapshot (`useContactsCacheSnapshot`) current with the live inbound sync.
 * The sync code loads only once it may run: Home's entry bundle does not carry it.
 */
export function ContactsCacheLiveSync(props: UseContactsLiveInboundArgs): ReactElement | null {
  if (!props.enabled || !props.username) return null;
  return (
    <Suspense fallback={null}>
      <ContactsLiveSync {...props} />
    </Suspense>
  );
}
