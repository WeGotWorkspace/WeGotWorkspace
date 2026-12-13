import { isExternalAccount } from "@/lib/api/wgw/external-account";

/**
 * Access loss for an external account (Epic #2840 chunk F): an item that was open answered 403 or
 * 404, or the session ended because the last grant went. The account keeps nothing on the device
 * by design; this wipe clears whatever might still be there all the same. A no-op for local
 * accounts, whose offline copy outlives a single lost item.
 */
export function wipeExternalAccountCopies(): Promise<void> {
  if (!isExternalAccount()) return Promise.resolve();
  return import("./offline-wipe")
    .then((wipe) => wipe.wipeOfflineAccountData())
    .catch(() => undefined);
}
