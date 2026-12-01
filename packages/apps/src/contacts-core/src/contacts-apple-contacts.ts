import { isApiError } from "@/lib/api/api-error";
import {
  APP_PASSWORD_LIMIT,
  APP_PASSWORD_NAME_MAX,
  AppPasswordThrottledError,
  type AppPasswordCreateScope,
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
  /** Whether two-factor sign-in is on (`GET /me`): asks for a code instead of the password. */
  readTwoFactorOn: () => Promise<boolean>;
};

const NAME_SUFFIX = " contacts";

/** Server ids of a Team's address book are `group-{slug}`. */
export function isTeamAddressBookId(bookId: string): boolean {
  return bookId.startsWith("group-") && bookId.length > "group-".length;
}

/** `Design contacts`, cut to the length the server stores. */
export function appleContactsPasswordName(bookName: string): string {
  const full = `${bookName.trim()}${NAME_SUFFIX}`;
  if (full.length <= APP_PASSWORD_NAME_MAX) return full;
  return `${full.slice(0, APP_PASSWORD_NAME_MAX - 1).trimEnd()}…`;
}

export function appleContactsScope(bookId: string): AppPasswordCreateScope {
  // The web app names the personal book "default"; the API names that owner "personal".
  return { apps: ["contacts"], owner: bookId === "default" ? "personal" : bookId };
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
