import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { CornerDownLeft, MoreHorizontal, Plus } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { cn } from "@/lib/utils";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { Input } from "@/ui/input";
import { defNameProblem, freeDefName, parseScalar } from "@/sheets-core/src/model/defs-text";
import { slugSheetRef } from "@/sheets-core/src/model/sheet-ref";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { Tag } from "@/tag/src/tag";
import { WorkspacePageHeader, WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import "./sheets-named-values.css";

export type SheetsNamedValuesScope = {
  id: string;
  name: string;
  defs: Record<string, unknown>;
  /** Column refs of this sheet: a def with the same name is shadowed there (spec §3.4). */
  columnRefs: readonly string[];
};

export type SheetsNamedValuesPageProps = {
  /** Spreadsheet-wide defs (frontmatter `defs`). */
  bookDefs: Record<string, unknown>;
  /** Every sheet with a `defs` key from the file (unknown since defs are file-wide). */
  sheets: readonly SheetsNamedValuesScope[];
  /** Cells using each def, lower-case keys (`model/def-usage.ts`). Left out: no counts. */
  usage?: ReadonlyMap<string, number>;
  onChangeBook: (defs: Record<string, unknown>) => void;
  onChangeSheet: (sheetId: string, defs: Record<string, unknown>) => void;
  labels?: SheetsLabels;
};

type Defs = Record<string, unknown>;
type Shared = {
  usage: ReadonlyMap<string, number> | undefined;
  columnRefs: readonly string[];
  labels: SheetsLabels;
};

/** Lists are YAML sequences or `key: label` mappings (spec §3.4); the rest are values. */
const isList = (value: unknown) => typeof value === "object" && value !== null;
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));

/** Rebuild defs with one entry changed (renamed, replaced or, with `undefined`, removed). */
function withEntry(defs: Defs, name: string, nextName: string, value: unknown): Defs {
  const out: Defs = {};
  for (const [key, current] of Object.entries(defs)) {
    if (key !== name) out[key] = current;
    else if (value !== undefined) out[nextName] = value;
  }
  return out;
}

/**
 * Definitions (YCSV defs) as a page in the main area: a Values section, then a Lists
 * section with one group per list (name, how a formula names it, how many) over rows that
 * edit in place. A last row adds an item; usage counts say what a change would touch.
 */
export function SheetsNamedValuesPage({
  bookDefs,
  sheets,
  usage,
  onChangeBook,
  onChangeSheet,
  labels = sheetsLabels,
}: SheetsNamedValuesPageProps) {
  const allRefs = sheets.flatMap((sheet) => sheet.columnRefs);
  const sheetScopes = sheets.filter((sheet) => Object.keys(sheet.defs).length > 0);
  const newList = () => {
    onChangeBook({ ...bookDefs, [freeDefName("list", Object.keys(bookDefs))]: {} });
  };

  return (
    <div className="sheets-named-values">
      <WorkspacePageHeader title={labels.constantsTitle} description={labels.constantsIntro} />
      <DefinitionGroups
        defs={bookDefs}
        onChange={onChangeBook}
        onNewList={newList}
        shared={{ usage, columnRefs: allRefs, labels }}
      />
      {/*
        Sheet-level defs (YCSV §3.4) are not made here: one name means one thing in the
        whole spreadsheet. A file that has them shows them, with a way to move them up.
      */}
      {sheetScopes.map((sheet) => (
        <section key={sheet.id} className="sheets-defs__scope" aria-label={sheet.name}>
          <header className="sheets-defs__scope-head">
            <h2 className="sheets-defs__scope-title">{labels.constantsSheet(sheet.name)}</h2>
            <p className="sheets-defs__muted">{labels.constantsSheetDescription}</p>
            <Button
              variant="ghost"
              size="sm"
              label={labels.moveToSpreadsheet}
              onClick={() => {
                // Names the spreadsheet already has stay on the sheet (no silent overwrite).
                const taken = new Set(Object.keys(bookDefs).map((name) => name.toLowerCase()));
                const moved: Defs = {};
                const kept: Defs = {};
                for (const [name, value] of Object.entries(sheet.defs))
                  (taken.has(name.toLowerCase()) ? kept : moved)[name] = value;
                onChangeBook({ ...bookDefs, ...moved });
                onChangeSheet(sheet.id, kept);
              }}
            />
          </header>
          <DefinitionGroups
            defs={sheet.defs}
            onChange={(defs) => onChangeSheet(sheet.id, defs)}
            // Sheet defs are file-only: no counts (a sheet's names shadow the book's).
            shared={{ usage: undefined, columnRefs: sheet.columnRefs, labels }}
          />
        </section>
      ))}
    </div>
  );
}

