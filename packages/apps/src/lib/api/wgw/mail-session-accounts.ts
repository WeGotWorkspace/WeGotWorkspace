import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import type { MailAccount } from "@/lib/models/mail-types";

/**
 * The mail accounts of a JMAP session as the UI names them. Small on purpose: Settings → Mail
 * reads them without loading Mail's sync and outbox code.
 */

export const MAIL_IETF_CAPABILITY = "urn:ietf:params:jmap:mail";
export const MAIL_ACCOUNT_CAPABILITY = "https://wegotworkspace.org/jmap/mail-account";

/** The mail accounts of the JMAP session: the personal mailbox first, then the Teams by name. */
export function sessionAccounts(client: JmapClient): MailSessionAccount[] {
  const out: MailSessionAccount[] = [];
  for (const [id, account] of Object.entries(client.session.accounts)) {
    if (!(MAIL_IETF_CAPABILITY in account.accountCapabilities)) continue;
    const meta = (account.accountCapabilities[MAIL_ACCOUNT_CAPABILITY] ?? {}) as Partial<{
      kind: "personal" | "team";
      teamSlug: string | null;
      teamName: string | null;
      email: string;
      displayName: string;
    }>;
    out.push({
      id,
      kind: meta.kind ?? (account.isPersonal ? "personal" : "team"),
      teamSlug: meta.teamSlug ?? null,
      teamName: meta.teamName ?? null,
      email: meta.email ?? account.name,
      displayName: meta.displayName ?? account.name,
    });
  }
  return out.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === "personal"
        ? -1
        : 1
      : (a.teamName ?? "").localeCompare(b.teamName ?? ""),
  );
}

const ACCOUNT_COLORS = ["#0045ff", "#16853b", "#962fa8", "#d97706", "#0e7490", "#be123c"];

export function accountColor(index: number): string {
  return ACCOUNT_COLORS[index % ACCOUNT_COLORS.length];
}

export type MailSessionAccount = {
  id: string;
  kind: "personal" | "team";
  teamSlug: string | null;
  teamName: string | null;
  email: string;
  displayName: string;
};

export function mapAccount(account: MailSessionAccount, index: number): MailAccount {
  const base = {
    id: account.id,
    address: account.email,
    color: accountColor(index),
  };
  return account.kind === "team"
    ? {
        ...base,
        kind: "team",
        name: account.teamName || account.displayName,
        teamId: account.teamSlug ?? "",
      }
    : { ...base, kind: "personal", name: account.displayName || account.email };
}
