import { useEffect, useState } from "react";
import { History, KeyRound, ShieldCheck } from "lucide-react";
import { Callout } from "@/callout/src/callout";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { AdminSecurityConfirmDialog } from "@/admin-core/src/admin-security-confirm-dialog";
import { formatPolicyDay, securityLabels as labels } from "@/admin-core/src/admin-security-labels";
import { useAdminSecurityPolicy } from "@/admin-core/src/use-admin-security-policy";
import {
  PROTOCOL_POLICY_ORDER,
  TWO_FACTOR_POLICY_ORDER,
  type AdminSecurityPolicy,
  type AdminSecurityPolicyOperations,
  type AdminSecurityPolicyPerson,
} from "@/lib/models/admin-security-policy";

export type AdminSecurityPaneProps = {
  /** Missing outside a live or mock admin (some stories): the pane says it cannot read. */
  operations?: AdminSecurityPolicyOperations;
  /** Already-loaded policy (stories, tests); skips the first fetch. */
  policy?: AdminSecurityPolicy;
};

function PeopleList({
  people,
  showSkips,
}: {
  people: AdminSecurityPolicyPerson[];
  showSkips: boolean;
}) {
  if (people.length === 0) return null;
  return (
    <ul className="admin-security-pane__people">
      {people.map((person) => (
        <li key={person.username}>
          {person.displayName}
          {showSkips && person.skips > 0 ? (
            <span className="admin-security-pane__username"> {labels.skipped(person.skips)}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function changeValue(setting: string, value: string | null): string {
  if (value === null) return "–";
  if (setting === "two_factor_policy") {
    return labels.twoFactor[value as AdminSecurityPolicy["twoFactor"]] ?? value;
  }
  if (setting === "protocol_sign_in_policy") {
    return labels.protocol[value as AdminSecurityPolicy["protocolSignIn"]] ?? value;
  }
  return `${value} ${labels.graceUnit}`;
}

function GraceDaysInput({
  value,
  disabled,
  onSave,
}: {
  value: number;
  disabled: boolean;
  onSave: (days: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const days = Number(draft);
    if (Number.isInteger(days) && days >= 0 && days <= 90) onSave(days);
    else setDraft(String(value));
  };
  return (
    <Input
      id="admin-security-grace-days"
      type="number"
      min={0}
      max={90}
      className="admin-number-input"
      aria-describedby="admin-security-grace-unit"
      value={draft}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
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
  const twoFactorDay = formatPolicyDay(policy.twoFactorDeadline);
  const protocolDay = formatPolicyDay(policy.protocolDeadline);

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
            <PeopleList people={pending} showSkips />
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
            <PeopleList people={accountPassword} showSkips={false} />
          </div>
        ) : null}
        <FieldLabelRow
          layout="inline"
          label={labels.graceLabel}
          description={labels.graceDesc}
          htmlFor="admin-security-grace-days"
        >
          <span className="admin-security-pane__grace">
            <GraceDaysInput
              value={policy.graceDays}
              disabled={state.busy}
              onSave={state.saveGraceDays}
            />
            <span id="admin-security-grace-unit">{labels.graceUnit}</span>
          </span>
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
