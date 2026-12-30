import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { MailAddress } from "@/lib/models/mail-types";
import { Input } from "@/ui/input";
import { Tag } from "@/tag/src/tag";
import { parseRecipient } from "@/mail-core/src/mail-compose-model";
import { addressLabel } from "@/mail-core/src/mail-thread-utils";
import { NO_AUTOFILL } from "@/ui/no-autofill";

export type MailRecipientFieldProps = {
  /** Visible caption: To, Cc, Bcc. */
  label: string;
  value: MailAddress[];
  onChange: (next: MailAddress[]) => void;
  /** People offered while typing. */
  suggestions: readonly MailAddress[];
  placeholder?: string;
  removeLabel: (who: string) => string;
  invalidMessage: string;
  autoFocus?: boolean;
};

const MAX_SUGGESTIONS = 6;

/** A recipient list: chips, plus an input that completes from people you know or takes a typed address. */
export function MailRecipientField({
  label,
  value,
  onChange,
  suggestions,
  placeholder,
  removeLabel,
  invalidMessage,
  autoFocus,
}: MailRecipientFieldProps) {
  const inputId = useId();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [invalid, setInvalid] = useState(false);

  const matches = useMemo(() => {
    const needle = text.trim().toLowerCase();
    if (!needle) return [];
    const taken = new Set(value.map((address) => address.email.toLowerCase()));
    return suggestions
      .filter((person) => !taken.has(person.email.toLowerCase()))
      .filter((person) => `${person.name ?? ""} ${person.email}`.toLowerCase().includes(needle))
      .slice(0, MAX_SUGGESTIONS);
  }, [text, suggestions, value]);
  const showList = open && matches.length > 0;

  const add = (address: MailAddress) => {
    if (!value.some((item) => item.email.toLowerCase() === address.email.toLowerCase())) {
      onChange([...value, address]);
    }
    setText("");
    setInvalid(false);
    setHighlight(0);
  };

  /** Takes what is typed as an address. Returns false when it is not one. */
  const commitTyped = (raw: string = text): boolean => {
    if (!raw.trim()) return true;
    const parsed = parseRecipient(raw);
    if (!parsed) {
      setInvalid(true);
      return false;
    }
    add(parsed);
    return true;
  };

  /** Commits every complete address in `raw`; an unfinished or invalid tail stays in the field. */
  const commitList = (raw: string) => {
    const parts = raw.split(/[,;]/);
    const tail = parts.pop() ?? "";
    const next = [...value];
    let bad = "";
    for (const part of parts) {
      if (!part.trim()) continue;
      const parsed = parseRecipient(part);
      if (!parsed) {
        bad = part.trim();
        continue;
      }
      if (!next.some((item) => item.email.toLowerCase() === parsed.email.toLowerCase())) {
        next.push(parsed);
      }
    }
    if (next.length !== value.length) onChange(next);
    setText(bad || tail.trimStart());
    setInvalid(Boolean(bad));
    setHighlight(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && matches.length > 0) {
      event.preventDefault();
      setOpen(true);
      setHighlight((index) => (index + 1) % matches.length);
    } else if (event.key === "ArrowUp" && matches.length > 0) {
      event.preventDefault();
      setHighlight((index) => (index - 1 + matches.length) % matches.length);
    } else if (event.key === "Enter" || event.key === "," || event.key === ";") {
      if (showList && event.key === "Enter") {
        event.preventDefault();
        add(matches[Math.min(highlight, matches.length - 1)]);
      } else if (event.currentTarget.value.trim()) {
        event.preventDefault();
        commitTyped(event.currentTarget.value);
      }
    } else if (event.key === "Escape" && showList) {
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "Backspace" && text === "" && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div className="mail-compose__row">
      <label className="mail-compose__label" htmlFor={inputId}>
        {label}
      </label>
      <div className="mail-recipients">
        {value.map((address) => (
          <Tag
            key={address.email}
            label={addressLabel(address)}
            size="lg"
            removable
            onRemove={() => onChange(value.filter((item) => item.email !== address.email))}
            removeAriaLabel={removeLabel(addressLabel(address))}
          />
        ))}
        <Input
          ref={inputRef}
          id={inputId}
          variant="ghost"
          size="sm"
          className="mail-recipients__input"
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-activedescendant={showList ? `${listId}-${highlight}` : undefined}
          value={text}
          placeholder={value.length === 0 ? placeholder : undefined}
          autoFocus={autoFocus}
          {...NO_AUTOFILL}
          onChange={(event) => {
            const next = event.target.value;
            // A comma or semicolon ends an address, typed or pasted ("a@x.org, b@x.org").
            if (/[,;]/.test(next)) {
              commitList(next);
              return;
            }
            setText(next);
            setInvalid(false);
            setOpen(true);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            // Leaving the field keeps a valid address; an invalid one stays to be fixed.
            setOpen(false);
            commitTyped(event.currentTarget.value);
          }}
          onFocus={() => setOpen(true)}
        />
        {showList ? (
          <ul id={listId} role="listbox" className="mail-recipients__list" aria-label={label}>
            {matches.map((person, index) => (
              <li
                key={person.email}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === highlight}
                className="mail-recipients__option"
                data-active={index === highlight ? "true" : "false"}
                onMouseDown={(event) => {
                  event.preventDefault();
                  add(person);
                  inputRef.current?.focus();
                }}
              >
                <span className="mail-recipients__name">{addressLabel(person)}</span>
                {person.name ? (
                  <span className="mail-recipients__email">{person.email}</span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {invalid ? (
        <p className="mail-compose__error" role="alert">
          {invalidMessage}
        </p>
      ) : null}
    </div>
  );
}
