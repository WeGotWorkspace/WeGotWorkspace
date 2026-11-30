import { Button } from "@/button/src/button";
import type { ControlSize } from "@/ui/control-size";

export type DialogDangerButtonProps = {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  size?: ControlSize;
};

/**
 * The destructive side action at the start of a dialog footer (Delete, Remove, Archive):
 * a text button in the danger outline, so the word says what it does (suite norm).
 */
export function DialogDangerButton({
  label,
  onClick,
  disabled,
  size = "md",
}: DialogDangerButtonProps) {
  return (
    <Button
      type="button"
      variant="outline"
      severity="danger"
      size={size}
      label={label}
      disabled={disabled}
      onClick={onClick}
    />
  );
}
