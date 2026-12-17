import { EllipsisVertical } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";

export type ShareRowAction = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** A destructive action (remove access, revoke) reads in the danger colour. */
  danger?: boolean;
};

type ShareRowMenuProps = {
  /** Names the menu for screen readers, e.g. "More options: Alice Chen". */
  label: string;
  actions: readonly ShareRowAction[];
  /** Why nothing can be done here; shown as the trigger's tooltip when it is disabled. */
  disabledHint?: string;
};

/**
 * The ⋮ menu that ends every share row, so all rows keep one shape. With no
 * available action the trigger stays in place, disabled.
 */
export function ShareRowMenu({ label, actions, disabledHint }: ShareRowMenuProps) {
  const enabled = actions.some((action) => !action.disabled);
  const trigger = (
    <IconButton
      type="button"
      variant="ghost"
      size="sm"
      label={label}
      title={enabled ? undefined : disabledHint}
      icon={<EllipsisVertical className="size-3.5" aria-hidden />}
      className="share-row-menu__trigger"
      disabled={!enabled}
    />
  );
  if (!enabled) return trigger;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.label}
            disabled={action.disabled}
            className={
              action.danger ? "menu-item--severity-danger menu-item--interactive" : undefined
            }
            onSelect={action.onSelect}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