/** Values first, then each list. Values and lists share one namespace (a formula sees both). */
function DefinitionGroups({
  defs,
  onChange,
  onNewList,
  shared,
}: {
  defs: Defs;
  onChange: (defs: Defs) => void;
  /** Spreadsheet scope only: sheet defs from a file are moved up, not added to. */
  onNewList?: () => void;
  shared: Shared;
}) {
  const { labels } = shared;
  const newValueRef = useRef<HTMLInputElement>(null);
  const names = Object.keys(defs);
  const values = Object.entries(defs).filter(([, value]) => !isList(value));
  const lists = Object.entries(defs).filter(([, value]) => isList(value));

  return (
    <>
      <WorkspacePageSection
        className="sheets-defs__section"
        title={labels.valuesSection}
        action={
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden />}
            label={labels.addValue}
            onClick={() => newValueRef.current?.focus()}
          />
        }
      >
        <ValuesGroup
          newRef={newValueRef}
          values={values}
          names={names}
          onChange={(name, nextName, value) => onChange(withEntry(defs, name, nextName, value))}
          onAdd={(name, value) => onChange({ ...defs, [name]: value })}
          shared={shared}
        />
      </WorkspacePageSection>
      <WorkspacePageSection
        className="sheets-defs__section"
        title={labels.listsSection}
        action={
          onNewList ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<Plus aria-hidden />}
              label={labels.newList}
              onClick={onNewList}
            />
          ) : null
        }
      >
        {lists.length === 0 ? <p className="sheets-defs__muted">{labels.listsEmpty}</p> : null}
        {lists.map(([name, value]) => (
          <ListGroup
            key={name}
            name={name}
            value={value}
            otherNames={names.filter((other) => other !== name)}
            onChange={(nextName, nextValue) => onChange(withEntry(defs, name, nextName, nextValue))}
            shared={shared}
          />
        ))}
      </WorkspacePageSection>
    </>
  );
}

/** A list's items as [key, label] pairs; a plain list's key is its position. */
function listItems(value: unknown): [string, unknown][] {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value as Defs);
}

function nameHint(
  problem: ReturnType<typeof defNameProblem>,
  shadowed: boolean,
  labels: SheetsLabels,
): string | null {
  if (problem === "empty") return labels.constantNameEmpty;
  if (problem === "invalid") return labels.constantNameInvalid;
  if (problem === "taken") return labels.constantNameTaken;
  return shadowed ? labels.constantShadowed : null;
}

/** Group header: name, the formula form, a count, the add button and (lists) a menu. */
function GroupHead({
  title,
  hint,
  count,
  addLabel,
  onAdd,
  menu,
  error,
}: {
  title: ReactNode;
  hint: string;
  count: string;
  addLabel: string;
  onAdd: () => void;
  menu?: ReactNode;
  error?: { id: string; text: string | null; problem: boolean };
}) {
  return (
    <>
      <header className="sheets-defs__head">
        {title}
        <code className="sheets-defs__hint">{hint}</code>
        <span className="sheets-defs__count">{count}</span>
        <span className="sheets-defs__head-end">
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden />}
            label={addLabel}
            onClick={onAdd}
          />
          {menu}
        </span>
      </header>
      {error?.text ? (
        <p
          id={error.id}
          className={cn("sheets-defs__muted", error.problem && "sheets-field-error")}
        >
          {error.text}
        </p>
      ) : null}
    </>
  );
}

function RowMenu({ label, items }: { label: string; items: DropdownMenuEntry[] }) {
  return (
    <DropdownMenu
      align="end"
      items={items}
      trigger={
        <IconButton
          className="sheets-defs__menu"
          variant="ghost"
          size="xs"
          label={label}
          icon={<MoreHorizontal className="size-3.5" aria-hidden />}
        />
      }
    />
  );
}

function Usage({ shared, keyName }: { shared: Shared; keyName: string }) {
  if (!shared.usage) return <span className="sheets-defs__usage" />;
  const n = shared.usage.get(keyName.toLowerCase()) ?? 0;
  // In use: the warning wash (deleting or renaming it breaks those cells); unused: neutral.
  return (
    <span className="sheets-defs__usage">
      <Tag label={shared.labels.cellsUsing(n)} tone={n > 0 ? "warning" : undefined} />
    </span>
  );
}

/** A ghost field that saves on Enter or blur; Escape puts back what was saved. */
function InlineInput({
  value,
  onCommit,
  label,
  placeholder,
  code,
  invalid,
  describedBy,
  inputRef,
  onDraft,
}: {
  value: string;
  onCommit: (value: string) => void;
  label: string;
  placeholder?: string;
  code?: boolean;
  invalid?: boolean;
  describedBy?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Every keystroke (to check a name while it is typed). */
  onDraft?: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const set = (next: string) => {
    setDraft(next);
    onDraft?.(next);
  };
  return (
    <Input
      ref={inputRef}
      variant="ghost"
      size="sm"
      aria-label={label}
      className={cn("sheets-defs__field", code && "is-code")}
      value={draft}
      spellCheck={false}
      placeholder={placeholder}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      onChange={(event) => set(event.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && draft !== value) onCommit(draft);
        if (event.key === "Escape") set(value);
      }}
    />
  );
}

