import { useId } from "react";
import { Button } from "@/button/src/button";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import "./server-connection-fields.css";

/**
 * A secret row for a dialog: the field while one is being typed, "•••••••• Saved" with
 * Replace when one is stored. Empty keeps the stored secret.
 */
export function SecretFieldRow({
  label,
  description,
  value,
  onChange,
  stored,
  replacing,
  onReplace,
}: {
  label: string;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  /** A secret is already stored. */
  stored: boolean;
  /** The field is showing, not the stored marker. */
  replacing: boolean;
  onReplace: () => void;
}) {
  const id = useId();
  return (
    <FieldLabelRow
      layout="inline"
      fill
      label={label}
      description={replacing || !stored ? description : undefined}
      htmlFor={id}
    >
      {replacing || !stored ? (
        <Input
          id={id}
          variant="password"
          autoComplete="new-password"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      ) : (
        <span className="secret-field__saved">
          <span>
            <span aria-hidden>••••••••</span> Saved
          </span>
          <Button type="button" variant="ghost" label="Replace" onClick={onReplace} />
        </span>
      )}
    </FieldLabelRow>
  );
}

export type ServerConnectionValues = {
  host: string;
  /** As typed; empty can mean the usual port (see `portPlaceholder`). */
  port: string;
  security: string;
  username: string;
  password: string;
};

export type ServerConnectionFieldsProps = {
  values: ServerConnectionValues;
  onChange: (patch: Partial<ServerConnectionValues>) => void;
  securityOptions: readonly { value: string; label: string }[];
  hostLabel?: string;
  hostPlaceholder?: string;
  hostHint?: string;
  portPlaceholder?: string;
  portHint?: string;
  usernameHint?: string;
  /** Shown in an empty username field, e.g. the incoming username an empty outgoing one uses. */
  usernamePlaceholder?: string;
  /** A password is already stored on the server. */
  passwordStored: boolean;
  /** The password field is showing (a new password is being typed). */
  replacingPassword: boolean;
  onReplacePassword: () => void;
};

/**
 * The rows both mail dialogs share: server, port with its security, username and password.
 * Anything only one of them has (a From address) goes after it, as the dialog's own row.
 */
export function ServerConnectionFields({
  values,
  onChange,
  securityOptions,
  hostLabel = "Host",
  hostPlaceholder,
  hostHint,
  portPlaceholder,
  portHint,
  usernameHint,
  usernamePlaceholder,
  passwordStored,
  replacingPassword,
  onReplacePassword,
}: ServerConnectionFieldsProps) {
  const hostId = useId();
  const portId = useId();
  const usernameId = useId();
  return (
    <>
      <FieldLabelRow layout="inline" fill label={hostLabel} description={hostHint} htmlFor={hostId}>
        <Input
          id={hostId}
          {...NO_AUTOFILL}
          spellCheck={false}
          placeholder={hostPlaceholder}
          value={values.host}
          onChange={(event) => onChange({ host: event.currentTarget.value })}
        />
      </FieldLabelRow>
      <FieldLabelRow layout="inline" label="Port" description={portHint} htmlFor={portId}>
        <span className="server-connection-fields__port">
          <Input
            id={portId}
            inputMode="numeric"
            spellCheck={false}
            placeholder={portPlaceholder}
            value={values.port}
            onChange={(event) => onChange({ port: event.currentTarget.value })}
          />
          <Select value={values.security} onValueChange={(security) => onChange({ security })}>
            <CollectionGhostSelectTrigger aria-label="Security" label={<SelectValue />} />
            <SelectContent align="end">
              {securityOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </span>
      </FieldLabelRow>
      <FieldLabelRow
        layout="inline"
        fill
        label="Username"
        description={usernameHint}
        htmlFor={usernameId}
      >
        <Input
          id={usernameId}
          {...NO_AUTOFILL}
          spellCheck={false}
          placeholder={usernamePlaceholder}
          value={values.username}
          onChange={(event) => onChange({ username: event.currentTarget.value })}
        />
      </FieldLabelRow>
      <SecretFieldRow
        label="Password"
        value={values.password}
        onChange={(password) => onChange({ password })}
        stored={passwordStored}
        replacing={replacingPassword}
        onReplace={onReplacePassword}
      />
    </>
  );
}
