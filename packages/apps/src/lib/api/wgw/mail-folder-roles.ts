import { toApiRelativePath } from "@/lib/api/wgw/wgw-jmap-client";
import { wgwFetch } from "@/lib/api/wgw/http";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { CORE_CAPABILITY } from "@/lib/jmap-client/core/types";

// Not from mail-jmap-session: Settings must not load the Mail outbox with it.
const USING = [CORE_CAPABILITY, "urn:ietf:params:jmap:mail"];

/** The roles a person can choose a folder for (#401); JMAP calls Spam `junk`. */
export const MAIL_FOLDER_ROLES = ["sent", "drafts", "trash", "junk", "archive"] as const;
export type MailFolderRole = (typeof MAIL_FOLDER_ROLES)[number];

/** A folder of a mail account, with its full path for a picker ("Projects / Q1"). */
export type MailFolder = { id: string; path: string; role: string | null };

export type MailFolderRoleOperations = {
  list: () => Promise<MailFolder[]>;
  /** The folder for `role`; the folder that had it loses it. */
  choose: (folderId: string, role: MailFolderRole) => Promise<void>;
  /** A new folder at the top, made the folder for `role`. */
  create: (name: string, role: MailFolderRole) => Promise<void>;
};

type MailboxRow = { id: string; name: string; parentId: string | null; role: string | null };
type SetAnswer = {
  notCreated?: Record<string, { description?: string }>;
  notUpdated?: Record<string, { description?: string }>;
};

function folderPaths(rows: readonly MailboxRow[]): MailFolder[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const path = (row: MailboxRow, depth = 0): string => {
    const parent = row.parentId ? byId.get(row.parentId) : undefined;
    return parent && depth < 20 ? `${path(parent, depth + 1)} / ${row.name}` : row.name;
  };
  return rows
    .map((row) => ({ id: row.id, path: path(row), role: row.role }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Folder roles of one mail account over JMAP `Mailbox/set` `role` (RFC 8621 §2.5): which
 * folder is Sent, Drafts, Trash, Spam or Archive when the server's flags guess wrong.
 */
export function mailFolderRoleOperations(
  accountId: string,
  client: Pick<JmapClient, "request"> & Partial<Pick<JmapClient, "connect">> = new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  }),
): MailFolderRoleOperations {
  // A request needs the session first; read it once, and again after a failed read.
  let session: Promise<unknown> | null = null;
  const connected = () => {
    session ??= Promise.resolve(client.connect?.()).catch((error: unknown) => {
      session = null;
      throw error;
    });
    return session;
  };
  const call = async (method: string, args: Record<string, unknown>) => {
    await connected();
    const response = await client.request([[method, { accountId, ...args }, "r"]], USING);
    const [name, answer] = response.methodResponses[0] ?? [];
    if (name !== method) throw new Error(`${method} failed`);
    return answer as Record<string, unknown>;
  };
  const set = async (args: Record<string, unknown>) => {
    const answer = (await call("Mailbox/set", args)) as SetAnswer;
    const refused = Object.values({ ...answer.notCreated, ...answer.notUpdated })[0];
    if (refused) throw new Error(refused.description ?? "Mailbox/set refused");
  };
  return {
    list: async () => {
      const answer = await call("Mailbox/get", {
        ids: null,
        properties: ["id", "name", "parentId", "role"],
      });
      return folderPaths((answer.list ?? []) as MailboxRow[]);
    },
    choose: (folderId, role) => set({ update: { [folderId]: { role } } }),
    create: (name, role) => set({ create: { f: { name, parentId: null, role } } }),
  };
}
