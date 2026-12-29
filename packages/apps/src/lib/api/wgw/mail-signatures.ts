import { createWorkspaceSource } from "@/lib/api/create-workspace-source";
import { wgwFetch, wgwLiveApiEnabled, wgwReadJson, wgwSignedInUsername } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { CORE_CAPABILITY, MAIL_SIGNATURES_CAPABILITY } from "@/lib/jmap-client/core/types";
import { legacyMailSignaturesOnDevice } from "@/lib/mail-prefs";
import {
  createMailSignaturesStore,
  createMemoryMailSignatures,
  type MailSignature,
  type MailSignatures,
  type MailSignaturesTransport,
} from "@/lib/mail/mail-signatures";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";

const CACHE_KEY = "mail:signatures";

type Invocation = [string, Record<string, unknown>, string];

/** A signature as the device keeps it; anything else is dropped. */
function sanitise(value: unknown): MailSignature[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((row): MailSignature[] => {
    if (!row || typeof row !== "object") return [];
    const { id, name, text, accountIds } = row as Partial<MailSignature>;
    if (typeof id !== "string" || typeof name !== "string" || typeof text !== "string") return [];
    return [
      {
        id,
        name,
        text,
        accountIds: Array.isArray(accountIds)
          ? accountIds.filter((accountId): accountId is string => typeof accountId === "string")
          : [],
      },
    ];
  });
}

/** One JMAP call on the signed-in account; its answer, or the failure as an error. */
async function jmap(
  method: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const accountId = wgwSignedInUsername();
  if (accountId === null) throw new WgwRequestError(`${method} failed (401)`, 401);
  const res = await wgwFetch("/jmap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      using: [CORE_CAPABILITY, MAIL_SIGNATURES_CAPABILITY],
      methodCalls: [[method, { accountId, ...args }, "c"]],
    }),
  });
  if (!res.ok) throw new WgwRequestError(`${method} failed (${res.status})`, res.status);
  const body = (await wgwReadJson(res)) as { methodResponses?: Invocation[] } | null;
  const [name, answer] = body?.methodResponses?.[0] ?? [];
  if (name !== method || !answer) {
    const type = typeof answer?.type === "string" ? answer.type : "serverFail";
    throw new WgwRequestError(
      `${method} failed: ${type}`,
      type === "stateMismatch" ? 412 : 500,
      type,
    );
  }
  return answer;
}

/** The first refusal in a /set answer, if any. */
function refusal(answer: Record<string, unknown>): string | null {
  for (const key of ["notCreated", "notUpdated", "notDestroyed"]) {
    const errors = answer[key];
    if (errors && typeof errors === "object") {
      const first = Object.values(errors as Record<string, { type?: unknown }>)[0];
      if (first) return typeof first.type === "string" ? first.type : "serverFail";
    }
  }
  return null;
}

/** `MailSignature/get` and `/set` (urn:wgw:jmap:mail-signatures); a copy in the mail store. */
export function createWgwMailSignaturesTransport(): MailSignaturesTransport {
  return {
    read: async () => {
      const answer = await jmap("MailSignature/get", { ids: null });
      return { signatures: sanitise(answer.list) ?? [], state: String(answer.state ?? "") };
    },
    write: async (change) => {
      const answer = await jmap("MailSignature/set", {
        ifInState: change.ifInState,
        create: change.create,
        update: change.update,
        destroy: change.destroy,
      });
      const refused = refusal(answer);
      if (refused) throw new WgwRequestError(`MailSignature/set refused: ${refused}`, 400, refused);
      const created: Record<string, string> = {};
      for (const [temporary, row] of Object.entries(
        (answer.created ?? {}) as Record<string, { id?: unknown }>,
      )) {
        if (typeof row.id === "string") created[temporary] = row.id;
      }
      return { created, state: String(answer.newState ?? "") };
    },
    readCached: async () => {
      const user = wgwSignedInUsername();
      if (!user) return null;
      const raw = await readMeta(user, CACHE_KEY, MAIL_DOMAIN);
      return raw ? sanitise(JSON.parse(raw)) : null;
    },
    writeCached: async (signatures) => {
      const user = wgwSignedInUsername();
      if (user) await writeMeta(user, CACHE_KEY, JSON.stringify(signatures), MAIL_DOMAIN);
    },
  };
}

let shared: { key: string; store: MailSignatures } | null = null;

/**
 * One list per signed-in user and page, shared by Mail and Settings → Mail. The first read moves
 * signatures this device kept in its mail prefs into the account.
 */
export function defaultMailSignatures(): MailSignatures {
  const live = wgwLiveApiEnabled();
  const key = live ? `live:${wgwSignedInUsername() ?? ""}` : "mock";
  if (shared?.key !== key) {
    shared = {
      key,
      store: createWorkspaceSource<MailSignatures>({
        isLive: live,
        createLiveSource: () =>
          createMailSignaturesStore(
            createWgwMailSignaturesTransport(),
            legacyMailSignaturesOnDevice,
          ),
        createMockSource: () => createMemoryMailSignatures([], legacyMailSignaturesOnDevice),
      }),
    };
  }
  return shared.store;
}
