import { useEffect, useId, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { Input } from "@/ui/input";
import { TextareaAutosize } from "@/ui/textarea-autosize";
import {
  defEntries,
  defNameProblem,
  freeDefName,
  parseScalar,
  textToDef,
  type DefEntry,
} from "@/sheets-core/src/model/defs-text";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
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
  onChangeBook: (defs: Record<string, unknown>) => void;
  onChangeSheet: (sheetId: string, defs: Record<string, unknown>) => void;
  labels?: SheetsLabels;
};

/**
 * Definitions (YCSV defs) as a page in the main area, laid out like Settings and Admin:
 * a page title, then the spreadsheet's values (and a sheet's own, only when a file has them). Names and values
 * autosave on Enter or blur.
 */
export function SheetsNamedValuesPage({
  bookDefs,
  sheets,
  onChangeBook,
  onChangeSheet,
  labels = sheetsLabels,
}: SheetsNamedValuesPageProps) {
  const allRefs = sheets.flatMap((sheet) => sheet.columnRefs);
  return (
    <div className="sheets-named-values">
      <WorkspacePageHeader title={labels.constantsTitle} description={labels.constantsIntro} />
      <BookDefinitions
        defs={bookDefs}
        columnRefs={allRefs}
        onChange={onChangeBook}
        labels={labels}
      />
      {/*
        Sheet-level defs (YCSV §3.4) are not made here: one name means one thing in the
        whole spreadsheet. A file that has them shows them, with a way to move them up.
      */}
      {sheets
        .filter((sheet) => Object.keys(sheet.defs).length > 0)
        .map((sheet) => (
          <NamedValuesSection
            key={sheet.id}
            title={labels.constantsSheet(sheet.name)}
            description={labels.constantsSheetDescription}
            defs={sheet.defs}
            columnRefs={sheet.columnRefs}
            onChange={(defs) => onChangeSheet(sheet.id, defs)}
            action={
              <Button
                variant="ghost"
                size="sm"
                label={labels.moveToSpreadsheet}
                onClick={() => {
                  // Names the spreadsheet already has stay on the sheet (no silent overwrite).
                  const taken = new Set(Object.keys(bookDefs).map((name) => name.toLowerCase()));
                  const moved: Record<string, unknown> = {};
                  const kept: Record<string, unknown> = {};
                  for (const [name, value] of Object.entries(sheet.defs))
                    (taken.has(name.toLowerCase()) ? kept : moved)[name] = value;
                  onChangeBook({ ...bookDefs, ...moved });
                  onChangeSheet(sheet.id, kept);
                }}
              />
            }
            labels={labels}
          />
        ))}
    </div>
  );
}

/** Lists are YAML sequences or `key: label` mappings (spec §3.4); the rest are values. */
const isList = (value: unknown) => typeof value === "object" && value !== null;

/**
 * The spreadsheet's definitions: single values in one section, lists in another, each
 * list a subsection of its own. Values and lists share one namespace (a formula sees both).
 */
