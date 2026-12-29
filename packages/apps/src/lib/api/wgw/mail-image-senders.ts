import type { paths } from "@wgw/openapi-types/openapi-types";
import { createWorkspaceSource } from "@/lib/api/create-workspace-source";
import { mailboxRequestFailure } from "@/lib/api/wgw/calendar-reply-mailbox";
import { wgwFetch, wgwLiveApiEnabled, wgwReadJson, wgwSignedInUsername } from "@/lib/api/wgw/http";
import {
  createMailImageSendersStore,
  createMemoryMailImageSenders,
  type MailImageSendersTransport,
} from "@/lib/mail/mail-image-senders";
import type { MailImageSender, MailImageSenders } from "@/lib/models/mail-types";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";

type SendersList =
  paths["/mail/image-senders"]["get"]["responses"][200]["content"]["application/json"];
type SenderRow =
  paths["/mail/image-senders"]["post"]["responses"][200]["content"]["application/json"];

const PATH = "/mail/image-senders";
const CACHE_KEY = "mail:image-senders";

function sanitise(value: unknown): MailImageSender[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (row): row is MailImageSender =>
      !!row &&
      typeof (row as MailImageSender).id === "string" &&
      typeof (row as MailImageSender).address === "string",
  );
}

/** `GET`/`POST /mail/image-senders`, `DELETE /mail/image-senders/{senderId}`; a copy in the mail store. */
export function createWgwMailImageSendersTransport(): MailImageSendersTransport {
  const username = () => wgwSignedInUsername();
  return {
    list: async () => {
      const res = await wgwFetch(PATH);
      if (!res.ok) throw await mailboxRequestFailure(res, "GET", PATH);
      return ((await wgwReadJson(res)) as SendersList).list;
    },
    add: async (address) => {
      const res = await wgwFetch(PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      });
      if (!res.ok) throw await mailboxRequestFailure(res, "POST", PATH);
      return (await wgwReadJson(res)) as SenderRow;
    },
    remove: async (id) => {
      const at = `${PATH}/${encodeURIComponent(id)}`;
      const res = await wgwFetch(at, { method: "DELETE" });
      if (!res.ok) throw await mailboxRequestFailure(res, "DELETE", at);
    },
    readCached: async () => {
      const user = username();
      if (!user) return null;
      const raw = await readMeta(user, CACHE_KEY, MAIL_DOMAIN);
      return raw ? sanitise(JSON.parse(raw)) : null;
    },
    writeCached: async (senders) => {
      const user = username();
      if (user) await writeMeta(user, CACHE_KEY, JSON.stringify(senders), MAIL_DOMAIN);
    },
  };
}

let shared: { key: string; store: MailImageSenders } | null = null;

/**
 * One list per signed-in user and page, shared by Mail and Settings → Mail, so the banner and
 * the settings row read and write the same copy.
 */
export function defaultMailImageSenders(): MailImageSenders {
  const live = wgwLiveApiEnabled();
  const key = live ? `live:${wgwSignedInUsername() ?? ""}` : "mock";
  if (shared?.key !== key) {
    shared = {
      key,
      store: createWorkspaceSource<MailImageSenders>({
        isLive: live,
        createLiveSource: () => createMailImageSendersStore(createWgwMailImageSendersTransport()),
        createMockSource: () => createMemoryMailImageSenders(),
      }),
    };
  }
  return shared.store;
}
