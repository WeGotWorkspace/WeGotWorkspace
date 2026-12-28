import { useSyncExternalStore } from "react";
import { subscribeStoredPreference } from "@/lib/stored-preference-subscription";

/** When remote images in a message load: never, after asking per message, or always. */
export type MailRemoteImages = "never" | "ask" | "always";

/** A signature you wrote, and the mailboxes compose may offer it for. */
export type MailSignature = {
  id: string;
  name: string;
  /** Plain text. */
  text: string;
  /** Mail account ids it applies to; empty applies to none. */
  accountIds: string[];
};

/** Mail preferences of this device. */
export type MailPrefs = {
  /** The mailbox New email starts from; null (or one that is gone) means the personal one. */
  defaultAccountId: string | null;
  /** Group messages into conversations in the list. */
  threaded: boolean;
  remoteImages: MailRemoteImages;
  /** In order: the first that applies to a mailbox is the one compose starts with. */
  signatures: MailSignature[];
  /** Also sign replies and forwards. */
  signReplies: boolean;
};

export const MAIL_PREFS_DEFAULT: MailPrefs = {
  defaultAccountId: null,
  threaded: true,
  remoteImages: "ask",
  signatures: [],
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
} as const;

const STORAGE_KEY = "wgw.mail.prefs";
const CHANGE_EVENT = "wgw-mail-prefs";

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
  const signatures = readSignatures(value.signatures);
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
    signatures,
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

/** Stores the prefs; false when storage rejects them (private mode, full quota). */
export function writeMailPrefs(prefs: MailPrefs): boolean {
  if (typeof localStorage === "undefined") return false;
  let stored = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalise(prefs)));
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

/** The signatures compose may offer for an account, in your order. */
export function signaturesFor(prefs: MailPrefs, accountId: string): MailSignature[] {
  return prefs.signatures.filter((signature) => signature.accountIds.includes(accountId));
}

/** The signature compose starts with for an account: the first that applies, or none. */
export function defaultSignatureFor(prefs: MailPrefs, accountId: string): MailSignature | null {
  return signaturesFor(prefs, accountId)[0] ?? null;
}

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
