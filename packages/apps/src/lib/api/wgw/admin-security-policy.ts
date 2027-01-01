import {
  fetchAdminSecurityPolicyImpact,
  fetchAdminSingleton,
  updateAdminSingleton,
} from "@/lib/api/wgw/admin-jmap";
import type {
  AdminSecurityPolicy,
  AdminSecurityPolicyImpact,
  AdminSecurityPolicyOperations,
} from "@/lib/models/admin-security-policy";

/** The `AdminSecurityPolicy` object without its JMAP id. */
function policyOf(object: AdminSecurityPolicy & { id?: string }): AdminSecurityPolicy {
  const { id: _id, ...policy } = object;
  return policy;
}

/**
 * The security policy (#3049) over JMAP (#3231): `AdminSecurityPolicy/get`, `/set` and
 * `/impact`. A refusal keeps the server's sentence and machine code (`mfa_required_for_policy`).
 */
export function createWgwAdminSecurityPolicyOperations(): AdminSecurityPolicyOperations {
  return {
    fetchSecurityPolicy: async (opts) =>
      policyOf(await fetchAdminSingleton<AdminSecurityPolicy>("AdminSecurityPolicy", opts)),
    fetchSecurityPolicyImpact: (proposed, opts) =>
      fetchAdminSecurityPolicyImpact<AdminSecurityPolicyImpact>(proposed, opts),
    saveSecurityPolicy: async (values, opts) =>
      policyOf(
        await updateAdminSingleton<AdminSecurityPolicy>(
          "AdminSecurityPolicy",
          values as Record<string, unknown>,
          opts,
        ),
      ),
  };
}