function BookDefinitions({
  defs,
  columnRefs,
  onChange,
  labels,
}: {
  defs: Record<string, unknown>;
  columnRefs: readonly string[];
  onChange: (defs: Record<string, unknown>) => void;
  labels: SheetsLabels;
}) {
  const values = defEntries(defs).filter((entry) => entry.kind === "scalar");
  const lists = Object.entries(defs).filter(([, value]) => isList(value));
  const allNames = Object.keys(defs);
  const write = (nextValues: DefEntry[], nextLists: [string, unknown][]) => {
    const out: Record<string, unknown> = {};
    for (const entry of nextValues) out[entry.name] = textToDef(entry.kind, entry.text);
    for (const [name, value] of nextLists) out[name] = value;
    onChange(out);
  };
  const shadowed = (name: string) =>
    columnRefs.some((ref) => ref.toLowerCase() === name.toLowerCase());

  return (
    <>
      <WorkspacePageSection
        className="sheets-named-values__section"
        title={labels.valuesSection}
        action={
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden />}
            label={labels.addValue}
            onClick={() =>
              write(
                [...values, { name: freeDefName("value", allNames), kind: "scalar", text: "" }],
                lists,
              )
            }
          />
        }
      >
        <p className="sheets-constants__hint">{labels.valuesDescription}</p>
        {values.length === 0 ? (
          <p className="sheets-constants__hint">{labels.valuesEmpty}</p>
        ) : (
          <ul className="sheets-constants__list">
            {values.map((entry, index) => (
              <ConstantRow
                key={`${index}:${entry.name}`}
                entry={entry}
                otherNames={allNames.filter((name) => name !== entry.name)}
                shadowed={shadowed(entry.name)}
                onCommit={(next) =>
                  write(
                    values.map((e, i) => (i === index ? next : e)),
                    lists,
                  )
                }
                onRemove={() =>
                  write(
                    values.filter((_, i) => i !== index),
                    lists,
                  )
                }
                labels={labels}
              />
            ))}
          </ul>
        )}
      </WorkspacePageSection>
      <WorkspacePageSection
        className="sheets-named-values__section"
        title={labels.listsSection}
        action={
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden />}
            label={labels.addList}
            onClick={() => write(values, [...lists, [freeDefName("list", allNames), [""]]])}
          />
        }
      >
        <p className="sheets-constants__hint">{labels.listsDescription}</p>
        {lists.length === 0 ? (
          <p className="sheets-constants__hint">{labels.listsEmpty}</p>
        ) : (
          lists.map(([name, value], index) => (
            <ListBlock
              key={`${index}:${name}`}
              name={name}
              value={value}
              otherNames={allNames.filter((other) => other !== name)}
              shadowed={shadowed(name)}
              onChange={(nextName, nextValue) =>
                write(
                  values,
                  lists.map((entry, i) => (i === index ? [nextName, nextValue] : entry)),
                )
              }
              onRemove={() =>
                write(
                  values,
                  lists.filter((_, i) => i !== index),
                )
              }
              labels={labels}
            />
          ))
        )}
      </WorkspacePageSection>
    </>
  );
}

/** A text field that saves on Enter or blur, and Escape puts back what was saved. */
function CommitInput({
  value,
  onCommit,
  label,
  placeholder,
  invalid,
  className,
  describedBy,
}: {
  value: string;
  onCommit: (value: string) => void;
  label: string;
  placeholder?: string;
  invalid?: boolean;
  className?: string;
  describedBy?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <Input
      aria-label={label}
      className={className}
      value={text}
      spellCheck={false}
      placeholder={placeholder}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && text !== value) onCommit(text);
        if (event.key === "Escape") setText(value);
      }}
    />
  );
}

/**
 * One list as a subsection: its name, then one row per item. A `key: label` list (a
 * dropdown source, `=categorieën.zuivel`) shows key and label; a plain list one value.
 */
