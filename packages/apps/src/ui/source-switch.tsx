import { Switch } from "@/ui/switch";
import "./source-switch.css";

export type SourceSwitchProps = {
  checked: boolean;
  disabled?: boolean;
  /** Visible switch label ("Source"). */
  label: string;
  /** Action / disabled reason for assistive tech and the tooltip. */
  ariaLabel: string;
  onToggle: () => void;
};

/**
 * The footer's source view toggle (Docs, Sheets): a labelled switch, not a mystery </>
 * glyph. The app decides what its source is (Markdown, YCSV).
 */
export function SourceSwitch({ checked, disabled, label, ariaLabel, onToggle }: SourceSwitchProps) {
  return (
    <label className="source-switch" title={ariaLabel}>
      <Switch
        checked={checked}
        onCheckedChange={onToggle}
        disabled={disabled}
        aria-label={ariaLabel}
      />
      <span>{label}</span>
    </label>
  );
}
