import { apiErrorText } from "@/lib/api/wgw/error-text";
import { parseApiErrorJson, wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  AdminSecurityPolicy,
  AdminSecurityPolicyImpact,
  AdminSecurityPolicyOperations,
} from "@/lib/models/admin-security-policy";

/** A failed request keeps the server's sentence and machine code (`mfa_required_for_policy`). */
async function refused(res: Response, what: string): Promise<WgwRequestError> {
  const parsed = parseApiErrorJson((await res.text()).trim());
  const message = apiErrorText(parsed) ?? `${what} failed (${res.status})`;
  const code = typeof parsed?.code === "string" ? parsed.code : undefined;
  return new WgwRequestError(message, res.status, code);
}

/** `GET/PUT /admin/security-policy` and its impact preview (#3049). */
export function createWgwAdminSecurityPolicyOperations(): AdminSecurityPolicyOperations {
  return {
    fetchSecurityPolicy: async (opts) => {
      const res = await wgwFetch("/admin/security-policy", { signal: opts?.signal });
      if (!res.ok) throw await refused(res, "GET /admin/security-policy");
      return (await wgwReadJson(res)) as AdminSecurityPolicy;
    },
    fetchSecurityPolicyImpact: async (proposed, opts) => {
      const query = new URLSearchParams(proposed).toString();
      const res = await wgwFetch(`/admin/security-policy/impact?${query}`, {
        signal: opts?.signal,
      });
      if (!res.ok) throw await refused(res, "GET /admin/security-policy/impact");
      return (await wgwReadJson(res)) as AdminSecurityPolicyImpact;
    },
    saveSecurityPolicy: async (values, opts) => {
      const res = await wgwFetch("/admin/security-policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
        signal: opts?.signal,
      });
      if (!res.ok) throw await refused(res, "PUT /admin/security-policy");
      return (await wgwReadJson(res)) as AdminSecurityPolicy;
    },
  };
}
