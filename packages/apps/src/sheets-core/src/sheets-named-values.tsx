import { useRef, useState, type ReactNode, type RefObject } from "react";
import { CornerDownLeft, EllipsisVertical, Plus } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { Input } from "@/ui/input";
import type { DefRename } from "@/sheets-core/src/model/def-rename";
import { defNameProblem, freeDefName, parseScalar } from "@/sheets-core/src/model/defs-text";
import { slugSheetRef } from "@/sheets-core/src/model/sheet-ref";
import {
  SheetsDefDeleteDialog,
  SheetsDefEditDialog,
  SheetsDefUpdateCellsDialog,
  type DefDeleteRequest,
  type DefEditRequest,
  type DefUpdateRequest,
} from "@/sheets-core/src/sheets-def-dialogs";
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
  /** New defs; with `rename`, the cells that use the old name follow (`setBookDefsRenaming`). */
  onChangeBook: (defs: Record<string, unknown>, rename?: DefRename) => void;
  onChangeSheet: (sheetId: string, defs: Record<string, unknown>) => void;
  labels?: SheetsLabels;
};

type Defs = Record<string, unknown>;
type Shared = {
  usage: ReadonlyMap<string, number> | undefined;
  labels: SheetsLabels;
};

/** Lists are YAML sequences or `key: label` mappings (spec §3.4); the rest are values. */
const isList = (value: unknown) => typeof value === "object" && value !== null;
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Rebuild defs with one entry changed (renamed, replaced or, with `undefined`, removed). */
function withEntry(defs: Defs, name: string, nextName: string, value: unknown): Defs {
  const out: Defs = {};
  for (const [key, current] of Object.entries(defs)) {
    if (key !== name) out[key] = current;
    else if (value !== undefined) out[nextName] = value;
  }
  return out;
}

/** A list's items as [key, label] pairs; a plain list's key is its position. */
function listItems(value: unknown): [string, unknown][] {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value as Defs);
}

function nameProblem(value: string, others: readonly string[], labels: SheetsLabels) {
  const problem = defNameProblem(value, others);
  if (problem === "empty") return labels.constantNameEmpty;
  if (problem === "invalid") return labels.constantNameInvalid;
  if (problem === "taken") return labels.constantNameTaken;
  return null;
}

/**
 * Values & Lists (YCSV defs) as a page in the main area: a Values section, then a Lists
 * section with one group per list. Rows read; the ⋮ menu edits (a dialog) and deletes (a
 * confirm). A rename that cells use asks whether those cells follow. The empty last row
 * of a group adds an item.
 */
export function SheetsNamedValuesPage({
  bookDefs,
  sheets,
  usage,
  onChangeBook,
  onChangeSheet,
  labels = sheetsLabels,
}: SheetsNamedValuesPageProps) {
  const sheetScopes = sheets.filter((sheet) => Object.keys(sheet.defs).length > 0);

  return (
    <div className="sheets-named-values">
      <WorkspacePageHeader title={labels.constantsTitle} description={labels.constantsIntro} />
      <DefinitionGroups
        defs={bookDefs}
        onChange={onChangeBook}
        canAddList
        shared={{ usage, labels }}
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
            // Formulas do not use a sheet's own defs: nothing to count or follow.
            onChange={(defs) => onChangeSheet(sheet.id, defs)}
            shared={{ usage: undefined, labels }}
          />
        </section>
      ))}
    </div>
  );
}

/**
 * Values first, then each list, with the dialogs they open. Values and lists share one
 * namespace (a formula sees both).
 */
