import type { ReactNode } from "react";
import { CardRow } from "@/card/src/card-row";
import { shareLabels } from "@/share-ui/share-labels";
import { ShareRowMenu, type ShareRowAction } from "@/share-ui/share-row-menu";

export type ShareAccessRowProps = {
  mark?: ReactNode;
  title?: string;
  subtitle?: string;
  titleExtra?: ReactNode;
  titleEnd?: ReactNode;
  /** Trailing control (permission or meeting-role select). */
  trailing?: ReactNode;
  /** Grow the trailing slot (full-width select with no title). */
  fill?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  removeDisabled?: boolean;
  removeTitle?: string;
  /** Show a disabled remove control (inherited Drive rows). */
  showRemove?: boolean;
  /** Row actions before Remove in the ⋮ menu (e.g. send an invitation again). */
  actions?: readonly ShareRowAction[];
  /** Who the row is about, for the ⋮ menu's name; defaults to the title. */
  menuName?: string;
};

export function ShareAccessRow({
  mark,
  title,
  subtitle,
  titleExtra,
  titleEnd,
  trailing,
  fill = false,
  onRemove,
  removeLabel = shareLabels.removeGrant,
  removeDisabled = false,
  removeTitle,
  showRemove,
  actions = [],
  menuName,
}: ShareAccessRowProps) {
  const canRemove = Boolean(onRemove) && !removeDisabled;
  const renderRemove = showRemove ?? Boolean(onRemove);
  const menuActions: ShareRowAction[] = [
    ...actions,
    ...(renderRemove
      ? [{ label: removeLabel, onSelect: () => onRemove?.(), disabled: !canRemove, danger: true }]
      : []),
  ];

  return (
    <CardRow
      leading={mark}
      title={title}
      subtitle={subtitle}
      titleExtra={titleExtra}
      titleEnd={titleEnd}
      fill={fill}
    >
      {trailing}
      {menuActions.length > 0 ? (
        <ShareRowMenu
          label={shareLabels.moreOptions(menuName ?? title ?? removeLabel)}
          actions={menuActions}
          disabledHint={removeTitle}
        />
      ) : null}
    </CardRow>
  );
}
