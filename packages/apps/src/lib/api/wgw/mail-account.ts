import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { mailboxRequestFailure } from "@/lib/api/wgw/calendar-reply-mailbox";
import type { components } from "@wgw/openapi-types/openapi-types";

/** A connected IMAP + SMTP account for Mail. Passwords never come back. */
export type MailAccountRecord = components["schemas"]["MailAccount"];
export type MailAccountUpdate = components["schemas"]["MailAccountUpdate"];
export type MailAccountState = components["schemas"]["MailAccountState"];
export type MailAccountDiscoverRequest = components["schemas"]["MailAccountDiscoverRequest"];
export type MailAccountDiscovery = components["schemas"]["MailAccountDiscovery"];
export type MailAccountDiscoveryServer = components["schemas"]["MailAccountDiscoveryServer"];

/** Whose mailbox: the user's own, or a Team's (managed by its Team admins). */
export type MailAccountOwner = { kind: "personal" } | { kind: "team"; teamSlug: string };

export type MailAccountOperations = {
  load: () => Promise<MailAccountState>;
  /** Logs in to IMAP and SMTP first; nothing is stored when either fails (422 with a code). */
  save: (update: MailAccountUpdate) => Promise<MailAccountState>;
  /**
   * Finds the servers from the address and password (or from two typed host names) and
   * connects when both logins work; otherwise says why, with the best guess for the next step.
   */
  discover: (request: MailAccountDiscoverRequest) => Promise<MailAccountDiscovery>;
  test: () => Promise<MailAccountState>;
  /** The Drive folder attachments save into: a folder id in the mailbox's own Drive, or null. */
  chooseDriveFolder: (folderId: string | null) => Promise<MailAccountState>;
  disconnect: () => Promise<void>;
};

export function mailAccountPath(owner: MailAccountOwner): string {
  return owner.kind === "personal"
    ? "/mail/account"
    : `/teams/${encodeURIComponent(owner.teamSlug)}/mail/account`;
}

/** The REST resource behind Settings → Mail (#401). Errors carry the HTTP status and `code`. */
export function createWgwMailAccountOperations(owner: MailAccountOwner): MailAccountOperations {
  const path = mailAccountPath(owner);
  const read = async (res: Response, method: string, at = path) => {
    if (!res.ok) throw await mailboxRequestFailure(res, method, at);
    return (await wgwReadJson(res)) as MailAccountState;
  };
  return {
    load: async () => read(await wgwFetch(path), "GET"),
    save: async (update) =>
      read(
        await wgwFetch(path, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(update),
        }),
        "PUT",
      ),
    discover: async (request) => {
      const at = `${path}/discover`;
      const res = await wgwFetch(at, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!res.ok) throw await mailboxRequestFailure(res, "POST", at);
      return (await wgwReadJson(res)) as MailAccountDiscovery;
    },
    test: async () =>
      read(await wgwFetch(`${path}/test`, { method: "POST" }), "POST", `${path}/test`),
    chooseDriveFolder: async (folderId) =>
      read(
        await wgwFetch(`${path}/drive-folder`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folderId }),
        }),
        "PUT",
        `${path}/drive-folder`,
      ),
    disconnect: async () => {
      const res = await wgwFetch(path, { method: "DELETE" });
      if (!res.ok) throw await mailboxRequestFailure(res, "DELETE", path);
    },
  };
}
