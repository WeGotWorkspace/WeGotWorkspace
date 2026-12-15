import { FilePen, History, Smartphone, Tag } from "lucide-react";
import { Button } from "@/button/src/button";
import { ListStickyHeader } from "@/list-sticky-header/src/list-sticky-header";
import { MenuItem } from "@/menu-item/src/menu-item";
import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import type { VersionHistoryController } from "./use-version-history";
import type { VersionGroup, VersionHistoryFilter, VersionRow } from "./version-history-list";
import {
  versionDay,
  versionDaypartLabels,
  versionHistoryLabels as L,
  versionWhen,
} from "./version-history-labels";
import { VersionHistoryRow, VersionRowMenu, type VersionRowActions } from "./version-history-row";
import "./version-history-panel.css";

export type VersionHistoryPanelProps = {
  history: VersionHistoryController;
  onClose: () => void;
  /** Opens the name dialog: for Current ("Name version") or to rename a version. */
  onRequestName: (target: VersionNameTarget) => void;
  /** The file opens in Docs or Sheets, so it can be restored offline in its editor. */
  collabEditable: boolean;
  actions: VersionRowActions;
};

export type VersionNameTarget = { kind: "current" } | { kind: "rename"; row: VersionRow };

/**
 * The one history panel of Drive, Docs and Sheets (Epic #2399, spec § UI behaviour):
 * Current, unsent versions on this device, session groups, gap notes, Load older.
 */
export function VersionHistoryPanel({
  history,
  onClose,
  onRequestName,
  collabEditable,
  actions,
}: VersionHistoryPanelProps) {
  const { data, list, filter, setFilter, selectedId } = history;
  const canNameOffline = history.inEditor && collabEditable;
  const canName = !data.offline || canNameOffline;

  const rowActions: VersionRowActions = {
    ...actions,
    openRename: (row) => onRequestName({ kind: "rename", row }),
  };
  const rowProps = {
    history,
    actions: rowActions,
  };
  const empty = data.status === "ready" && list.rows.length === 0;

  return (
    <SidebarPanel<VersionHistoryFilter>
      className="version-history-panel"
      ariaLabel={L.title}
      title={L.title}
      closeLabel={L.close}
      onClose={onClose}
      filter={{
        value: filter,
        onChange: setFilter,
        ariaLabel: L.filterLabel,
        options: [
          { value: "all", label: L.filterAll, icon: <History className="size-4" aria-hidden /> },
          { value: "named", label: L.filterNamed, icon: <Tag className="size-4" aria-hidden /> },
        ],
      }}
      empty={empty}
      emptyLabel={filter === "named" ? L.emptyNamed : L.empty}
      listClassName="version-history-panel__list"
    >
      {data.status === "loading" && list.rows.length === 0 ? (
        <p className="version-history-panel__note">{L.loading}</p>
      ) : null}
      {data.status === "error" ? (
        <div className="version-history-panel__note">
          <p>{L.loadFailed}</p>
          <Button variant="link" size="sm" onClick={() => void data.refresh()}>
            {L.retry}
          </Button>
        </div>
      ) : null}

      {list.current || data.localCheckpoints.length > 0 ? (
        <SidebarSection>
          {list.current ? (
            <li className="version-history-row__line">
              <MenuItem
                className="version-history-row__item"
                icon={<FilePen className="size-4" aria-hidden />}
                label={L.current}
                description={`${versionWhen(list.current.time)} · ${list.current.authors.join(", ")}`}
                selected={selectedId === null || selectedId === list.current.version.versionId}
                onClick={() => history.select(null)}
              />
              <VersionRowMenu
                items={[
                  {
                    label: L.nameVersion,
                    disabled: !canName,
                    onClick: () => onRequestName({ kind: "current" }),
                  },
                ]}
              />
            </li>
          ) : null}
          {data.localCheckpoints.length > 0 ? (
            <li>
              <MenuItem
                icon={<Smartphone className="size-4" aria-hidden />}
                label={L.onThisDevice}
                description={L.notSentYet(data.localCheckpoints.length)}
              />
            </li>
          ) : null}
        </SidebarSection>
      ) : null}

      {list.entries.map((entry) =>
        entry.kind === "gap" ? (
          <p key={entry.key} className="version-history-panel__note">
            {L.gap(versionWhen(entry.from), entry.to === null ? null : versionWhen(entry.to))}
          </p>
        ) : (
          <div key={entry.key} className="version-history-panel__group">
            <GroupHeading group={entry} />
            <SidebarSection>
              {entry.rows.map((row) => (
                <li key={row.version.versionId}>
                  <VersionHistoryRow row={row} {...rowProps} />
                </li>
              ))}
            </SidebarSection>
          </div>
        ),
      )}

      {data.hasMore && !data.offline ? (
        <Button
          variant="link"
          size="sm"
          className="version-history-panel__more"
          onClick={() => void data.loadMore()}
        >
          {L.loadOlder}
        </Button>
      ) : null}
    </SidebarPanel>
  );
}

/**
 * "Yesterday · Late afternoon": the group's day and part of the day, as the suite's
 * sticky list heading (chat days, Contacts letters), so it stays in view while its
 * versions scroll under it.
 */
function GroupHeading({ group }: { group: VersionGroup }) {
  const day = versionDay(group.end);
  const part = versionDaypartLabels[group.daypart];
  return (
    <ListStickyHeader
      variant="frost"
      emphasis={day}
      rest={part}
      label={`${day} · ${part}`}
      className="version-history-panel__heading"
    />
  );
}
