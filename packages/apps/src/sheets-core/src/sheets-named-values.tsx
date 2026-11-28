import { useEffect, useId, useState } from "react";
import { Plus, X } from "lucide-react";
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
  /** Every sheet with its own defs (they win over the spreadsheet's in that sheet). */
  sheets: readonly SheetsNamedValuesScope[];
  onChangeBook: (defs: Record<string, unknown>) => void;
  onChangeSheet: (sheetId: string, defs: Record<string, unknown>) => void;
  labels?: SheetsLabels;
};

/**
 * Named values (YCSV defs) as a page in the main area, laid out like Settings and Admin:
 * a page title, then the spreadsheet's values and each sheet's own. Names and values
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
      <NamedValuesSection
        title={labels.constantsSpreadsheet}
        defs={bookDefs}
        columnRefs={allRefs}
        onChange={onChangeBook}
        labels={labels}
      />
      {sheets.map((sheet) => (
        <NamedValuesSection
          key={sheet.id}
          title={labels.constantsSheet(sheet.name)}
          description={labels.constantsSheetDescription}
          defs={sheet.defs}
          columnRefs={sheet.columnRefs}
          onChange={(defs) => onChangeSheet(sheet.id, defs)}
          labels={labels}
        />
      ))}
    </div>
  );
}

function NamedValuesSection({
  title,
  description,
  defs,
  columnRefs,
  onChange,
  labels,
}: {
  title: string;
  description?: string;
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
        <Button
          variant="ghost"
          size="sm"
          icon={<Plus aria-hidden />}
          label={labels.addConstant}
          onClick={() =>
            write([...entries, { name: freeDefName("value", names), kind: "scalar", text: "" }])
          }
        />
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
