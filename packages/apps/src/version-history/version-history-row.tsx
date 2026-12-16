import { Clock, EllipsisVertical, Tag } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { DropdownMenu, type DropdownMenuItemProps } from "@/menu-dropdown/src/dropdown-menu";
import { MenuItem } from "@/menu-item/src/menu-item";
import { formatListTime } from "@/lib/datetime/format-list-date";
import type { VersionHistoryController } from "./use-version-history";
import type { VersionRow } from "./version-history-list";
import { versionHistoryLabels as L, versionRowLabelText } from "./version-history-labels";

export type VersionRowActions = {
  nameCurrent: (name: string) => Promise<void>;
  rename: (row: VersionRow, name: string | null) => Promise<void>;
  restore: (row: VersionRow) => Promise<void>;
  copyText: (row: VersionRow) => Promise<void>;
  /** Set by the panel: opens the name dialog for this version. */
  openRename?: (row: VersionRow) => void;
};

type Props = {
  row: VersionRow;
  history: VersionHistoryController;
  actions: VersionRowActions;
};

/** One version: a sidebar row; selecting it shows the version in the editor. */
export function VersionHistoryRow({ row, history, actions }: Props) {
  const { version } = row;
  const offline = history.data.offline;
  const selected = history.selectedId === version.versionId;
  const description = [row.authors.join(", "), row.label ? versionRowLabelText(row.label) : null]
    .filter(Boolean)
    .join(" · ");

  const named = version.name !== null;
  const menu = (
    <VersionRowMenu
      items={[
        {
          label: named ? L.rename : L.name,
          disabled: offline,
          onClick: () => actions.openRename?.(row),
        },
        ...(named
          ? [
              {
                label: L.removeName,
                disabled: offline,
                onClick: () => void actions.rename(row, null),
              },
            ]
          : []),
        {
          label: L.copyText,
          disabled: !row.available,
          onClick: () => void actions.copyText(row),
        },
      ]}
    />
  );

  return (
    <div
      className="version-history-row"
      data-named={named || undefined}
      data-unavailable={!row.available || undefined}
    >
      <div className="version-history-row__line">
        <MenuItem
          className="version-history-row__item"
          icon={
            named ? (
              <Tag className="size-4" aria-hidden />
            ) : (
              <Clock className="size-4" aria-hidden />
            )
          }
          label={version.name ?? formatListTime(row.time)}
          description={named ? `${formatListTime(row.time)} · ${description}` : description}
          badge={row.available ? undefined : L.availableWhenOnline}
          selected={selected}
          disabled={!row.available}
          onClick={() => history.select(version.versionId)}
        />
        {menu}
      </div>
    </div>
  );
}

/** The ⋮ at the end of a row: the same menu on Current and on every version. */
export function VersionRowMenu({
  items,
  size = "sm",
}: {
  items: DropdownMenuItemProps[];
  /** md in the version bar, beside the format bar's controls. */
  size?: "sm" | "md";
}) {
  return (
    <DropdownMenu
      align="end"
      trigger={
        <IconButton
          label={L.rowMenu}
          icon={<EllipsisVertical className="size-4" aria-hidden />}
          size={size}
          variant="ghost"
        />
      }
      items={items}
    />
  );
}