function DefinitionGroups({
  defs,
  onChange,
  canAddList,
  shared,
}: {
  defs: Defs;
  onChange: (defs: Defs, rename?: DefRename) => void;
  /** Spreadsheet scope only: sheet defs from a file are moved up, not added to. */
  canAddList?: boolean;
  shared: Shared;
}) {
  const { labels, usage } = shared;
  const newValueRef = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<DefEditRequest>();
  const [update, setUpdate] = useState<DefUpdateRequest>();
  const [remove, setRemove] = useState<DefDeleteRequest>();
  const names = Object.keys(defs);
  const values = Object.entries(defs).filter(([, value]) => !isList(value));
  const lists = Object.entries(defs).filter(([, value]) => isList(value));
  const cellsUsing = (key: string) => (usage ? (usage.get(key.toLowerCase()) ?? 0) : undefined);

  /** Write a change; a rename that cells use asks first whether they follow. */
  const commit = (next: Defs, rename?: DefRename) => {
    setEdit(undefined);
    const usedKey = rename?.kind === "key" ? `${rename.list}.${rename.from}` : rename?.from;
    const cells = usedKey ? (cellsUsing(usedKey) ?? 0) : 0;
    if (!rename || cells === 0) return onChange(next, rename);
    const from = rename.kind === "key" ? `${rename.list}.${rename.from}` : rename.from;
    const to = rename.kind === "key" ? `${rename.list}.${rename.to}` : rename.to;
    setUpdate({
      from,
      to,
      cells,
      onDecide: (follow) => {
        setUpdate(undefined);
        onChange(next, follow ? rename : undefined);
      },
    });
  };
  const askDelete = (name: string, usedKey: string, next: Defs) =>
    setRemove({
      name,
      cells: cellsUsing(usedKey),
      onConfirm: () => {
        setRemove(undefined);
        onChange(next);
      },
    });

  const editValue = (name: string, value: unknown) =>
    setEdit({
      title: labels.editValueTitle,
      fields: [
        {
          id: "name",
          label: labels.fieldName,
          value: name,
          description: labels.nameDescription,
          code: true,
          problem: (v) =>
            nameProblem(
              v,
              names.filter((other) => other !== name),
              labels,
            ),
        },
        { id: "value", label: labels.fieldValue, value: text(value) },
      ],
      onSubmit: (v) => {
        const nextName = (v.name ?? name).trim();
        const next = withEntry(defs, name, nextName, parseScalar(v.value ?? ""));
        commit(next, nextName !== name ? { kind: "name", from: name, to: nextName } : undefined);
      },
    });

  const nameList = (name: string | undefined, value: unknown) =>
    setEdit({
      title: name === undefined ? labels.newList : labels.editListTitle,
      submitLabel: name === undefined ? labels.newListCreate : undefined,
      fields: [
        {
          id: "name",
          label: labels.fieldName,
          value: name ?? freeDefName("list", names),
          description: labels.nameDescription,
          code: true,
          problem: (v) =>
            nameProblem(
              v,
              names.filter((other) => other !== name),
              labels,
            ),
        },
      ],
      onSubmit: (v) => {
        const nextName = (v.name ?? "").trim();
        if (name === undefined) return commit({ ...defs, [nextName]: {} });
        commit(
          withEntry(defs, name, nextName, value),
          nextName !== name ? { kind: "name", from: name, to: nextName } : undefined,
        );
      },
    });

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
        <div className="sheets-defs__group">
          <ul className="sheets-defs__rows">
            {values.map(([name, value]) => (
              <DefRow
                key={name}
                primary={name}
                code={text(value)}
                usage={cellsUsing(name)}
                shared={shared}
                menuLabel={labels.optionActions(name)}
                onEdit={() => editValue(name, value)}
                onDelete={() => askDelete(name, name, withEntry(defs, name, name, undefined))}
                deleteLabel={labels.deleteValue}
              />
            ))}
            <NewRow
              keyed
              inputRef={newValueRef}
              primaryLabel={labels.constantName}
              primaryPlaceholder={labels.newValue}
              codeLabel={labels.constantValue(labels.newValue)}
              codePlaceholder={() => labels.constantValuePlaceholder}
              problem={(name) => nameProblem(name, names, labels)}
              onAdd={(name, value) => onChange({ ...defs, [name.trim()]: parseScalar(value) })}
            />
          </ul>
        </div>
      </WorkspacePageSection>
      <WorkspacePageSection
        className="sheets-defs__section"
        title={labels.listsSection}
        action={
          canAddList ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<Plus aria-hidden />}
              label={labels.newList}
              onClick={() => nameList(undefined, {})}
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
            shared={shared}
            cellsUsing={cellsUsing}
            onRename={() => nameList(name, value)}
            onDelete={() => askDelete(name, name, withEntry(defs, name, name, undefined))}
            onItems={(next, rename) => commit(withEntry(defs, name, name, next), rename)}
            onEditRequest={setEdit}
            onDeleteItem={(label, usedKey, next) =>
              askDelete(label, usedKey, withEntry(defs, name, name, next))
            }
          />
        ))}
      </WorkspacePageSection>
      <SheetsDefEditDialog request={edit} onClose={() => setEdit(undefined)} labels={labels} />
      <SheetsDefUpdateCellsDialog
        request={update}
        onClose={() => setUpdate(undefined)}
        labels={labels}
      />
      <SheetsDefDeleteDialog
        request={remove}
        onClose={() => setRemove(undefined)}
        labels={labels}
      />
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
          icon={<EllipsisVertical className="size-3.5" aria-hidden />}
        />
      }
    />
  );
}

