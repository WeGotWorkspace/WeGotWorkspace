import { History, KeyRound, ShieldCheck } from "lucide-react";
import { Callout } from "@/callout/src/callout";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { AdminSecurityPeople } from "@/admin-core/src/admin-security-people";
import { AdminSecurityConfirmDialog } from "@/admin-core/src/admin-security-confirm-dialog";
import { securityLabels as labels } from "@/admin-core/src/admin-security-labels";
import { formatDayMonth } from "@/lib/datetime/format-day-month";
import { useAdminSecurityPolicy } from "@/admin-core/src/use-admin-security-policy";
import {
  GRACE_DAY_OPTIONS,
  PROTOCOL_POLICY_ORDER,
  TWO_FACTOR_POLICY_ORDER,
  type AdminSecurityPolicy,
  type AdminSecurityPolicyOperations,
} from "@/lib/models/admin-security-policy";

export type AdminSecurityPaneProps = {
  /** Missing outside a live or mock admin (some stories): the pane says it cannot read. */
  operations?: AdminSecurityPolicyOperations;
  /** Already-loaded policy (stories, tests); skips the first fetch. */
  policy?: AdminSecurityPolicy;
};

function changeValue(setting: string, value: string | null): string {
  if (value === null) return "–";
  if (setting === "two_factor_policy") {
    return labels.twoFactor[value as AdminSecurityPolicy["twoFactor"]] ?? value;
  }
  if (setting === "protocol_sign_in_policy") {
    return labels.protocol[value as AdminSecurityPolicy["protocolSignIn"]] ?? value;
  }
  return labels.graceOption(Number(value));
}

function GraceDaysSelect({
  value,
  disabled,
  onSave,
}: {
  value: number;
  disabled: boolean;
  onSave: (days: number) => void;
}) {
  // A value set elsewhere (the CLI) that is not one of the options still shows.
  const options = GRACE_DAY_OPTIONS.includes(value)
    ? GRACE_DAY_OPTIONS
    : [...GRACE_DAY_OPTIONS, value].sort((a, b) => a - b);
  return (
    <Select
      value={String(value)}
      disabled={disabled}
      onValueChange={(next) => onSave(Number(next))}
    >
      <CollectionGhostSelectTrigger id="admin-security-grace-days" label={<SelectValue />} />
      <SelectContent align="end">
        {options.map((days) => (
          <SelectItem key={days} value={String(days)}>
            {labels.graceOption(days)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Admin → Security (#3049): required two-factor, how DAV apps sign in, the grace period, who
 * is still affected, and the recent changes. Saves on change; a stricter value asks first.
 */
export function AdminSecurityPane({ operations, policy: initial }: AdminSecurityPaneProps) {
  const state = useAdminSecurityPolicy(operations, initial);
  const { policy } = state;

  if (!policy) {
    return (
      <WorkspacePageSection title={labels.twoFactorSection} icon={<ShieldCheck aria-hidden />}>
        <p className="workspace-page-section__lead">
          {state.loadFailed ? labels.loadFailed : "Reading the security policy…"}
        </p>
      </WorkspacePageSection>
    );
  }

  const pending = policy.affected.twoFactorPending;
  const accountPassword = policy.affected.davAccountPassword;
  const twoFactorDay = formatDayMonth(policy.twoFactorDeadline);
  const protocolDay = formatDayMonth(policy.protocolDeadline);

  return (
    <>
      {state.error ? (
        <Callout
          className="admin-pane-callout"
          severity="warning"
          title={labels.saveFailed}
          message={state.error}
        />
      ) : null}

      <WorkspacePageSection title={labels.twoFactorSection} icon={<ShieldCheck aria-hidden />}>
        <FieldLabelRow
          layout="inline"
          label={labels.twoFactorLabel}
          description={labels.twoFactorDesc}
          htmlFor="admin-security-two-factor"
        >
          <Select
            value={policy.twoFactor}
            disabled={state.busy}
            onValueChange={(value) =>
              state.chooseTwoFactor(value as AdminSecurityPolicy["twoFactor"])
            }
          >
            <CollectionGhostSelectTrigger id="admin-security-two-factor" label={<SelectValue />} />
            <SelectContent align="end">
              {TWO_FACTOR_POLICY_ORDER.map((value) => (
                <SelectItem key={value} value={value}>
                  {labels.twoFactor[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldLabelRow>
        {policy.twoFactor !== "off" ? (
          <div className="admin-security-pane__status" role="status">
            <p>
              {pending.length === 0
                ? labels.pendingNone
                : labels.pending(pending.length, twoFactorDay)}
            </p>
            <AdminSecurityPeople people={pending} showSkips />
          </div>
        ) : null}
      </WorkspacePageSection>

      <WorkspacePageSection title={labels.protocolSection} icon={<KeyRound aria-hidden />}>
        <FieldLabelRow
          layout="inline"
          label={labels.protocolLabel}
          description={labels.protocolDesc}
          htmlFor="admin-security-protocol"
        >
          <Select
            value={policy.protocolSignIn}
            disabled={state.busy}
            onValueChange={(value) =>
              state.chooseProtocol(value as AdminSecurityPolicy["protocolSignIn"])
            }
          >
            <CollectionGhostSelectTrigger id="admin-security-protocol" label={<SelectValue />} />
            <SelectContent align="end">
              {PROTOCOL_POLICY_ORDER.map((value) => (
                <SelectItem key={value} value={value}>
                  {labels.protocol[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldLabelRow>
        {policy.protocolSignIn !== "off" ? (
          <div className="admin-security-pane__status" role="status">
            <p>
              {accountPassword.length === 0
                ? labels.accountPasswordNone
                : labels.accountPassword(accountPassword.length)}
              {protocolDay ? ` ${labels.accountPasswordDeadline(protocolDay)}` : ""}
            </p>
            <AdminSecurityPeople people={accountPassword} />
          </div>
        ) : null}
        <FieldLabelRow
          layout="inline"
          label={labels.graceLabel}
          description={labels.graceDesc}
          htmlFor="admin-security-grace-days"
        >
          <GraceDaysSelect
            value={policy.graceDays}
            disabled={state.busy}
            onSave={state.saveGraceDays}
          />
        </FieldLabelRow>
      </WorkspacePageSection>

      <WorkspacePageSection title={labels.changesSection} icon={<History aria-hidden />}>
        {policy.changes.length === 0 ? (
          <p className="workspace-page-section__lead">{labels.changesNone}</p>
        ) : (
          <ul className="admin-security-pane__changes">
            {policy.changes.map((change) => (
              <li key={`${change.at}-${change.setting}`}>
                <span>
                  {labels.settingName[change.setting] ?? change.setting}:{" "}
                  {changeValue(change.setting, change.oldValue)} →{" "}
                  {changeValue(change.setting, change.newValue)}
                </span>
                <span className="admin-security-pane__username">
                  {change.actor}, {new Date(change.at).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </WorkspacePageSection>

      <AdminSecurityConfirmDialog
        confirm={state.confirm}
        onApply={state.applyConfirm}
        onCancel={state.cancelConfirm}
      />
    </>
  );
}
