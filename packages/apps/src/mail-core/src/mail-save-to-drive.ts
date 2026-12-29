import type { MailAccount } from "@/lib/models/mail-types";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { MailError } from "@/lib/offline/mail/mail-error";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

/**
 * The Drive a mailbox saves files into (#401 item 6): the personal mailbox into the user's own
 * Drive, a Team mailbox into that Team's Drive. The server refuses any other folder.
 */
export type MailDriveRoot = {
  /** Drive API path of the top folder (`/users/<name>`, `/groups/<slug>`). */
  apiPath: string;
  /** What the folder picker calls it. */
  name: string;
};

export function mailDriveRoot(
  account: MailAccount,
  username: string,
  L: Pick<MailUILabels, "saveToDrivePersonal">,
): MailDriveRoot {
  return account.kind === "team"
    ? { apiPath: `/groups/${account.teamId}`, name: account.name }
    : { apiPath: `/users/${username}`, name: L.saveToDrivePersonal };
}

/** Whether a Drive folder (API path) lies in `root`. */
export function isInMailDriveRoot(apiPath: string, root: MailDriveRoot): boolean {
  const path = apiPath.replace(/\/+$/u, "");
  return path === root.apiPath || path.startsWith(`${root.apiPath}/`);
}

/** The plain words for a save that did not go through. */
export function saveToDriveErrorMessage(
  L: Pick<
    MailUILabels,
    | "saveToDriveFull"
    | "saveToDriveOffline"
    | "saveToDriveTooLarge"
    | "saveToDriveWrongDrive"
    | "saveToDriveFailed"
  >,
  error: unknown,
  root: MailDriveRoot,
): string {
  const type = error instanceof MailError ? error.type : null;
  if (type === "offline" || !getConnectivitySnapshot()) return L.saveToDriveOffline;
  if (type === "overQuota") return L.saveToDriveFull;
  if (type === "tooLarge") return L.saveToDriveTooLarge;
  if (type === "forbidden") return L.saveToDriveWrongDrive(root.name);
  return L.saveToDriveFailed;
}
