import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import { wgwSignedInUsername } from "@/lib/api/wgw/http";

/**
 * Access loss for an external account (Epic #2840 chunk F): an item that was open answered 403 or
 * 404. The account keeps nothing on the device by design; this clears whatever of its own might
 * still be there all the same. Other accounts' copies on this browser stay, and so does a local
 * account's copy and a Project collaborator's, which outlive a single lost item. A failed delete is logged like a logout step.
 */
export function wipeExternalAccountCopies(): Promise<void> {
  if (!keepsNoOfflineCopy()) return Promise.resolve();
  // Read now: the session may be cleared before the wipe module has loaded.
  const username = wgwSignedInUsername();
  if (!username) return Promise.resolve();
  return import("./offline-wipe").then((wipe) =>
    wipe.runLogoutStep(() => wipe.wipeOfflineAccountDataFor(username), "external-account-wipe"),
  );
}
