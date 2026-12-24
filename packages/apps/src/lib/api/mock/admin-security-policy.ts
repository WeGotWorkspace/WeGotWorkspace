import type {
  AdminSecurityPolicy,
  AdminSecurityPolicyImpact,
  AdminSecurityPolicyOperations,
  AdminSecurityPolicyPerson,
} from "@/lib/models/admin-security-policy";

const person = (username: string, displayName: string, skips = 0): AdminSecurityPolicyPerson => ({
  username,
  displayName,
  skips,
  lastSkippedAt: skips > 0 ? "2026-12-21T08:30:00+00:00" : null,
});

/** People in the mock install: two admins (one with two-factor on) and three users. */
const MOCK_PEOPLE = {
  adminsWithout: [person("alice", "Alice Admin")],
  usersWithout: [person("bob", "Bob Builder", 2), person("carol", "Carol Chen")],
  davAccountPassword: [person("bob", "Bob Builder", 2)],
  davClients: [person("bob", "Bob Builder", 2), person("dave", "Dave Davis")],
} as const;

export function mockSecurityPolicyImpact(
  twoFactor: AdminSecurityPolicy["twoFactor"],
  protocolSignIn: AdminSecurityPolicy["protocolSignIn"],
): AdminSecurityPolicyImpact {
  return {
    twoFactorPending:
      twoFactor === "off"
        ? []
        : twoFactor === "admins"
          ? [...MOCK_PEOPLE.adminsWithout]
          : [...MOCK_PEOPLE.adminsWithout, ...MOCK_PEOPLE.usersWithout],
    davAccountPassword: [...MOCK_PEOPLE.davAccountPassword],
    davClients: protocolSignIn === "off" ? [...MOCK_PEOPLE.davClients] : [],
  };
}

export function mockSecurityPolicy(
  overrides: Partial<AdminSecurityPolicy> = {},
): AdminSecurityPolicy {
  const base: AdminSecurityPolicy = {
    twoFactor: "off",
    protocolSignIn: "account_password_allowed",
    graceDays: 7,
    twoFactorDeadline: null,
    protocolDeadline: null,
    affected: mockSecurityPolicyImpact("off", "account_password_allowed"),
    changes: [],
  };
  return { ...base, ...overrides };
}

function addDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/** In-memory policy for Storybook and tests; a save logs a change as `admin`. */
export function createMockAdminSecurityPolicyOperations(
  initial: AdminSecurityPolicy = mockSecurityPolicy(),
): AdminSecurityPolicyOperations {
  let state = initial;
  return {
    fetchSecurityPolicy: async () => state,
    fetchSecurityPolicyImpact: async ({ twoFactor, protocolSignIn }) =>
      mockSecurityPolicyImpact(twoFactor, protocolSignIn),
    saveSecurityPolicy: async (values) => {
      const next = { ...state, ...values };
      const at = new Date().toISOString();
      const changes = [...state.changes];
      if (values.twoFactor && values.twoFactor !== state.twoFactor) {
        changes.unshift({
          actor: "admin",
          setting: "two_factor_policy",
          oldValue: state.twoFactor,
          newValue: values.twoFactor,
          at,
        });
      }
      if (values.protocolSignIn && values.protocolSignIn !== state.protocolSignIn) {
        changes.unshift({
          actor: "admin",
          setting: "protocol_sign_in_policy",
          oldValue: state.protocolSignIn,
          newValue: values.protocolSignIn,
          at,
        });
      }
      if (values.graceDays !== undefined && values.graceDays !== state.graceDays) {
        changes.unshift({
          actor: "admin",
          setting: "security_policy_grace_days",
          oldValue: String(state.graceDays),
          newValue: String(values.graceDays),
          at,
        });
      }
      state = {
        ...next,
        twoFactorDeadline: next.twoFactor === "off" ? null : addDays(next.graceDays),
        protocolDeadline:
          next.protocolSignIn === "app_passwords_only" ? addDays(next.graceDays) : null,
        affected: mockSecurityPolicyImpact(next.twoFactor, next.protocolSignIn),
        changes: changes.slice(0, 20),
      };
      return state;
    },
  };
}
