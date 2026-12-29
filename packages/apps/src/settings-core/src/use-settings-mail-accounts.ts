import { useEffect, useState } from "react";
import { loadMailSettingsAccounts } from "@/lib/api/wgw/mail-settings-accounts";
import type { MailAccount } from "@/lib/models/mail-types";

/**
 * The mailboxes for the per-account signatures in Settings → Mail. `given` (stories, tests) is
 * used as is; otherwise read once when the pane opens. Null until known: offline or on a failed
 * read the signatures stay hidden, the rest of the pane works.
 */
export function useSettingsMailAccounts(
  given?: readonly MailAccount[],
  load: () => Promise<MailAccount[]> = loadMailSettingsAccounts,
): readonly MailAccount[] | null {
  const [loaded, setLoaded] = useState<readonly MailAccount[] | null>(null);
  useEffect(() => {
    if (given) return;
    let live = true;
    load().then(
      (accounts) => live && setLoaded(accounts),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [given, load]);
  return given ?? loaded;
}
