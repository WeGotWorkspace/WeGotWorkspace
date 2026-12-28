import { useCallback, useEffect, useState } from "react";
import { isApiError } from "@/lib/api/api-error";
import {
  isStricter,
  PROTOCOL_POLICY_ORDER,
  TWO_FACTOR_POLICY_ORDER,
  type AdminProtocolSignInPolicy,
  type AdminSecurityPolicy,
  type AdminSecurityPolicyOperations,
  type AdminSecurityPolicyPerson,
  type AdminSecurityPolicySave,
  type AdminTwoFactorPolicy,
} from "@/lib/models/admin-security-policy";
import { securityLabels as labels } from "@/admin-core/src/admin-security-labels";

/** A stricter value waits here until the admin confirms the people it names. */
export type SecurityPolicyConfirm = {
  kind: "two_factor" | "app_passwords" | "dav_off";
  values: AdminSecurityPolicySave;
  people: AdminSecurityPolicyPerson[];
  /** When skipping or the account password ends; null when at once. */
  deadline: string | null;
};

export type AdminSecurityPolicyState = {
  policy: AdminSecurityPolicy | null;
  loadFailed: boolean;
  busy: boolean;
  /** The server's sentence for a refused save (two-factor off for the saving admin). */
  error: string;
  confirm: SecurityPolicyConfirm | null;
  chooseTwoFactor: (value: AdminTwoFactorPolicy) => void;
  chooseProtocol: (value: AdminProtocolSignInPolicy) => void;
  saveGraceDays: (value: number) => void;
  applyConfirm: () => void;
  cancelConfirm: () => void;
};

function deadlineIn(days: number): string | null {
  return days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
}

/**
 * The admin Security pane's state (#3049): loads the policy, saves looser values at once, and
 * asks for a confirm that names the affected people before a stricter one.
 */
export function useAdminSecurityPolicy(
  operations: AdminSecurityPolicyOperations | undefined,
  initial?: AdminSecurityPolicy,
): AdminSecurityPolicyState {
  const [policy, setPolicy] = useState<AdminSecurityPolicy | null>(initial ?? null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<SecurityPolicyConfirm | null>(null);

  useEffect(() => {
    if (initial) return;
    if (!operations) {
      setLoadFailed(true);
      return;
    }
    const controller = new AbortController();
    operations
      .fetchSecurityPolicy({ signal: controller.signal })
      .then((next) => setPolicy(next))
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [initial, operations]);

  const save = useCallback(
    async (values: AdminSecurityPolicySave) => {
      if (!operations) return;
      setBusy(true);
      setError("");
      try {
        setPolicy(await operations.saveSecurityPolicy(values));
      } catch (cause) {
        setError(isApiError(cause) && cause.status === 409 ? cause.message : labels.saveFailed);
      } finally {
        setBusy(false);
      }
    },
    [operations],
  );

  const ask = useCallback(
    async (kind: SecurityPolicyConfirm["kind"], values: AdminSecurityPolicySave) => {
      if (!policy || !operations) return;
      setBusy(true);
      setError("");
      try {
        const impact = await operations.fetchSecurityPolicyImpact({
          twoFactor: values.twoFactor ?? policy.twoFactor,
          protocolSignIn: values.protocolSignIn ?? policy.protocolSignIn,
        });
        const people =
          kind === "two_factor"
            ? impact.twoFactorPending
            : kind === "app_passwords"
              ? impact.davAccountPassword
              : impact.davClients;
        setConfirm({
          kind,
          values,
          people,
          deadline: kind === "dav_off" ? null : deadlineIn(policy.graceDays),
        });
      } catch {
        setError(labels.saveFailed);
      } finally {
        setBusy(false);
      }
    },
    [operations, policy],
  );

  return {
    policy,
    loadFailed,
    busy,
    error,
    confirm,
    chooseTwoFactor: (value) => {
      if (!policy || value === policy.twoFactor) return;
      if (isStricter(TWO_FACTOR_POLICY_ORDER, policy.twoFactor, value)) {
        void ask("two_factor", { twoFactor: value });
        return;
      }
      void save({ twoFactor: value });
    },
    chooseProtocol: (value) => {
      if (!policy || value === policy.protocolSignIn) return;
      if (isStricter(PROTOCOL_POLICY_ORDER, policy.protocolSignIn, value)) {
        void ask(value === "off" ? "dav_off" : "app_passwords", { protocolSignIn: value });
        return;
      }
      void save({ protocolSignIn: value });
    },
    saveGraceDays: (value) => {
      if (!policy || !Number.isInteger(value) || value < 0 || value > 90) return;
      if (value !== policy.graceDays) void save({ graceDays: value });
    },
    applyConfirm: () => {
      if (!confirm) return;
      setConfirm(null);
      void save(confirm.values);
    },
    cancelConfirm: () => setConfirm(null),
  };
}