function ListBlock({
  name,
  value,
  otherNames,
  shadowed,
  onChange,
  onRemove,
  labels,
}: {
  name: string;
  value: unknown;
  otherNames: readonly string[];
  shadowed: boolean;
  onChange: (name: string, value: unknown) => void;
  onRemove: () => void;
  labels: SheetsLabels;
}) {
  const hintId = useId();
  const [draftName, setDraftName] = useState(name);
  useEffect(() => setDraftName(name), [name]);
  const problem = defNameProblem(draftName, otherNames);
  const keyed = !Array.isArray(value);
  const items: [string, unknown][] = keyed
    ? Object.entries(value as Record<string, unknown>)
    : (value as unknown[]).map((item, i) => [String(i), item]);
  const text = (item: unknown) => (item === null || item === undefined ? "" : String(item));
  const writeItems = (next: [string, unknown][]) =>
    onChange(name, keyed ? Object.fromEntries(next) : next.map(([, item]) => item));
  const hint =
    problem === "empty"
      ? labels.constantNameEmpty
      : problem === "invalid"
        ? labels.constantNameInvalid
        : problem === "taken"
          ? labels.constantNameTaken
          : shadowed
            ? labels.constantShadowed
            : null;

  return (
    <section className="sheets-named-values__list" aria-label={name}>
      <div className="sheets-named-values__list-head">
        <Input
          aria-label={labels.listName}
          className="sheets-named-values__list-name"
          value={draftName}
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => setDraftName(event.target.value)}
          onBlur={() => !problem && draftName.trim() !== name && onChange(draftName.trim(), value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !problem && draftName.trim() !== name)
              onChange(draftName.trim(), value);
            if (event.key === "Escape") setDraftName(name);
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          severity="danger"
          className="sheets-danger-text"
          label={labels.removeList}
          aria-label={labels.removeListNamed(name)}
          onClick={onRemove}
        />
      </div>
      {hint ? (
        <p
          id={hintId}
          className={
            problem ? "sheets-constants__hint sheets-field-error" : "sheets-constants__hint"
          }
        >
          {hint}
        </p>
      ) : null}
      <ul className="sheets-constants__list">
        {items.map(([key, item], index) => (
          <li
            key={keyed ? `k:${key}` : `i:${index}`}
            className={keyed ? "sheets-named-values__item is-keyed" : "sheets-named-values__item"}
          >
            {keyed ? (
              <CommitInput
                label={labels.itemKey(name)}
                value={key}
                className="sheets-constants__name"
                onCommit={(nextKey) => {
                  const trimmed = nextKey.trim();
                  if (!trimmed || items.some(([k], i) => i !== index && k === trimmed)) return;
                  writeItems(items.map((entry, i) => (i === index ? [trimmed, entry[1]] : entry)));
                }}
              />
            ) : null}
            <CommitInput
              label={keyed ? labels.itemLabel(key) : labels.itemValue(name, index + 1)}
              value={text(item)}
              placeholder={labels.constantValuePlaceholder}
              onCommit={(nextText) =>
                writeItems(
                  items.map((entry, i) =>
                    i === index ? [entry[0], parseScalar(nextText)] : entry,
                  ),
                )
              }
            />
            <IconButton
              variant="ghost"
              size="sm"
              label={labels.removeItem}
              icon={<X aria-hidden />}
              onClick={() => writeItems(items.filter((_, i) => i !== index))}
            />
          </li>
        ))}
      </ul>
      <Button
        variant="ghost"
        size="sm"
        className="sheets-named-values__add-item"
        icon={<Plus aria-hidden />}
        label={labels.addItem}
        onClick={() => {
          if (!keyed) return writeItems([...items, [String(items.length), ""]]);
          let n = items.length + 1;
          while (items.some(([k]) => k === `item${n}`)) n += 1;
          writeItems([...items, [`item${n}`, ""]]);
        }}
      />
    </section>
  );
}

function NamedValuesSection({
  title,
  description,
  defs,
  columnRefs,
  onChange,
  action,
  labels,
}: {
  title: string;
  description?: string;
  /** End of the section title; the add button when left out. */
  action?: ReactNode;
  defs: Record<string, unknown>;
  columnRefs: readonly string[];
  onChange: (defs: Record<string, unknown>) => void;
  labels: SheetsLabels;
}) {
  const entries = defEntries(defs);
  const names = entries.map((entry) => entry.name);
  const write = (next: DefEntry[]) => {
    const out: Record<string, unknown> = {};
    for (const entry of next) out[entry.name] = textToDef(entry.kind, entry.text);
    onChange(out);
  };
  return (
    <WorkspacePageSection
      className="sheets-named-values__section"
      title={title}
      action={
        action ?? (
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden />}
            label={labels.addConstant}
            onClick={() =>
              write([...entries, { name: freeDefName("value", names), kind: "scalar", text: "" }])
            }
          />
        )
      }
    >
      {description ? <p className="sheets-constants__hint">{description}</p> : null}
      {entries.length === 0 ? (
        <p className="sheets-constants__hint">{labels.constantsEmpty}</p>
      ) : (
        <ul className="sheets-constants__list">
          {entries.map((entry, index) => (
            <ConstantRow
              key={`${index}:${entry.name}`}
              entry={entry}
              otherNames={names.filter((_, i) => i !== index)}
              shadowed={columnRefs.some((ref) => ref.toLowerCase() === entry.name.toLowerCase())}
              onCommit={(next) => write(entries.map((e, i) => (i === index ? next : e)))}
              onRemove={() => write(entries.filter((_, i) => i !== index))}
              labels={labels}
            />
          ))}
        </ul>
      )}
    </WorkspacePageSection>
  );
}