/** Edit… and Delete…, the ⋮ menu of every row and list. */
function editDeleteItems(
  labels: SheetsLabels,
  onEdit: () => void,
  onDelete: () => void,
  deleteLabel: string,
): DropdownMenuEntry[] {
  return [
    { id: "edit", label: labels.editMenu, onClick: onEdit },
    { type: "separator", id: "sep" },
    { id: "delete", label: `${deleteLabel}…`, severity: "danger", onClick: onDelete },
  ];
}

function Usage({ cells, shared }: { cells: number | undefined; shared: Shared }) {
  if (cells === undefined) return <span className="sheets-defs__usage" />;
  // In use: the warning wash (deleting or renaming it breaks those cells); unused: neutral.
  return (
    <span className="sheets-defs__usage">
      <Tag label={shared.labels.cellsUsing(cells)} tone={cells > 0 ? "warning" : undefined} />
    </span>
  );
}

/** A row that reads: label (or name), key (or value) in mono, usage, the ⋮ menu. */
function DefRow({
  primary,
  code,
  usage,
  shared,
  menuLabel,
  deleteLabel,
  onEdit,
  onDelete,
}: {
  primary: ReactNode;
  code?: string;
  usage: number | undefined;
  shared: Shared;
  menuLabel: string;
  deleteLabel: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <li className="sheets-defs__row">
      <span className="sheets-defs__text">{primary}</span>
      {code !== undefined ? <code className="sheets-defs__code">{code}</code> : <span />}
      <Usage cells={usage} shared={shared} />
      <RowMenu
        label={menuLabel}
        items={editDeleteItems(shared.labels, onEdit, onDelete, deleteLabel)}
      />
    </li>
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
  problem,
  onAdd,
}: {
  primaryLabel: string;
  primaryPlaceholder: string;
  codeLabel?: string;
  /** The code field's placeholder for what is typed so far (the key it would get). */
  codePlaceholder?: (primary: string) => string;
  keyed: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Why it cannot be added (shown under the row), or null. */
  problem?: (primary: string, code: string) => string | null;
  onAdd: (primary: string, code: string) => void;
}) {
  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  const [primary, setPrimary] = useState("");
  const [code, setCode] = useState("");
  const [why, setWhy] = useState<string | null>(null);
  const add = () => {
    if (!primary.trim() && !code.trim()) return;
    const reason = problem?.(primary, code) ?? null;
    setWhy(reason);
    if (reason) return;
    onAdd(primary, code);
    setPrimary("");
    setCode("");
    ref.current?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") add();
    if (event.key === "Escape") {
      setPrimary("");
      setCode("");
      setWhy(null);
    }
  };
  return (
    <li className="sheets-defs__item">
      <div className="sheets-defs__row is-new">
        <Input
          ref={ref}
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
      </div>
      {why ? <p className="sheets-defs__muted sheets-field-error">{why}</p> : null}
    </li>
  );
}

/**
 * One list: its name over its items. A `key: label` list (a dropdown source,
 * `=categorieën.zuivel`) shows label and key; a plain list only the value.
 */
