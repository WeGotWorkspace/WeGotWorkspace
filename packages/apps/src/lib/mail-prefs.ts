import { useSyncExternalStore } from "react";
import { subscribeStoredPreference } from "@/lib/stored-preference-subscription";

/** When remote images in a message load: never, after asking per message, or always. */
export type MailRemoteImages = "never" | "ask" | "always";

/** Mail preferences of this device. A JMAP source maps signatures to the account's Identity later. */
export type MailPrefs = {
  /** Group messages into conversations in the list. */
  threaded: boolean;
  remoteImages: MailRemoteImages;
  /** Plain-text signature per account id. */
  signatures: Record<string, string>;
  /** Also sign replies and forwards. */
  signReplies: boolean;
};

export const MAIL_PREFS_DEFAULT: MailPrefs = {
  threaded: true,
  remoteImages: "ask",
  signatures: {},
  signReplies: true,
};

export const mailPrefsLabels = {
  threaded: "Group messages into conversations",
  threadedHint: "Off lists every message on its own row.",
  remoteImages: "Remote images",
  remoteImagesHint: "Allowed images load through this server, so senders never see your address.",
  remoteNever: "Never load",
  remoteAsk: "Ask for each message",
  remoteAlways: "Always load",
  signature: "Signature",
  signatureHint: "Added below new messages. Plain text.",
  signaturePlaceholder: "Your name, role, links",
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

function normalise(raw: unknown): MailPrefs {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<MailPrefs>;
  const signatures: Record<string, string> = {};
  if (value.signatures && typeof value.signatures === "object") {
    for (const [id, text] of Object.entries(value.signatures)) {
      if (typeof text === "string" && text.trim() !== "") signatures[id] = text;
    }
  }
  return {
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

/** The signature block for an account: a blank line, the dashes, the text. Empty when none is set. */
export function signatureBlock(prefs: MailPrefs, accountId: string): string {
  const text = prefs.signatures[accountId]?.trim();
  return text ? `-- \n${text}` : "";
}
