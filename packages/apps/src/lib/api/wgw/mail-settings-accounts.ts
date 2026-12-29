import { wgwFetch, wgwLiveApiEnabled, wgwReadJson } from "@/lib/api/wgw/http";
import { mapAccount, sessionAccounts } from "@/lib/api/wgw/mail-session-accounts";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import type { MailAccount } from "@/lib/models/mail-types";

/**
 * The mailboxes the user reads (their own and their Teams'), as Mail lists them: from the JMAP
 * session, so Settings → Mail keys signatures by the same account ids Mail sends with. One
 * request, made when the pane opens. Without an API: the demo mailboxes.
 */
export async function loadMailSettingsAccounts(): Promise<MailAccount[]> {
  if (!wgwLiveApiEnabled()) {
    const { createMailSeedData } = await import("@/lib/api/mock/mail-seed");
    return createMailSeedData().accounts;
  }
  const res = await wgwFetch("/jmap/session", { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`GET /jmap/session failed (${res.status})`);
  const session = (await wgwReadJson(res)) as JmapClient["session"];
  const accounts = { ...session, accounts: session?.accounts ?? {} };
  return sessionAccounts({ session: accounts } as JmapClient).map(mapAccount);
}
