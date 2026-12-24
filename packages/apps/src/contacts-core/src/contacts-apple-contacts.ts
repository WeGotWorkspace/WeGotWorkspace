import { isApiError } from "@/lib/api/api-error";
import {
  APP_PASSWORD_LIMIT,
  APP_PASSWORD_NAME_MAX,
  AppPasswordThrottledError,
  type AppPasswordCreateScope,
  type AppPassword,
  type AppPasswordCreated,
  type AppPasswordCreateInput,
} from "@/lib/api/wgw/app-passwords";
import { normalizeTotpCode } from "@/lib/api/wgw/auth-sign-in";
import { isFetchNetworkError } from "@/lib/offline/core/browser-online";
import type { ContactsUILabels } from "@/contacts-core/src/contacts-labels";

/**
 * "Add to Apple Contacts" for a Team address book (#2511). Apple Contacts shows one address
 * book per CardDAV account, so a Team book never appears next to the personal one. An app
 * password scoped to that one book, used in a new account, makes Apple sync exactly that book.
 */

/** What the address book dialog needs from the app to offer it; undefined hides the section. */
export type ContactsAppleContactsSource = {
  /** The signed-in username: the CardDAV account name. */
  username: string;
  /** The web app's origin, no path: the CardDAV server for the new account. */
  serverUrl: string;
  createAppPassword: (input: AppPasswordCreateInput) => Promise<AppPasswordCreated>;
  /** The active app passwords (`GET /settings/app-passwords`): what the status tag reads. */
  listAppPasswords: () => Promise<AppPassword[]>;
  /** `DELETE /settings/app-passwords/{id}`: a regenerated password replaces the old one. */
  revokeAppPassword: (id: number) => Promise<void>;
  /** Whether two-factor sign-in is on (`GET /me`): asks for a code instead of the password. */
  readTwoFactorOn: () => Promise<boolean>;
};

const NAME_SUFFIX = " contacts";

/** Server ids of a Team's address book are `group-{slug}`. */
export function isTeamAddressBookId(bookId: string): boolean {
  return bookId.startsWith("group-") && bookId.length > "group-".length;
}

/** The owner the API names for an address book of the web app: `personal` or `group-{slug}`. */
export function appleContactsOwner(bookId: string): string {
  return bookId === "default" ? "personal" : bookId;
}

/**
 * Whether an app password serves this address book: it reaches Contacts (every app, or Contacts
 * among them), is for exactly this book's owner, and its book is still reachable. A password
 * for every owner (owner null), another owner or no Contacts does not count.
 */
export function appPasswordServesBook(
  password: Pick<AppPassword, "scope" | "available">,
  bookId: string,
): boolean {
  const { apps, owner } = password.scope;
  return (
    password.available &&
    (apps === null || apps.includes("contacts")) &&
    owner === appleContactsOwner(bookId)
  );
}

/**
 * The passwords this dialog makes for a book: Contacts alone, for exactly its owner. A
 * regenerated password replaces these; passwords of other shapes (other apps, other owners,
 * every owner) are never revoked by it.
 */
export function appleContactsOwnPasswordIds(
  passwords: readonly Pick<AppPassword, "id" | "scope">[],
  bookId: string,
): number[] {
  return passwords
    .filter(
      ({ scope }) =>
        scope.apps?.length === 1 &&
        scope.apps[0] === "contacts" &&
        scope.owner === appleContactsOwner(bookId),
    )
    .map(({ id }) => id);
}

/** `Design contacts`, cut to the length the server stores. */
export function appleContactsPasswordName(bookName: string): string {
  const full = `${bookName.trim()}${NAME_SUFFIX}`;
  if (full.length <= APP_PASSWORD_NAME_MAX) return full;
  return `${full.slice(0, APP_PASSWORD_NAME_MAX - 1).trimEnd()}…`;
}

export function appleContactsScope(bookId: string): AppPasswordCreateScope {
  return { apps: ["contacts"], owner: appleContactsOwner(bookId) };
}

/** The create body: the account password, or with two-factor on a current code. */
export function appleContactsCreateInput(
  book: { id: string; name: string },
  secret: string,
  twoFactorOn: boolean,
): AppPasswordCreateInput {
  const name = appleContactsPasswordName(book.name);
  const scope = appleContactsScope(book.id);
  return twoFactorOn
    ? { name, code: normalizeTotpCode(secret), scope }
    : { name, currentPassword: secret, scope };
}

export type AppleContactsFailureLabels = Pick<
  ContactsUILabels,
  | "appleContactsWrongPassword"
  | "appleContactsWrongCode"
  | "appleContactsThrottled"
  | "appleContactsLimitReached"
  | "appleContactsOffline"
  | "appleContactsCreateFailed"
>;

/** Where a failed create shows: under the password or code field, or as a line in the dialog. */
export type AppleContactsFailure = {
  field: "secret" | "form";
  message: string;
  /** A wrong code: the field adds the phone-clock hint. */
  wrongCode: boolean;
};

function formatTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(ms);
}

/** Decided on status and the server's code, never the message. */
export function appleContactsFailure(
  error: unknown,
  twoFactorOn: boolean,
  labels: AppleContactsFailureLabels,
  now = Date.now(),
): AppleContactsFailure {
  const form = (message: string): AppleContactsFailure => ({
    field: "form",
    message,
    wrongCode: false,
  });
  const secret = (message: string, wrongCode = false): AppleContactsFailure => ({
    field: "secret",
    message,
    wrongCode,
  });
  if (error instanceof AppPasswordThrottledError) {
    const seconds = error.retryAfterSeconds;
    return secret(labels.appleContactsThrottled(seconds ? formatTime(now + seconds * 1000) : null));
  }
  if (isFetchNetworkError(error)) return form(labels.appleContactsOffline);
  if (!isApiError(error)) return form(labels.appleContactsCreateFailed);
  if (error.code === "app_password_limit") {
    return form(labels.appleContactsLimitReached(APP_PASSWORD_LIMIT));
  }
  if (error.status === 429) return secret(labels.appleContactsThrottled(null));
  if (error.code === "mfa_code_invalid" || error.status === 422) {
    return secret(labels.appleContactsWrongCode, true);
  }
  if (error.status === 403) {
    return twoFactorOn
      ? secret(labels.appleContactsWrongCode, true)
      : secret(labels.appleContactsWrongPassword);
  }
  return form(labels.appleContactsCreateFailed);
}