function ConstantRow({
  entry,
  otherNames,
  shadowed,
  onCommit,
  onRemove,
  labels,
}: {
  entry: DefEntry;
  otherNames: readonly string[];
  shadowed: boolean;
  onCommit: (entry: DefEntry) => void;
  onRemove: () => void;
  labels: SheetsLabels;
}) {
  const nameId = useId();
  const valueId = useId();
  const hintId = useId();
  const [name, setName] = useState(entry.name);
  const [text, setText] = useState(entry.text);
  useEffect(() => setName(entry.name), [entry.name]);
  useEffect(() => setText(entry.text), [entry.text]);

  const problem = defNameProblem(name, otherNames);
  const commit = () => {
    if (problem) return;
    const nextName = name.trim();
    if (nextName !== entry.name || text !== entry.text)
      onCommit({ ...entry, name: nextName, text });
  };
  const hint =
    problem === "empty"
      ? labels.constantNameEmpty
      : problem === "invalid"
        ? labels.constantNameInvalid
        : problem === "taken"
          ? labels.constantNameTaken
          : shadowed
            ? labels.constantShadowed
            : entry.kind === "mapping"
              ? labels.constantMappingHint
              : entry.kind === "list"
                ? labels.constantListHint
                : null;
  const keys = {
    onBlur: commit,
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key === "Enter" && !(event.currentTarget instanceof HTMLTextAreaElement)) commit();
      if (event.key === "Escape") {
        setName(entry.name);
        setText(entry.text);
      }
    },
  };

  return (
    <li className="sheets-constants__row">
      <div className="sheets-constants__fields">
        <label className="sr-only" htmlFor={nameId}>
          {labels.constantName}
        </label>
        <Input
          id={nameId}
          className="sheets-constants__name"
          value={name}
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => setName(event.target.value)}
          {...keys}
        />
        <label className="sr-only" htmlFor={valueId}>
          {labels.constantValue(entry.name)}
        </label>
        {entry.kind === "scalar" ? (
          <Input
            id={valueId}
            className="sheets-constants__value"
            value={text}
            spellCheck={false}
            placeholder={labels.constantValuePlaceholder}
            onChange={(event) => setText(event.target.value)}
            {...keys}
          />
        ) : (
          <TextareaAutosize
            id={valueId}
            // The input look (same fill and radius as the one-line fields), grown to its lines.
            className="input sheets-constants__value sheets-constants__value--lines"
            value={text}
            spellCheck={false}
            minRows={2}
            maxRows={8}
            onChange={(event) => setText(event.target.value)}
            {...keys}
          />
        )}
        <IconButton
          variant="ghost"
          size="sm"
          label={labels.removeConstant(entry.name)}
          icon={<X aria-hidden />}
          onClick={onRemove}
        />
      </div>
      {hint ? (
        <p
          id={hintId}
          className={
            problem ? "sheets-constants__hint sheets-field-error" : "sheets-constants__hint"
          }
        >
          {hint}
        </p>
      ) : null}
    </li>
  );
}
