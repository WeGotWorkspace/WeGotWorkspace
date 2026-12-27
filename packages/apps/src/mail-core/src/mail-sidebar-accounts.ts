import type { MailAccount } from "@/lib/models/mail-types";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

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

/**
 * A mailbox's name wherever Mail shows it (sidebar section, a mixed list's row foot): the
 * Team's name for a Team mailbox, "Personal" for your own. A mailbox has no name or colour of
 * its own; it is the Team's (decided 2026-12-27).
 */
export function mailAccountLabel(account: MailAccount, L: Pick<MailUILabels, "sectionPersonal">) {
  return account.kind === "personal" ? L.sectionPersonal : account.name;
}
