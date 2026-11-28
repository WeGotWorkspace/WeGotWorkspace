import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  BetweenHorizontalStart,
  Bold,
  ChevronDown,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  Italic,
  Snowflake,
  Trash2,
  WrapText,
} from "lucide-react";
import { Button } from "@/button/src/button";
import { useState } from "react";
import { FormatBar, FormatBarIconButton, FormatBarSeparator } from "@/format-bar/src/format-bar";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import {
  FormatBarSegmentsMenu,
  type FormatBarSegmentsSection,
} from "@/format-bar/src/format-bar-segments-menu";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import {
  COLUMN_TYPE_LABELS,
  COLUMN_TYPES,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import type { SheetsCommands, SheetsFormatState } from "@/sheets-core/src/use-sheets-commands";
import { SheetsNumberDialog, type SheetsNumberPrompt } from "./sheets-number-dialog";

export type SheetsFormatBarProps = {
  state: SheetsFormatState;
  commands: SheetsCommands;
  labels?: SheetsLabels;
};

const SIZE = "lg" as const;

/**
 * The Docs format pill with spreadsheet commands: number format, decimals,
 * bold / italic, alignment, wrap (off in v1), freeze rows and columns, insert and delete.
 */
export function SheetsFormatBar({ state, commands, labels = sheetsLabels }: SheetsFormatBarProps) {
  const type = state.column?.type ?? "string";
  const numeric = ["number", "currency", "percent"].includes(type);

  const typeItems: DropdownMenuEntry[] = COLUMN_TYPES.map((value) => ({
    id: value,
    label: COLUMN_TYPE_LABELS[value],
    checked: value === type,
    onClick: () => commands.setType(value),
  }));

  const [prompt, setPrompt] = useState<SheetsNumberPrompt>();

  /** "0", "1", "Custom…" under a heading; a value past 1 shows on the Custom row. */
  const countItems = (
    id: string,
    heading: string,
    value: number,
    apply: (n: number) => void,
    custom: Omit<SheetsNumberPrompt, "value" | "onApply">,
  ): DropdownMenuEntry[] => [
    { type: "heading", id: `${id}-heading`, label: heading },
    { id: `${id}-0`, label: "0", checked: value === 0, onClick: () => apply(0) },
    { id: `${id}-1`, label: "1", checked: value === 1, onClick: () => apply(1) },
    {
      id: `${id}-custom`,
      label: value > 1 ? labels.customValue(value) : labels.custom,
      checked: value > 1,
      onClick: () => setPrompt({ ...custom, value: Math.max(value, 2), onApply: apply }),
    },
  ];

  // The column header row always stays on top; frozen rows are data rows under it.
  const freezeItems: DropdownMenuEntry[] = [
    ...countItems("rows", labels.freezeRows, state.frozenRows, commands.freezeRows, {
      title: labels.freezeRowsTitle,
      label: labels.freezeRowsLabel,
      description: labels.freezeRowsDescription,
      min: 0,
      max: Math.max(0, state.rowCount - 1),
    }),
    { type: "separator", id: "freeze-sep" },
    ...countItems("columns", labels.freezeColumns, state.frozenColumns, commands.freezeColumns, {
      title: labels.freezeColumnsTitle,
      label: labels.freezeColumnsLabel,
      description: labels.freezeColumnsDescription,
      min: 0,
      max: Math.max(0, state.columnCount - 1),
    }),
  ];

  const decimals = state.decimals;
  const decimalSections: FormatBarSegmentsSection[] = [
    {
      id: "fixed",
      label: labels.decimals,
      value:
        decimals === undefined ? "auto" : decimals === 1 ? "1" : decimals === 2 ? "2" : "custom",
      options: [
        { value: "auto", label: labels.decimalsAutomatic },
        { value: "1", label: "1" },
        { value: "2", label: "2" },
        {
          value: "custom",
          label:
            decimals !== undefined && decimals !== 1 && decimals !== 2
              ? labels.customValue(decimals)
              : labels.custom,
        },
      ],
      dismissOn: ["custom"],
      onChange: (next: string) => {
        if (next === "auto") commands.setDecimals(undefined);
        else if (next === "custom")
          setPrompt({
            title: labels.decimalsCustomTitle,
            label: labels.decimalsCustomLabel,
            value: decimals ?? 3,
            min: 0,
            max: 10,
            onApply: commands.setDecimals,
          });
        else commands.setDecimals(Number(next));
      },
    },
    {
      id: "step",
      label: labels.decimalsStep,
      value: null,
      options: [
        { value: "less", label: labels.decreaseDecimals, icon: <DecimalsArrowLeft aria-hidden /> },
        { value: "more", label: labels.increaseDecimals, icon: <DecimalsArrowRight aria-hidden /> },
      ],
      onChange: (next: string) => commands.changeDecimals(next === "less" ? -1 : 1),
    },
  ];

  const insertItems: DropdownMenuEntry[] = [
    { id: "row-above", label: labels.insertRowAbove, onClick: () => commands.insertRows("above") },
    { id: "row-below", label: labels.insertRowBelow, onClick: () => commands.insertRows("below") },
    { type: "separator", id: "insert-sep" },
    {
      id: "col-left",
      label: labels.insertColumnLeft,
      onClick: () => commands.insertColumns("left"),
    },
    {
      id: "col-right",
      label: labels.insertColumnRight,
      onClick: () => commands.insertColumns("right"),
    },
  ];

  const deleteItems: DropdownMenuEntry[] = [
    {
      id: "rows",
      label: labels.deleteRow(state.rowSpan),
      severity: "danger",
      onClick: commands.deleteRows,
    },
    {
      id: "cols",
      label: labels.deleteColumn(state.colSpan),
      severity: "danger",
      onClick: commands.deleteColumns,
    },
  ];

  return (
    <FormatBar label={labels.formatBar} size={SIZE} className="sheets-format-bar">
      <DropdownMenu
        trigger={
          <Button
            size={SIZE}
            variant="outline"
            className="sheets-format-bar__type"
            aria-label={`${COLUMN_TYPE_LABELS[type]}, ${labels.numberFormat}`}
            label={COLUMN_TYPE_LABELS[type]}
            trailingIcon={<ChevronDown aria-hidden />}
          />
        }
        items={typeItems}
      />
      <FormatBarSegmentsMenu
        size={SIZE}
        label={labels.decimals}
        icon={<DecimalsArrowRight aria-hidden />}
        active={numeric && decimals !== undefined}
        disabled={!numeric}
        sections={decimalSections}
      />
      <FormatBarSeparator />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.bold}
        icon={<Bold aria-hidden />}
        active={Boolean(state.style.bold)}
        onClick={() => commands.toggleStyle("bold")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.italic}
        icon={<Italic aria-hidden />}
        active={Boolean(state.style.italic)}
        onClick={() => commands.toggleStyle("italic")}
      />
      <FormatBarSeparator />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.alignLeft}
        icon={<AlignLeft aria-hidden />}
        active={state.style.align === "left"}
        onClick={() => commands.align("left")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.alignCenter}
        icon={<AlignCenter aria-hidden />}
        active={state.style.align === "center"}
        onClick={() => commands.align("center")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.alignRight}
        icon={<AlignRight aria-hidden />}
        active={state.style.align === "right"}
        onClick={() => commands.align("right")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.wrapText}
        icon={<WrapText aria-hidden />}
        active={false}
        disabled
        onClick={() => undefined}
      />
      <FormatBarSeparator />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.freeze}
            icon={<Snowflake aria-hidden />}
            active={state.frozenRows > 0 || state.frozenColumns > 0}
          />
        }
        items={freezeItems}
      />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.insert}
            icon={<BetweenHorizontalStart aria-hidden />}
          />
        }
        items={insertItems}
      />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.remove}
            icon={<Trash2 aria-hidden />}
          />
        }
        items={deleteItems}
        align="end"
      />
      <SheetsNumberDialog prompt={prompt} onClose={() => setPrompt(undefined)} labels={labels} />
    </FormatBar>
  );
}
