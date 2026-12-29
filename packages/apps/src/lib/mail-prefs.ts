import { useSyncExternalStore } from "react";
import type { MailSignature, MailSignaturesOnDevice } from "@/lib/mail/mail-signatures";
import { subscribeStoredPreference } from "@/lib/stored-preference-subscription";

/** When remote images in a message load: never, after asking per message, or always. */
export type MailRemoteImages = "never" | "ask" | "always";

/** Mail preferences of this device. Signatures live in the account (`lib/mail/mail-signatures`). */
export type MailPrefs = {
  /** The mailbox New email starts from; null (or one that is gone) means the personal one. */
  defaultAccountId: string | null;
  /** Group messages into conversations in the list. */
  threaded: boolean;
  remoteImages: MailRemoteImages;
  /** Also sign replies and forwards. */
  signReplies: boolean;
};

export const MAIL_PREFS_DEFAULT: MailPrefs = {
  defaultAccountId: null,
  threaded: true,
  remoteImages: "ask",
  signReplies: true,
};

export const mailPrefsLabels = {
  defaultMailbox: "Default mailbox",
  defaultMailboxHint: "Where New email starts from",
  threaded: "Group messages into conversations",
  threadedHint: "Off lists every message on its own row.",
  remoteImages: "Remote images",
  remoteImagesHint: "Allowed images load through this server, so senders never see your address.",
  remoteNever: "Never load",
  remoteAsk: "Ask for each message",
  remoteAlways: "Always load",
  signature: "Signature",
  signatureNone: "No signature",
  signaturePlaceholder: "Your name, role, links",
  signatureName: "Name",
  signatureNameDefault: "Signature",
  signatureText: "Text",
  signatureUseIn: "Use in",
  signatureNoMailboxes: "Not used in any mailbox",
  signatureNew: "New signature",
  signatureNewTitle: "New signature",
  signatureEditTitle: "Edit signature",
  signatureEdit: "Edit",
  signatureDelete: "Delete",
  signatureDeleteTitle: "Delete this signature?",
  signatureDeleteDescription: "Messages you already wrote keep it.",
  signatureMore: (name: string) => `More options: ${name}`,
  signatureTextRequired: "Write the signature first.",
  signaturesEmpty: "No signatures yet.",
  personalMailbox: "Personal",
  cancel: "Cancel",
  save: "Save",
  signReplies: "Sign replies and forwards",
  signRepliesHint: "Puts the signature below the quoted text.",
  imageSenders: "Allowed senders",
  signatures: "Signatures",
  imageSendersHint:
    "Their remote images always load, in every mailbox. Add one with Always from this sender in a message.",
  imageSendersEmpty: "No senders yet.",
  remoteImagesMore: "More options: Remote images",
  imageSendersOpen: "Edit allowed senders…",
  done: "Done",
  imageSendersOffline: "Changing this list needs a connection.",
  imageSendersRemove: (address: string) => `Stop loading images from ${address}`,
  imageSendersRemoveFailed: "Could not remove this sender. Try again.",
  saveError: "Could not save your mail settings on this device.",
  signaturesOffline: "Changing signatures needs a connection.",
  signaturesSaveError: "Could not save your signatures. Try again.",
} as const;

const STORAGE_KEY = "wgw.mail.prefs";
const CHANGE_EVENT = "wgw-mail-prefs";

/** Signatures this device kept before they lived in the account (#401). */
function readSignatures(raw: unknown): MailSignature[] {
  // Before the list: one text per account id. Each becomes a signature for that mailbox.
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return Object.entries(raw as Record<string, unknown>)
      .filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1].trim(),
      )
      .map(([accountId, text]) => ({
        id: `sig-${accountId}`,
        name: mailPrefsLabels.signatureNameDefault,
        text,
        accountIds: [accountId],
      }));
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): MailSignature[] => {
    if (!item || typeof item !== "object") return [];
    const { id, name, text, accountIds } = item as Partial<MailSignature>;
    if (typeof id !== "string" || typeof text !== "string" || !text.trim()) return [];
    return [
      {
        id,
        name: typeof name === "string" && name.trim() ? name : mailPrefsLabels.signatureNameDefault,
        text,
        accountIds: Array.isArray(accountIds)
          ? accountIds.filter((accountId): accountId is string => typeof accountId === "string")
          : [],
      },
    ];
  });
}

function normalise(raw: unknown): MailPrefs {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<MailPrefs>;
  return {
    defaultAccountId:
      typeof value.defaultAccountId === "string" && value.defaultAccountId
        ? value.defaultAccountId
        : null,
    threaded: typeof value.threaded === "boolean" ? value.threaded : MAIL_PREFS_DEFAULT.threaded,
    remoteImages:
      value.remoteImages === "never" || value.remoteImages === "always"
        ? value.remoteImages
        : "ask",
    signReplies: typeof value.signReplies === "boolean" ? value.signReplies : true,
  };
}

let cache: { raw: string | null; prefs: MailPrefs } | null = null;

export function readMailPrefs(): MailPrefs {
  if (typeof localStorage === "undefined") return MAIL_PREFS_DEFAULT;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return MAIL_PREFS_DEFAULT;
  }
  // Stable identity per stored value, so useSyncExternalStore does not loop.
  if (cache && cache.raw === raw) return cache.prefs;
  let prefs = MAIL_PREFS_DEFAULT;
  if (raw) {
    try {
      prefs = normalise(JSON.parse(raw));
    } catch {
      prefs = MAIL_PREFS_DEFAULT;
    }
  }
  cache = { raw, prefs };
  return prefs;
}

/** The stored prefs as JSON, or null. */
function readStored(): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Stores the prefs; false when storage rejects them (private mode, full quota). */
export function writeMailPrefs(prefs: MailPrefs): boolean {
  if (typeof localStorage === "undefined") return false;
  let stored = true;
  try {
    // Signatures not yet moved into the account stay until they are.
    const legacy = readStored()?.signatures;
    const value =
      legacy === undefined ? normalise(prefs) : { ...normalise(prefs), signatures: legacy };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    stored = false;
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
  return stored;
}

export function subscribeMailPrefs(listener: () => void): () => void {
  return subscribeStoredPreference(STORAGE_KEY, CHANGE_EVENT, listener);
}

export function useMailPrefs(): MailPrefs {
  return useSyncExternalStore(subscribeMailPrefs, readMailPrefs, () => MAIL_PREFS_DEFAULT);
}

/**
 * Signatures this device kept in its mail prefs (either stored shape): the signature store moves
 * them into the account once, then forgets them here.
 */
export const legacyMailSignaturesOnDevice: MailSignaturesOnDevice = {
  read: () => (typeof localStorage === "undefined" ? [] : readSignatures(readStored()?.signatures)),
  forget: () => {
    const value = typeof localStorage === "undefined" ? null : readStored();
    if (!value || !("signatures" in value)) return;
    const { signatures: _moved, ...rest } = value;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rest));
    } catch {
      // Storage refused: the next load moves nothing (the account has signatures) and tries again.
    }
  },
};

/** The mailbox New email starts from: the chosen default while it exists, else the personal one. */
export function defaultMailAccountId(
  prefs: Pick<MailPrefs, "defaultAccountId">,
  accounts: readonly { id: string; kind: string }[],
): string | null {
  const chosen = accounts.find((account) => account.id === prefs.defaultAccountId);
  return (
    chosen?.id ??
    accounts.find((account) => account.kind === "personal")?.id ??
    accounts[0]?.id ??
    null
  );
}
