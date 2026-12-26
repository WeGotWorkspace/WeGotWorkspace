import type { MailAccount } from "@/lib/models/mail-types";

/**
 * The mailboxes the sidebar shows, in order: the personal mailbox first, then one mailbox per
 * Team, Teams A to Z. A second personal mailbox or a second mailbox of the same Team is left
 * out (a user has one, and so does each Team); the first one listed wins.
 */
export function mailSidebarAccounts(accounts: readonly MailAccount[]): MailAccount[] {
  const personal = accounts.find((account) => account.kind === "personal");
  const seenTeams = new Set<string>();
  const teams = accounts
    .filter((account): account is Extract<MailAccount, { kind: "team" }> => {
      if (account.kind !== "team" || seenTeams.has(account.teamId)) return false;
      seenTeams.add(account.teamId);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return personal ? [personal, ...teams] : teams;
}
