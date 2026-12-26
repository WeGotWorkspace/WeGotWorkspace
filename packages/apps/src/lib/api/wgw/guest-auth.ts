import { apiErrorText } from "@/lib/api/wgw/error-text";
import { rememberAccountOrigin } from "@/lib/api/wgw/external-account";
import {
  parseApiErrorJson,
  wgwApiBaseUrl,
  wgwApplyMemberTokens,
  wgwLiveApiEnabled,
} from "@/lib/api/wgw/http";

/**
 * Sign-in for people from outside (Epic #2840). A guest has no password: they come in by
 * accepting an invitation, and later by a sign-in link sent to the invited address. Both
 * end in a normal session with `role: user`; the refresh token is the HttpOnly cookie.
 */

/** Why an invitation or a sign-in link did not work, as the page words it. */
export type GuestAuthFailure =
  "name_required" | "expired" | "dormant" | "existing_account" | "invalid" | "throttled" | "failed";

export class GuestAuthError extends Error {
  constructor(
    readonly reason: GuestAuthFailure,
    message: string,
  ) {
    super(message);
    this.name = "GuestAuthError";
  }
}

export type GuestInvitationAccepted = {
  /** The shared item the invitation was for: the page opens it. */
  sharePath: string;
};

export type GuestAuthOperations = {
  acceptInvitation: (token: string, displayName?: string) => Promise<GuestInvitationAccepted>;
  requestSignInLink: (email: string) => Promise<void>;
  signInWithLink: (token: string) => Promise<void>;
};

function failureFor(status: number, code: string | undefined): GuestAuthFailure {
  if (code === "display_name_required") return "name_required";
  if (code === "invite_expired" || status === 410) return "expired";
  if (code === "existing_account") return "existing_account";
  if (code === "invite_dormant" || status === 409) return "dormant";
  if (status === 429) return "throttled";
  if (status === 400 || status === 404) return "invalid";
  return "failed";
}

async function postGuest(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${wgwApiBaseUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    // The refresh token comes back as an HttpOnly cookie.
    credentials: "same-origin",
  });
  const text = await res.text();
  const parsed = text ? parseApiErrorJson(text) : null;
  if (!res.ok) {
    const code = typeof parsed?.code === "string" ? parsed.code : undefined;
    const message = apiErrorText(parsed) ?? `HTTP ${res.status}`;
    throw new GuestAuthError(failureFor(res.status, code), message);
  }
  return parsed ?? {};
}

/** The token from a link's fragment (`#token=…`); the fragment never reaches a server log. */
export function guestTokenFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token")?.trim();
  return token ? token : null;
}

export const liveGuestAuthOperations: GuestAuthOperations = {
  async acceptInvitation(token, displayName) {
    if (!wgwLiveApiEnabled()) return { sharePath: "/" };
    const body = await postGuest("/auth/guest-invitations/accept", {
      token,
      ...(displayName ? { displayName } : {}),
    });
    wgwApplyMemberTokens(body);
    // Only guests come in here; the full load that follows must start knowing that.
    rememberAccountOrigin("guest");
    const share = (body as { share?: { path?: unknown } }).share;
    return { sharePath: typeof share?.path === "string" ? share.path : "/" };
  },
  async requestSignInLink(email) {
    if (!wgwLiveApiEnabled()) return;
    await postGuest("/auth/guest-sign-in-links", { email: email.trim() });
  },
  async signInWithLink(token) {
    if (!wgwLiveApiEnabled()) return;
    wgwApplyMemberTokens(await postGuest("/auth/guest-sessions", { token }));
    rememberAccountOrigin("guest");
  },
};
