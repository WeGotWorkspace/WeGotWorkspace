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
  PaintBucket,
  Snowflake,
  Square,
  Underline,
  Trash2,
} from "lucide-react";
import { Button } from "@/button/src/button";
import { forwardRef, useState, type ReactNode } from "react";
import { FormatBar, FormatBarIconButton, FormatBarSeparator } from "@/format-bar/src/format-bar";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import { FormatBarTooltip } from "@/format-bar/src/format-bar-tooltip";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import {
  COLUMN_TYPE_LABELS,
  COLUMN_TYPES,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import type { SheetsCommands, SheetsFormatState } from "@/sheets-core/src/use-sheets-commands";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import { FILL_COLORS, TEXT_COLORS } from "./sheets-colors";
import { SheetsNumberDialog, type SheetsNumberPrompt } from "./sheets-number-dialog";

export type SheetsFormatBarProps = {
  state: SheetsFormatState;
  commands: SheetsCommands;
  labels?: SheetsLabels;
};

const SIZE = "lg" as const;

/**
 * The Docs format pill with spreadsheet commands: number format, decimals,
 * bold / italic, alignment, freeze rows and columns, insert and delete.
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
  const isCustomDecimals = decimals !== undefined && decimals !== 1 && decimals !== 2;
  const decimalItems: DropdownMenuEntry[] = [
    { type: "heading", id: "decimals-heading", label: labels.decimals },
    {
      id: "auto",
      label: labels.decimalsAutomatic,
      checked: decimals === undefined,
      onClick: () => commands.setDecimals(undefined),
    },
    { id: "1", label: "1", checked: decimals === 1, onClick: () => commands.setDecimals(1) },
    { id: "2", label: "2", checked: decimals === 2, onClick: () => commands.setDecimals(2) },
    {
      id: "custom",
      label: isCustomDecimals ? labels.customValue(decimals) : labels.custom,
      checked: isCustomDecimals,
      onClick: () =>
        setPrompt({
          title: labels.decimalsCustomTitle,
          label: labels.decimalsCustomLabel,
          value: decimals ?? 3,
          min: 0,
          max: 10,
          onApply: commands.setDecimals,
        }),
    },
    { type: "separator", id: "decimals-sep" },
    {
      id: "less",
      label: labels.decreaseDecimals,
      icon: <DecimalsArrowLeft aria-hidden />,
      // Stays open: step a few times in a row.
      keepOpen: true,
      onClick: () => commands.changeDecimals(-1),
    },
    {
      id: "more",
      label: labels.increaseDecimals,
      icon: <DecimalsArrowRight aria-hidden />,
      keepOpen: true,
      onClick: () => commands.changeDecimals(1),
    },
  ];

  // The trigger shows the alignment the cell has now, its type default included.
  const align = state.style.align;
  const AlignIcon =
    (align ?? (numeric ? "right" : "left")) === "right"
      ? AlignRight
      : (align ?? "left") === "center"
        ? AlignCenter
        : AlignLeft;
  const alignItems: DropdownMenuEntry[] = [
    {
      id: "auto",
      label: labels.alignAuto,
      checked: align === undefined,
      onClick: () => commands.setAlign(undefined),
    },
    { type: "separator", id: "align-sep" },
    ...(
      [
        ["left", labels.alignLeft, AlignLeft],
        ["center", labels.alignCenter, AlignCenter],
        ["right", labels.alignRight, AlignRight],
      ] as const
    ).map(([value, label, Icon]) => ({
      id: value,
      label,
      icon: <Icon aria-hidden />,
      checked: align === value,
      onClick: () => commands.setAlign(value),
    })),
  ];

  /** None / Automatic, the palette, and a colour from the file that is not in it. */
  const colorItems = (
    field: "color",
    palette: typeof TEXT_COLORS,
    noneLabel: string,
  ): DropdownMenuEntry[] => {
    const current = state.style[field];
    const known = palette.some((entry) => entry.hex.toLowerCase() === current?.toLowerCase());
    return [
      {
        id: "none",
        label: noneLabel,
        checked: current === undefined,
        onClick: () => commands.setColor(field, undefined),
      },
      { type: "separator", id: `${field}-sep` },
      ...palette.map((entry) => ({
        id: entry.name,
        label: labels.colorNames[entry.name],
        icon: <ColorDot hex={entry.hex} />,
        checked: entry.hex.toLowerCase() === current?.toLowerCase(),
        onClick: () => commands.setColor(field, entry.hex),
      })),
      ...(current && !known
        ? [{ id: "other", label: labels.otherColor(current), icon: <ColorDot hex={current} />, checked: true, onClick: () => undefined }]
        : []),
    ];
  };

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
          <TypeButton type={type} labels={labels} />
        }
        items={typeItems}
      />
      <DropdownMenu
        disabled={!numeric}
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.decimals}
            icon={<DecimalsArrowRight aria-hidden />}
            active={numeric && decimals !== undefined}
            disabled={!numeric}
          />
        }
        items={decimalItems}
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
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.underline}
        icon={<Underline aria-hidden />}
        active={Boolean(state.style.underline)}
        onClick={() => commands.toggleStyle("underline")}
      />
      <FormatBarSeparator />
      <SwatchColorPicker
        value={state.style.fill ?? ""}
        onChange={(hex) => commands.setColor("fill", hex)}
        colorLabel={labels.fillColor}
        swatches={FILL_COLORS.map((entry) => entry.hex)}
        clear={{ label: labels.noFill, onClear: () => commands.setColor("fill", undefined) }}
        align="start"
      >
        <FormatBarMenuButton
          size={SIZE}
          label={labels.fillColor}
          icon={<ColorIcon icon={<PaintBucket aria-hidden />} hex={state.style.fill} />}
        />
      </SwatchColorPicker>
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.textColor}
            icon={<ColorIcon icon={<LetterA />} hex={state.style.color} />}
          />
        }
        items={colorItems("color", TEXT_COLORS, labels.automaticColor)}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.border}
        icon={<Square aria-hidden className="sheets-format-bar__border-icon" />}
        active={Boolean(state.style.border)}
        onClick={() => commands.toggleStyle("border")}
      />
      <FormatBarSeparator />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.align}
            icon={<AlignIcon aria-hidden />}
            active={align !== undefined}
          />
        }
        items={alignItems}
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

