import { useEffect, useId, useState, type ReactNode } from "react";
import { FileSpreadsheet, Plus, Sheet, X } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { Input } from "@/ui/input";
import { TextareaAutosize } from "@/ui/textarea-autosize";
import {
  defEntries,
  defNameProblem,
  freeDefName,
  textToDef,
  type DefEntry,
} from "@/sheets-core/src/model/defs-text";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SettingsSectionRow } from "./sheets-settings-fields";

export type SheetsConstantsProps = {
  /** Spreadsheet-wide defs (frontmatter `defs`). */
  bookDefs: Record<string, unknown>;
  /** The active sheet's own defs (they win over the spreadsheet's). */
  sheetDefs: Record<string, unknown>;
  sheetName: string;
  /** Column refs of the active sheet: a def with the same name is shadowed (spec §3.4). */
  columnRefs: readonly string[];
  onChangeBook: (defs: Record<string, unknown>) => void;
  onChangeSheet: (defs: Record<string, unknown>) => void;
  labels?: SheetsLabels;
};

/**
 * Constants (YCSV defs) in the right-hand panel: the spreadsheet's, then the active
 * sheet's own. Names and values autosave on Enter or blur, like the column settings.
 */
export function SheetsConstants({
  bookDefs,
  sheetDefs,
  sheetName,
  columnRefs,
  onChangeBook,
  onChangeSheet,
  labels = sheetsLabels,
}: SheetsConstantsProps) {
  return (
    <div className="sheets-constants">
      <p className="sheets-constants__intro">{labels.constantsIntro}</p>
      <ConstantsSection
        title={labels.constantsSpreadsheet}
        icon={<FileSpreadsheet className="size-4" aria-hidden />}
        defs={bookDefs}
        columnRefs={columnRefs}
        onChange={onChangeBook}
        labels={labels}
      />
      <ConstantsSection
        title={labels.constantsSheet(sheetName)}
        description={labels.constantsSheetDescription}
        icon={<Sheet className="size-4" aria-hidden />}
        defs={sheetDefs}
        columnRefs={columnRefs}
        onChange={onChangeSheet}
        labels={labels}
      />
    </div>
  );
}

function ConstantsSection({
  title,
  description,
  icon,
  defs,
  columnRefs,
  onChange,
  labels,
}: {
  title: string;
  description?: string;
  icon: ReactNode;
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
    <section className="sheets-constants__section" aria-label={title}>
      <SettingsSectionRow label={title} icon={icon} />
      {description ? <p className="sheets-constants__hint">{description}</p> : null}
      {entries.length === 0 ? <p className="sheets-constants__hint">{labels.constantsEmpty}</p> : null}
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
      <Button
        variant="ghost"
        size="sm"
        className="sheets-constants__add"
        icon={<Plus aria-hidden />}
        label={labels.addConstant}
        onClick={() =>
          write([...entries, { name: freeDefName("constant", names), kind: "scalar", text: "" }])
        }
      />
    </section>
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
            className="sheets-constants__value sheets-constants__value--lines"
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
          className={problem ? "sheets-constants__hint sheets-field-error" : "sheets-constants__hint"}
        >
          {hint}
        </p>
      ) : null}
    </li>
  );
}
