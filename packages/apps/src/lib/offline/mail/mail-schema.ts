import type { EntityTable } from "dexie";
import {
  registerOfflineDomainTables,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import { MAIL_OFFLINE_VERSION } from "@/lib/offline/core/offline-version-allocation";

/**
 * The Mail mirror (#401 chunk H). One row per mailbox (a JMAP mail account: the user's own or a
 * Team's), per folder, per message preview and per stored message body. Attachments are never
 * written. Row ids carry the mailbox id (`<mailbox>/<id>`), so one mailbox wipes on its own.
 */
export const MAIL_DOMAIN = "mail";

export type OfflineMailAccountRow = {
  /** The JMAP account id of the mailbox. */
  id: string;
  /** `MailSessionAccount` as JSON. */
  data: string;
  /** Email state the previews are in step with; null until the first fill finished. */
  emailState: string | null;
  /** True when every message in the preview window is stored. */
  complete: boolean;
};

export type OfflineMailMailboxRow = {
  id: string;
  accountId: string;
  /** `JmapMailboxRecord` as JSON. */
  data: string;
};

export type OfflineMailEmailRow = {
  id: string;
  accountId: string;
  /** ISO time, for the window cut-offs. */
  receivedAt: string;
  /** `JmapEmailMeta` as JSON. */
  data: string;
};

export type OfflineMailBodyRow = {
  id: string;
  accountId: string;
  receivedAt: string;
  /** `JmapEmailBody` without attachment bytes, as JSON. */
  data: string;
};

registerOfflineDomainTables({
  domain: MAIL_DOMAIN,
  versions: [
    {
      version: MAIL_OFFLINE_VERSION.tables,
      stores: {
        mail_accounts: "id",
        mail_mailboxes: "id, accountId",
        mail_emails: "id, accountId, [accountId+receivedAt]",
        mail_bodies: "id, accountId, [accountId+receivedAt]",
      },
    },
  ],
});

export function mailAccountsTable(
  db: WgwOfflineDatabase,
): EntityTable<OfflineMailAccountRow, "id"> {
  return db.table<OfflineMailAccountRow, string>("mail_accounts") as EntityTable<
    OfflineMailAccountRow,
    "id"
  >;
}

export function mailMailboxesTable(
  db: WgwOfflineDatabase,
): EntityTable<OfflineMailMailboxRow, "id"> {
  return db.table<OfflineMailMailboxRow, string>("mail_mailboxes") as EntityTable<
    OfflineMailMailboxRow,
    "id"
  >;
}

export function mailEmailsTable(db: WgwOfflineDatabase): EntityTable<OfflineMailEmailRow, "id"> {
  return db.table<OfflineMailEmailRow, string>("mail_emails") as EntityTable<
    OfflineMailEmailRow,
    "id"
  >;
}

export function mailBodiesTable(db: WgwOfflineDatabase): EntityTable<OfflineMailBodyRow, "id"> {
  return db.table<OfflineMailBodyRow, string>("mail_bodies") as EntityTable<
    OfflineMailBodyRow,
    "id"
  >;
}

/** The row id of a message (or folder) of one mailbox. */
export function mailRowId(accountId: string, id: string): string {
  return `${accountId}/${id}`;
}
