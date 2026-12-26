import type {
  AdminSecurityPolicy as WgwAdminSecurityPolicy,
  AdminSecurityPolicyImpact as WgwAdminSecurityPolicyImpact,
  AdminSecurityPolicyPerson as WgwAdminSecurityPolicyPerson,
  AdminSecurityPolicySaveRequest as WgwAdminSecurityPolicySaveRequest,
} from "@wgw/openapi-types/admin-types";

/**
 * The admin security policy (#3049): who must use two-factor sign-in, how calendar, contacts
 * and files apps sign in over DAV, and the grace period before either is enforced.
 */
export type AdminSecurityPolicy = WgwAdminSecurityPolicy;

export type AdminSecurityPolicyImpact = WgwAdminSecurityPolicyImpact;

export type AdminSecurityPolicyPerson = WgwAdminSecurityPolicyPerson;

export type AdminSecurityPolicySave = WgwAdminSecurityPolicySaveRequest;

export type AdminTwoFactorPolicy = AdminSecurityPolicy["twoFactor"];

export type AdminProtocolSignInPolicy = AdminSecurityPolicy["protocolSignIn"];

export type AdminSecurityPolicyOperations = {
  fetchSecurityPolicy: (opts?: { signal?: AbortSignal }) => Promise<AdminSecurityPolicy>;
  fetchSecurityPolicyImpact: (
    proposed: { twoFactor: AdminTwoFactorPolicy; protocolSignIn: AdminProtocolSignInPolicy },
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminSecurityPolicyImpact>;
  saveSecurityPolicy: (
    values: AdminSecurityPolicySave,
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminSecurityPolicy>;
};

export const TWO_FACTOR_POLICY_ORDER: readonly AdminTwoFactorPolicy[] = [
  "off",
  "admins",
  "everyone",
];

export const PROTOCOL_POLICY_ORDER: readonly AdminProtocolSignInPolicy[] = [
  "account_password_allowed",
  "app_passwords_only",
  "off",
];

/** Whether `next` asks more of people than `current`: the change that needs a confirm. */
export function isStricter<T extends string>(order: readonly T[], current: T, next: T): boolean {
  return order.indexOf(next) > order.indexOf(current);
}

/** The grace periods the admin pane offers, in days; the API accepts any 0–90. */
export const GRACE_DAY_OPTIONS: readonly number[] = [0, 1, 3, 7, 14, 30];
