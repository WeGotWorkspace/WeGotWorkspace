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
  Percent,
  Snowflake,
  Trash2,
  WrapText,
} from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { FormatBar, FormatBarIconButton, FormatBarSeparator } from "@/format-bar/src/format-bar";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { COLUMN_TYPES } from "@/sheets-core/src/model/workbook-types";
import {
  COLUMN_TYPE_LABELS,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import type { SheetsCommands, SheetsFormatState } from "@/sheets-core/src/use-sheets-commands";

export type SheetsFormatBarProps = {
  state: SheetsFormatState;
  commands: SheetsCommands;
  /** Whether the sheet has a header row (row 0); "Freeze header row" needs one. */
  hasHeader: boolean;
  labels?: SheetsLabels;
};

const SIZE = "lg" as const;

/**
 * The Docs format pill with spreadsheet commands: number format, percent, decimals,
 * bold / italic, alignment, wrap (off in v1), freeze rows, insert and delete.
 */
export function SheetsFormatBar({
  state,
  commands,
  hasHeader,
  labels = sheetsLabels,
}: SheetsFormatBarProps) {
  const type = state.column?.type ?? "string";
  const numeric = ["number", "currency", "percent"].includes(type);
  const headerRows = hasHeader ? 1 : 0;

  const typeItems: DropdownMenuEntry[] = COLUMN_TYPES.map((value) => ({
    id: value,
    label: COLUMN_TYPE_LABELS[value],
    checked: value === type,
    onClick: () => commands.setType(value),
  }));

  const freezeItems: DropdownMenuEntry[] = [
    {
      id: "none",
      label: labels.freezeNone,
      checked: state.frozenRows === 0,
      onClick: () => commands.freezeRows(0),
    },
    ...(hasHeader
      ? [
          {
            id: "header",
            label: labels.freezeHeader,
            checked: state.frozenRows === 1,
            onClick: () => commands.freezeRows(1),
          },
        ]
      : []),
    {
      id: "to-row",
      label: labels.freezeToRow(state.activeRow),
      checked: state.frozenRows === state.activeRow + headerRows,
      onClick: () => commands.freezeRows(state.activeRow + headerRows),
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
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.percent}
        icon={<Percent aria-hidden />}
        active={type === "percent"}
        onClick={commands.togglePercent}
      />
      <FormatBarIconButton
        size={SIZE}
        label={labels.decreaseDecimals}
        icon={<DecimalsArrowLeft aria-hidden />}
        disabled={!numeric}
        onClick={() => commands.changeDecimals(-1)}
      />
      <FormatBarIconButton
        size={SIZE}
        label={labels.increaseDecimals}
        icon={<DecimalsArrowRight aria-hidden />}
        disabled={type !== "string" && !numeric}
        onClick={() => commands.changeDecimals(1)}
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
          <IconButton
            size={SIZE}
            variant="outline"
            label={labels.freeze}
            icon={<Snowflake aria-hidden />}
          />
        }
        items={freezeItems}
      />
      <DropdownMenu
        trigger={
          <IconButton
            size={SIZE}
            variant="outline"
            label={labels.insert}
            icon={<BetweenHorizontalStart aria-hidden />}
          />
        }
        items={insertItems}
      />
      <DropdownMenu
        trigger={
          <IconButton
            size={SIZE}
            variant="outline"
            label={labels.remove}
            icon={<Trash2 aria-hidden />}
          />
        }
        items={deleteItems}
        align="end"
      />
    </FormatBar>
  );
}
