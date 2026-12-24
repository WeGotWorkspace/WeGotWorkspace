import type { MailThreadGroup } from "@/lib/api/wgw/mail-jmap-mapping";
import { firstNotCreated, type SetAnswer } from "@/lib/api/wgw/mail-jmap-writes";
import { MailError } from "@/lib/offline/mail/mail-error";

/** A draft stored on the server for an open composer, with its send-later time. */
export type StoredDraft = { accountId: string; emailId: string; sendAt: string | null };

type Responses = Map<string, [string, unknown]>;
type Call = (calls: [string, Record<string, unknown>, string][]) => Promise<Responses>;
type Expect = <T>(responses: Responses, id: string) => T;

/** Runs the tasks of one draft one after another; tasks without a draft id run at once. */
export function draftQueue() {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(draftId: string | undefined, task: () => Promise<T>): Promise<T> => {
    if (!draftId) return task();
    const next = (queues.get(draftId) ?? Promise.resolve()).catch(() => {}).then(task);
    queues.set(draftId, next);
    return next;
  };
}

/** The stored Email an open draft stands for: saved this session, or opened from Drafts. */
export function storedDraftOf(
  saved: ReadonlyMap<string, StoredDraft>,
  groups: ReadonlyMap<string, MailThreadGroup>,
  draftId: string | undefined,
  accountId: string,
): { emailId: string; sendAt: string | null } | undefined {
  if (!draftId) return undefined;
  const known = saved.get(draftId);
  if (known) {
    return known.accountId === accountId
      ? { emailId: known.emailId, sendAt: known.sendAt }
      : undefined;
  }
  const group = groups.get(draftId);
  if (!group || group.accountId !== accountId) return undefined;
  const email = [...group.emails].reverse().find((entry) => entry.keywords.$draft);
  return email ? { emailId: email.id, sendAt: email.sendAt ?? null } : undefined;
}

/**
 * Stores a draft and only then removes the one it replaces, so a refused save keeps the draft
 * there was. When the old one cannot be removed the new copy goes again and the save fails:
 * two drafts could mean two scheduled sends. Answers the new Email's id.
 */
export async function storeReplacingDraft(
  call: Call,
  expect: Expect,
  accountId: string,
  create: Record<string, unknown>,
  replaces: { emailId: string } | undefined,
): Promise<string> {
  const stored = expect<SetAnswer>(
    await call([["Email/set", { accountId, create: { d: create } }, "s"]]),
    "s",
  );
  const created = stored.created?.d;
  if (!created) throw firstNotCreated(stored);
  if (!replaces) return created.id;
  const dropped = expect<SetAnswer>(
    await call([["Email/set", { accountId, destroy: [replaces.emailId] }, "r"]]),
    "r",
  );
  const failed = Object.values(dropped.notDestroyed ?? {}).find(
    (error) => error.type !== "notFound",
  );
  if (failed) {
    await call([["Email/set", { accountId, destroy: [created.id] }, "u"]]);
    throw new MailError(failed.type, failed.description);
  }
  return created.id;
}
