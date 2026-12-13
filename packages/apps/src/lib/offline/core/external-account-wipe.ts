import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { wgwSignedInUsername } from "@/lib/api/wgw/http";

/**
 * Access loss for an external account (Epic #2840 chunk F): an item that was open answered 403 or
 * 404, or the session ended because the last grant went. The account keeps nothing on the device
 * by design; this wipe clears whatever might still be there all the same, for that account only.
 * A no-op for local accounts, whose offline copy outlives a single lost item.
 */
export function wipeExternalAccountCopies(): Promise<void> {
  if (!isExternalAccount()) return Promise.resolve();
  // Read before any await: the session may be cleared by the time the wipe module loads.
  const username = wgwSignedInUsername();
  return import("./offline-wipe").then((wipe) =>
    wipe.runLogoutStep(() => wipe.wipeOfflineAccountDataFor(username), "wipe-external"),
  );
}
