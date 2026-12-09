import { Redo2, Undo2 } from "lucide-react";
import { FormatBarIconButton } from "./format-bar";
import type { ControlSize } from "@/ui/control-size";

export type FormatBarHistoryProps = {
  size: ControlSize;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Disables both (a read-only view). */
  disabled?: boolean;
  labels?: { undo: string; redo: string };
};

/** The Undo and Redo buttons of a format bar: one look in Docs and Sheets. */
export function FormatBarHistory({
  size,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  disabled = false,
  labels = { undo: "Undo", redo: "Redo" },
}: FormatBarHistoryProps) {
  return (
    <>
      <FormatBarIconButton
        size={size}
        label={labels.undo}
        disabled={disabled || !canUndo}
        onClick={onUndo}
        icon={<Undo2 />}
      />
      <FormatBarIconButton
        size={size}
        label={labels.redo}
        disabled={disabled || !canRedo}
        onClick={onRedo}
        icon={<Redo2 />}
      />
    </>
  );
}