function ListGroup({
  name,
  value,
  shared,
  cellsUsing,
  onRename,
  onDelete,
  onItems,
  onEditRequest,
  onDeleteItem,
}: {
  name: string;
  value: unknown;
  shared: Shared;
  cellsUsing: (key: string) => number | undefined;
  onRename: () => void;
  onDelete: () => void;
  onItems: (next: unknown, rename?: DefRename) => void;
  onEditRequest: (request: DefEditRequest) => void;
  onDeleteItem: (label: string, usedKey: string, next: unknown) => void;
}) {
  const { labels } = shared;
  const keyed = !Array.isArray(value);
  const items = listItems(value);
  const keys = items.map(([key]) => key);
  const pack = (next: [string, unknown][]) =>
    keyed ? Object.fromEntries(next) : next.map(([, item]) => item);
  /** A key made from the label, free in this list (`Nieuwe optie` → nieuwe_optie). */
  const keyFor = (label: string) => freeDefName(slugSheetRef(label) || "item", keys);
  /** What a dropdown cell holds for an item: its key, or a plain list's value. */
  const stored = ([key, label]: [string, unknown]) => (keyed ? key : text(label));

  const editItem = (index: number) => {
    const [key, label] = items[index] as [string, unknown];
    const otherKeys = keys.filter((_, i) => i !== index);
    const otherValues = items.filter((_, i) => i !== index).map(([, l]) => text(l));
    onEditRequest({
      title: labels.editOptionTitle,
      fields: keyed
        ? [
            { id: "label", label: labels.fieldLabel, value: text(label), placeholder: key },
            {
              id: "key",
              label: labels.fieldKey,
              value: key,
              description: labels.keyDescription,
              code: true,
              problem: (v) => {
                const k = v.trim();
                if (!k) return labels.optionKeyEmpty;
                if (k === key) return null;
                if (otherKeys.some((o) => same(o, k))) return labels.optionKeyTaken;
                return defNameProblem(k, []) === "invalid" ? labels.constantNameInvalid : null;
              },
            },
          ]
        : [
            {
              id: "label",
              label: labels.fieldValue,
              value: text(label),
              description: labels.keyDescription,
              problem: (v) =>
                otherValues.some((o) => same(o, v.trim())) ? labels.optionValueTaken : null,
            },
          ],
      onSubmit: (v) => {
        const nextLabel = v.label ?? text(label);
        const nextKey = keyed ? (v.key ?? key).trim() : key;
        const nextItems = items.map((entry, i) =>
          i === index ? ([nextKey, parseScalar(nextLabel)] as [string, unknown]) : entry,
        );
        const from = stored([key, label]);
        const to = keyed ? nextKey : nextLabel.trim();
        onItems(pack(nextItems), from !== to ? { kind: "key", list: name, from, to } : undefined);
      },
    });
  };

  return (
    <section className="sheets-defs__group sheets-defs__list" aria-label={name}>
      <header className="sheets-defs__head">
        <h3 className="sheets-defs__list-name">{name}</h3>
        <span className="sheets-defs__head-end">
          <RowMenu
            label={labels.listActions(name)}
            items={editDeleteItems(labels, onRename, onDelete, labels.removeList)}
          />
        </span>
      </header>
      <ul className="sheets-defs__rows">
        {items.map((entry, index) => {
          const [key, label] = entry;
          const shown = keyed ? text(label) || key : text(label);
          return (
            <DefRow
              key={keyed ? `k:${key}` : `i:${index}`}
              primary={shown}
              code={keyed ? key : undefined}
              usage={cellsUsing(`${name}.${stored(entry)}`)}
              shared={shared}
              menuLabel={labels.optionActions(keyed ? key : shown)}
              deleteLabel={labels.deleteOption}
              onEdit={() => editItem(index)}
              onDelete={() =>
                onDeleteItem(
                  shown,
                  `${name}.${stored(entry)}`,
                  pack(items.filter((_, i) => i !== index)),
                )
              }
            />
          );
        })}
        <NewRow
          keyed={keyed}
          primaryLabel={labels.newOptionIn(name)}
          primaryPlaceholder={labels.newOption}
          codeLabel={labels.itemKey(name)}
          codePlaceholder={(label) => keyFor(label || labels.newOption)}
          problem={(label, code) => {
            if (!keyed) return null;
            const key = code.trim() || keyFor(label);
            return keys.some((k) => same(k, key)) ? labels.optionKeyTaken : null;
          }}
          onAdd={(label, code) => {
            if (!keyed)
              return onItems(pack([...items, [String(items.length), parseScalar(label)]]));
            const key = code.trim() || keyFor(label);
            onItems(pack([...items, [key, label.trim() ? parseScalar(label) : key]]));
          }}
        />
      </ul>
    </section>
  );
}