/**
 * The always-there last row: type a label (and a key, or let it be made from the label)
 * and press Enter. Focus stays, so a list is typed in one go.
 */
function NewRow({
  primaryLabel,
  primaryPlaceholder,
  codeLabel,
  codePlaceholder,
  keyed,
  inputRef,
  onAdd,
}: {
  primaryLabel: string;
  primaryPlaceholder: string;
  codeLabel?: string;
  /** The code field's placeholder for what is typed so far (the key it would get). */
  codePlaceholder?: (primary: string) => string;
  keyed: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Returns false when the row cannot be added yet (it stays as typed). */
  onAdd: (primary: string, code: string) => boolean;
}) {
  const [primary, setPrimary] = useState("");
  const [code, setCode] = useState("");
  const add = () => {
    if (!primary.trim() && !code.trim()) return;
    if (!onAdd(primary, code)) return;
    setPrimary("");
    setCode("");
    inputRef.current?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") add();
    if (event.key === "Escape") {
      setPrimary("");
      setCode("");
    }
  };
  return (
    <li className="sheets-defs__row is-new">
      <Input
        ref={inputRef}
        variant="ghost"
        size="sm"
        aria-label={primaryLabel}
        className="sheets-defs__field"
        value={primary}
        spellCheck={false}
        placeholder={primaryPlaceholder}
        onChange={(event) => setPrimary(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {keyed && codeLabel ? (
        <Input
          variant="ghost"
          size="sm"
          aria-label={codeLabel}
          className="sheets-defs__field is-code"
          value={code}
          spellCheck={false}
          placeholder={codePlaceholder?.(primary)}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={onKeyDown}
        />
      ) : (
        <span />
      )}
      <span className="sheets-defs__usage" />
      <CornerDownLeft className="sheets-defs__enter" aria-hidden />
    </li>
  );
}

function ValuesGroup({
  newRef,
  values,
  names,
  onChange,
  onAdd,
  shared,
}: {
  newRef: RefObject<HTMLInputElement | null>;
  values: [string, unknown][];
  names: readonly string[];
  onChange: (name: string, nextName: string, value: unknown) => void;
  onAdd: (name: string, value: unknown) => void;
  shared: Shared;
}) {
  const { labels } = shared;
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="sheets-defs__group">
      <ul className="sheets-defs__rows">
        {values.map(([name, value]) => (
          <ValueRow
            key={name}
            name={name}
            value={value}
            otherNames={names.filter((other) => other !== name)}
            onChange={(nextName, nextValue) => onChange(name, nextName, nextValue)}
            shared={shared}
          />
        ))}
        <NewRow
          keyed
          inputRef={newRef}
          primaryLabel={labels.constantName}
          primaryPlaceholder={labels.newValue}
          codeLabel={labels.constantValue(labels.newValue)}
          codePlaceholder={() => labels.constantValuePlaceholder}
          onAdd={(name, value) => {
            const why = defNameProblem(name, names);
            setProblem(why ? nameHint(why, false, labels) : null);
            if (why) return false;
            onAdd(name.trim(), parseScalar(value));
            return true;
          }}
        />
      </ul>
      {problem ? <p className="sheets-defs__muted sheets-field-error">{problem}</p> : null}
    </div>
  );
}

/** One value: its name (what formulas type) and the value, in mono. */
function ValueRow({
  name,
  value,
  otherNames,
  onChange,
  shared,
}: {
  name: string;
  value: unknown;
  otherNames: readonly string[];
  onChange: (name: string, value: unknown) => void;
  shared: Shared;
}) {
  const { labels } = shared;
  const hintId = useId();
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const problem = defNameProblem(draft, otherNames);
  const shadowed = shared.columnRefs.some((ref) => ref.toLowerCase() === name.toLowerCase());
  const hint = nameHint(problem, shadowed, labels);
  return (
    <li className="sheets-defs__item">
      <div className="sheets-defs__row">
        <InlineInput
          label={labels.constantName}
          value={name}
          invalid={Boolean(problem)}
          describedBy={hint ? hintId : undefined}
          onDraft={setDraft}
          onCommit={(next) => (problem ? setDraft(name) : onChange(next.trim(), value))}
        />
        <InlineInput
          code
          label={labels.constantValue(name)}
          value={text(value)}
          placeholder={labels.constantValuePlaceholder}
          onCommit={(next) => onChange(name, parseScalar(next))}
        />
        <Usage shared={shared} keyName={name} />
        <RowMenu
          label={labels.optionActions(name)}
          items={[
            {
              id: "delete",
              label: labels.deleteValue,
              severity: "danger",
              onClick: () => onChange(name, undefined),
            },
          ]}
        />
      </div>
      {hint ? (
        <p id={hintId} className={cn("sheets-defs__muted", problem && "sheets-field-error")}>
          {hint}
        </p>
      ) : null}
    </li>
  );
}

/**
 * One list: the name (editable in place) over its items. A `key: label` list (a dropdown
 * source, `=categorieën.zuivel`) shows label and key; a plain list only the value.
 */
function ListGroup({
  name,
  value,
  otherNames,
  onChange,
  shared,
}: {
  name: string;
  value: unknown;
  otherNames: readonly string[];
  onChange: (name: string, value: unknown) => void;
  shared: Shared;
}) {
  const { labels } = shared;
  const hintId = useId();
  const newRef = useRef<HTMLInputElement>(null);
  const [draftName, setDraftName] = useState(name);
  useEffect(() => setDraftName(name), [name]);
  const problem = defNameProblem(draftName, otherNames);
  const shadowed = shared.columnRefs.some((ref) => ref.toLowerCase() === name.toLowerCase());
  const hint = nameHint(problem, shadowed, labels);
  const keyed = !Array.isArray(value);
  const items = listItems(value);
  const keys = items.map(([key]) => key);
  const writeItems = (next: [string, unknown][]) =>
    onChange(name, keyed ? Object.fromEntries(next) : next.map(([, item]) => item));
  /** A key made from the label, free in this list (`Nieuwe optie` → nieuwe_optie). */
  const keyFor = (label: string) => {
    const base = slugSheetRef(label) || "item";
    return freeDefName(base, keys);
  };

  return (
    <section className="sheets-defs__group sheets-defs__list" aria-label={name}>
      <GroupHead
        title={
          <InlineInput
            label={labels.listName}
            value={name}
            invalid={Boolean(problem)}
            describedBy={hint ? hintId : undefined}
            onDraft={setDraftName}
            onCommit={(next) => (problem ? setDraftName(name) : onChange(next.trim(), value))}
          />
        }
        hint={keyed ? `=${name}.[key]` : `=${name}`}
        count={labels.optionsCount(items.length)}
        addLabel={labels.addOption}
        onAdd={() => newRef.current?.focus()}
        error={{ id: hintId, text: hint, problem: Boolean(problem) }}
        menu={
          <RowMenu
            label={labels.listActions(name)}
            items={[
              {
                id: "delete",
                label: labels.removeList,
                severity: "danger",
                onClick: () => onChange(name, undefined),
              },
            ]}
          />
        }
      />
      <ul className="sheets-defs__rows">
        {items.map(([key, label], index) => {
          return (
            <li key={keyed ? `k:${key}` : `i:${index}`} className="sheets-defs__row">
              <InlineInput
                label={keyed ? labels.itemLabel(key) : labels.itemValue(name, index + 1)}
                value={text(label)}
                placeholder={keyed ? key : labels.constantValuePlaceholder}
                onCommit={(next) =>
                  writeItems(items.map((e, i) => (i === index ? [e[0], parseScalar(next)] : e)))
                }
              />
              {keyed ? (
                <InlineInput
                  code
                  label={labels.itemKey(name)}
                  value={key}
                  onCommit={(next) => {
                    const trimmed = next.trim();
                    if (!trimmed || keys.some((k, i) => i !== index && k === trimmed)) return;
                    writeItems(items.map((e, i) => (i === index ? [trimmed, e[1]] : e)));
                  }}
                />
              ) : (
                <span />
              )}
              <Usage shared={shared} keyName={`${name}.${keyed ? key : text(label)}`} />
              <RowMenu
                label={labels.optionActions(keyed ? key : text(label))}
                items={[
                  {
                    id: "delete",
                    label: labels.deleteOption,
                    severity: "danger",
                    onClick: () => writeItems(items.filter((_, i) => i !== index)),
                  },
                ]}
              />
            </li>
          );
        })}
        <NewRow
          keyed={keyed}
          inputRef={newRef}
          primaryLabel={labels.newOptionIn(name)}
          primaryPlaceholder={labels.newOption}
          codeLabel={labels.itemKey(name)}
          codePlaceholder={(label) => keyFor(label || labels.newOption)}
          onAdd={(label, code) => {
            if (!keyed) {
              writeItems([...items, [String(items.length), parseScalar(label)]]);
              return true;
            }
            const key = code.trim() || keyFor(label);
            if (keys.includes(key)) return false;
            writeItems([...items, [key, label.trim() ? parseScalar(label) : key]]);
            return true;
          }}
        />
      </ul>
    </section>
  );
}
