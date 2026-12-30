import { createWorkspaceSource } from "@/lib/api/create-workspace-source";
import { wgwFetch, wgwLiveApiEnabled, wgwReadJson, wgwSignedInUsername } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { CORE_CAPABILITY, MAIL_SIGNATURES_CAPABILITY } from "@/lib/jmap-client/core/types";
import { legacyMailSignaturesOnDevice } from "@/lib/mail-prefs";
import {
  createMailSignaturesStore,
  createMemoryMailSignatures,
  type MailSignatureOp,
  type MailSignatures,
  type MailSignaturesOnDeviceCopy,
  type MailSignaturesTransport,
  type StoredMailSignature,
} from "@/lib/mail/mail-signatures";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";

const CACHE_KEY = "mail:signatures";

type Invocation = [string, Record<string, unknown>, string];

/** Signatures as the server or the device gave them; anything else is dropped. */
function sanitise(value: unknown): StoredMailSignature[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((row, index): StoredMailSignature[] => {
    if (!row || typeof row !== "object") return [];
    const { id, name, text, accountIds, sortOrder } = row as Partial<StoredMailSignature>;
    if (typeof id !== "string" || typeof name !== "string" || typeof text !== "string") return [];
    return [
      {
        id,
        name,
        text,
        accountIds: Array.isArray(accountIds)
          ? accountIds.filter((accountId): accountId is string => typeof accountId === "string")
          : [],
        sortOrder: typeof sortOrder === "number" ? sortOrder : index,
      },
    ];
  });
}

function sanitiseOps(value: unknown): MailSignatureOp[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (op): op is MailSignatureOp =>
      !!op &&
      typeof op === "object" &&
      typeof (op as MailSignatureOp).id === "string" &&
      ["create", "update", "destroy"].includes((op as MailSignatureOp).kind),
  );
}

/** The device copy; an older copy (the list alone) has nothing queued. */
function readCopy(value: unknown): MailSignaturesOnDeviceCopy | null {
  if (Array.isArray(value)) return { server: sanitise(value) ?? [], pending: [], failed: [] };
  if (!value || typeof value !== "object") return null;
  const copy = value as Record<string, unknown>;
  return {
    server: sanitise(copy.server) ?? [],
    pending: sanitiseOps(copy.pending),
    failed: sanitiseOps(copy.failed),
    held: sanitiseOps(copy.held),
    sentCreates: Array.isArray(copy.sentCreates)
      ? copy.sentCreates.filter((id): id is string => typeof id === "string")
      : [],
  };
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

/** The ids in a /set answer's `notCreated`/`notUpdated`/`notDestroyed`, by error type. */
function setErrors(answer: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const key of ["notCreated", "notUpdated", "notDestroyed"]) {
    const map = answer[key];
    if (!map || typeof map !== "object") continue;
    for (const [id, error] of Object.entries(map as Record<string, { type?: unknown }>)) {
      errors[id] = typeof error?.type === "string" ? error.type : "serverFail";
    }
  }
  return errors;
}

/** `MailSignature/get` and `/set` (urn:wgw:jmap:mail-signatures); a copy in the mail store. */
export function createWgwMailSignaturesTransport(): MailSignaturesTransport {
  return {
    lockName: () => `mail:signatures:${wgwSignedInUsername() ?? ""}`,
    read: async () => {
      const answer = await jmap("MailSignature/get", { ids: null });
      return { signatures: sanitise(answer.list) ?? [], state: String(answer.state ?? "") };
    },
    // Per signature, without `ifInState`: a change made offline is not refused because another
    // device changed another signature meanwhile. A create carries its device id as `clientId`,
    // so sending it again after a lost answer makes no second signature.
    write: async (change) => {
      const answer = await jmap("MailSignature/set", {
        create: Object.fromEntries(
          Object.entries(change.create).map(([deviceId, fields]) => [
            deviceId,
            { ...fields, clientId: deviceId },
          ]),
        ),
        update: change.update,
        destroy: change.destroy,
      });
      const created: Record<string, string> = {};
      for (const [deviceId, row] of Object.entries(
        (answer.created ?? {}) as Record<string, { id?: unknown }>,
      )) {
        if (typeof row?.id === "string") created[deviceId] = row.id;
      }
      const notFound: string[] = [];
      const refused: Record<string, string> = {};
      for (const [id, type] of Object.entries(setErrors(answer))) {
        if (type === "notFound") notFound.push(id);
        else refused[id] = type;
      }
      return { created, notFound, refused };
    },
    readCached: async () => {
      const user = wgwSignedInUsername();
      if (!user) return null;
      const raw = await readMeta(user, CACHE_KEY, MAIL_DOMAIN);
      return raw ? readCopy(JSON.parse(raw)) : null;
    },
    writeCached: async (copy) => {
      const user = wgwSignedInUsername();
      if (user) await writeMeta(user, CACHE_KEY, JSON.stringify(copy), MAIL_DOMAIN);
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
