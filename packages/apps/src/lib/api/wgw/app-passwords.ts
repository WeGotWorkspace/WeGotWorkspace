import {
  type AccountSecuritySetError,
  listAccountSecurity,
  setAccountSecurity,
  setErrorStatus,
} from "@/lib/api/wgw/account-security-jmap";
import { parseApiErrorJson, wgwErrorMessageFromBody } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  SettingsAppPassword,
  SettingsAppPasswordCreated,
  SettingsAppPasswordCreateRequest,
  SettingsAppPasswordScopeRequest,
} from "@wgw/openapi-types/settings-types";

/**
 * Named app passwords for apps that cannot ask for a code (#2271, #2272), as the JMAP type
 * `AppPassword` (#3229). The plaintext comes back once, in the `created` answer of the
 * `AppPassword/set` that made it; `AppPassword/get` never carries it. Creating one asks for the
 * account password: a wrong one is `forbidden` (`current_password_invalid`), too many tries are
 * `rateLimit` (with `retryAfter`), more than 50 active ones are `overQuota`
 * (`app_password_limit`), a bad name is `invalidProperties`. The errors keep the status the
 * REST route answered (403, 429, 422, 400), so callers classify as before.
 */
export type AppPassword = SettingsAppPassword;

/** The scope a create sends; the response adds `ownerName`. */
export type AppPasswordCreateScope = SettingsAppPasswordScopeRequest;

export type AppPasswordCreated = SettingsAppPasswordCreated;

/**
 * With two-factor on, a current code instead of the account password (#2275); a wrong code is
 * 403 `mfa_code_invalid`, like replacing recovery codes.
 */
export type AppPasswordCreateInput =
  SettingsAppPasswordCreateRequest | { name: string; code: string; scope?: AppPasswordCreateScope };

export type AppPasswordOperations = {
  list: () => Promise<AppPassword[]>;
  create: (input: AppPasswordCreateInput) => Promise<AppPasswordCreated>;
  revoke: (id: string) => Promise<void>;
};

/** Longest name the server stores. */
export const APP_PASSWORD_NAME_MAX = 60;

/**
 * A 429. `retryAfterSeconds` is the `Retry-After` header when the server sent one, null
 * for a 429 without it.
 */
export class AppPasswordThrottledError extends WgwRequestError {
  readonly retryAfterSeconds: number | null;

  constructor(message: string, retryAfterSeconds: number | null, code?: string) {
    super(message, 429, code);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** At most this many active app passwords per user: 422 `app_password_limit`. */
export const APP_PASSWORD_LIMIT = 50;

/** The error for a failed settings request: 429 carries `Retry-After`, the rest status + code. */
export async function settingsRequestFailure(
  res: Response,
  method: string,
  path: string,
): Promise<WgwRequestError> {
  const body = await res.text();
  const detail = wgwErrorMessageFromBody(body, res.status, res.statusText);
  const parsed = parseApiErrorJson(body.trim())?.code;
  const code = typeof parsed === "string" ? parsed : undefined;
  const message = `${method} ${path} failed (${res.status}): ${detail}`;
  if (res.status === 429) {
    const seconds = Number(res.headers.get("Retry-After"));
    return new AppPasswordThrottledError(
      message,
      Number.isFinite(seconds) && seconds > 0 ? seconds : null,
      code,
    );
  }
  return new WgwRequestError(message, res.status, code);
}

/** The error a refused `AppPassword/set` create throws: 429 carries `retryAfter`, the rest status + code. */
export function appPasswordSetFailure(error: AccountSecuritySetError): WgwRequestError {
  const status = setErrorStatus(error);
  const code = error.code ?? error.type;
  const message = `AppPassword/set create failed (${status}): ${error.description ?? error.type}`;
  if (status === 429) {
    const seconds = Number(error.retryAfter);
    return new AppPasswordThrottledError(
      message,
      Number.isFinite(seconds) && seconds > 0 ? seconds : null,
      code,
    );
  }
  return new WgwRequestError(message, status, code, error.description);
}

export function createWgwAppPasswordOperations(): AppPasswordOperations {
  return {
    list: () => listAccountSecurity<AppPassword>("AppPassword"),
    create: async (input) => {
      const answer = await setAccountSecurity<AppPasswordCreated>("AppPassword", {
        create: { new: input },
      });
      const created = answer.created.new;
      if (created) return created;
      throw appPasswordSetFailure(
        answer.notCreated.new ?? { type: "serverFail", description: "No answer for the create." },
      );
    },
    revoke: async (id) => {
      // Already gone (another tab, another device) is what the user asked for.
      await setAccountSecurity("AppPassword", { destroy: [id] });
    },
  };
}

/** `abcdefghijklmnop` → `abcd efgh ijkl mnop`; the server strips the spaces again. */
export function formatAppPassword(password: string): string {
  return (
    password
      .replace(/\s+/g, "")
      .match(/.{1,4}/g)
      ?.join(" ") ?? ""
  );
}
