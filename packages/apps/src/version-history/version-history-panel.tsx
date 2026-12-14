import { Smartphone } from "lucide-react";
import { Button } from "@/button/src/button";
import { MenuItem } from "@/menu-item/src/menu-item";
import { PeopleStack } from "@/share-ui/people-stack";
import { SegmentedControl } from "@/segmented-control/src/segmented-control";
import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import { formatListTime } from "@/lib/datetime/format-list-date";
import type { VersionHistoryController } from "./use-version-history";
import type { VersionGroup, VersionHistoryFilter, VersionRow } from "./version-history-list";
import { versionDay, versionHistoryLabels as L, versionWhen } from "./version-history-labels";
import { VersionHistoryRow, type VersionRowActions } from "./version-history-row";
import "./version-history-panel.css";

export type VersionHistoryPanelProps = {
  history: VersionHistoryController;
  onClose: () => void;
  /** Opened from a list: the file name under the title, and rows expand inline. */
  fileName?: string;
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
  fileName,
  onRequestName,
  collabEditable,
  actions,
}: VersionHistoryPanelProps) {
  const { data, list, filter, setFilter, selectedId } = history;
  const inList = !history.inEditor;
  const canNameOffline = history.inEditor && collabEditable;
  const canName = !data.offline || canNameOffline;

  const rowActions: VersionRowActions = {
    ...actions,
    openRename: (row) => onRequestName({ kind: "rename", row }),
  };
  const rowProps = {
    history,
    inList,
    collabEditable,
    actions: rowActions,
  };
  const empty = data.status === "ready" && list.rows.length === 0;

  return (
    <SidebarPanel
      className="version-history-panel"
      ariaLabel={L.title}
      title={L.title}
      closeLabel={L.close}
      onClose={onClose}
      toolbar={
        <div className="version-history-panel__toolbar">
          {fileName ? <p className="version-history-panel__file">{fileName}</p> : null}
          <SegmentedControl<VersionHistoryFilter>
            value={filter}
            onChange={setFilter}
            size="sm"
            aria-label={L.filterLabel}
            options={[
              { value: "all", label: L.filterAll },
              { value: "named", label: L.filterNamed },
            ]}
          />
        </div>
      }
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

      {list.current ? (
        <div className="version-history-panel__current">
          <MenuItem
            label={L.current}
            description={`${versionWhen(list.current.time)} · ${list.current.authors.join(", ")}`}
            selected={selectedId === null || selectedId === list.current.version.versionId}
            onClick={() => history.select(null)}
          />
          {canName ? (
            <Button
              variant="ghost"
              size="sm"
              className="version-history-panel__name"
              onClick={() => onRequestName({ kind: "current" })}
            >
              {L.nameVersion}
            </Button>
          ) : null}
        </div>
      ) : null}

      {data.localCheckpoints.length > 0 ? (
        <MenuItem
          className="version-history-panel__device"
          icon={<Smartphone className="size-4" />}
          label={L.onThisDevice}
          description={L.notSentYet(data.localCheckpoints.length)}
        />
      ) : null}

      {list.entries.map((entry) =>
        entry.kind === "gap" ? (
          <p key={entry.key} className="version-history-panel__gap">
            {L.gap(versionWhen(entry.from), entry.to === null ? null : versionWhen(entry.to))}
          </p>
        ) : (
          <section key={entry.key} className="version-history-panel__group">
            <GroupHeader group={entry} />
            {entry.rows.map((row) => (
              <VersionHistoryRow key={row.version.versionId} row={row} {...rowProps} />
            ))}
          </section>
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

function GroupHeader({ group }: { group: VersionGroup }) {
  const range =
    group.start === group.end
      ? formatListTime(group.start)
      : `${formatListTime(group.start)}–${formatListTime(group.end)}`;
  // Any unavailable row dims the whole group's "Available when online" line once.
  const offline = group.rows.every((row) => !row.available);
  return (
    <header className="version-history-panel__group-header">
      <span className="version-history-panel__group-when">
        {versionDay(group.end)} · {range}
      </span>
      <span className="version-history-panel__group-meta">
        {offline ? (
          L.availableWhenOnline
        ) : (
          <>
            <PeopleStack
              className="version-history-panel__people"
              heading={group.people.join(", ")}
              moreLabel={(n) => `${n} more`}
              people={group.people.map((name) => ({ username: name, displayName: name }))}
            />
            {L.versions(group.rows.length)}
          </>
        )}
      </span>
    </header>
  );
}