/** The column type trigger: its name as the label, "Number format" as the tooltip. */
const TypeButton = forwardRef<
  HTMLButtonElement,
  { type: keyof typeof COLUMN_TYPE_LABELS; labels: SheetsLabels }
>(function TypeButton({ type, labels, ...props }, ref) {
  return (
    <FormatBarTooltip label={labels.numberFormat}>
      <Button
        ref={ref}
        size={SIZE}
        variant="outline"
        className="sheets-format-bar__type"
        aria-label={`${COLUMN_TYPE_LABELS[type]}, ${labels.numberFormat}`}
        label={COLUMN_TYPE_LABELS[type]}
        trailingIcon={<ChevronDown aria-hidden />}
        {...props}
      />
    </FormatBarTooltip>
  );
});

function ColorDot({ hex }: { hex: string }) {
  return <span className="sheets-color-dot" style={{ background: hex }} aria-hidden />;
}

/** A colour command's icon with the current colour as a bar underneath. */
function ColorIcon({ icon, hex }: { icon: ReactNode; hex: string | undefined }) {
  return (
    <span className="sheets-color-icon" aria-hidden>
      {icon}
      <span
        className="sheets-color-icon__bar"
        style={hex ? { background: hex } : undefined}
        data-empty={hex ? undefined : "true"}
      />
    </span>
  );
}

/** Lucide's Baseline without its underline: the colour bar under it does that job. */
function LetterA() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      // Shifted down 2: without the underline the letter would sit high in the box.
      viewBox="0 -2 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m6 16 6-12 6 12" />
      <path d="M8 12h8" />
    </svg>
  );
}
