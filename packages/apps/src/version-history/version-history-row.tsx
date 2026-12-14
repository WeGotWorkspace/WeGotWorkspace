import { useEffect, useState } from "react";
import { EllipsisVertical, Tag } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { MenuItem } from "@/menu-item/src/menu-item";
import { formatListTime } from "@/lib/datetime/format-list-date";
import type { VersionHistoryController } from "./use-version-history";
import type { VersionRow } from "./version-history-list";
import {
  versionHistoryLabels as L,
  versionRowLabelText,
  versionWhen,
} from "./version-history-labels";

export type VersionRowActions = {
  nameCurrent: (name: string) => Promise<void>;
  rename: (row: VersionRow, name: string | null) => Promise<void>;
  restore: (row: VersionRow) => Promise<void>;
  copyText: (row: VersionRow) => Promise<void>;
  /** From a list: open the file with this version shown. */
  open?: (row: VersionRow) => void;
  /** Set by the panel: opens the name dialog for this version. */
  openRename?: (row: VersionRow) => void;
};

type Props = {
  row: VersionRow;
  history: VersionHistoryController;
  inList: boolean;
  collabEditable: boolean;
  actions: VersionRowActions;
};

const PREVIEW_LINES = 6;

/** One version: a sidebar row; from a list it expands inline with a preview and actions. */
export function VersionHistoryRow({ row, history, inList, collabEditable, actions }: Props) {
  const { version } = row;
  const offline = history.data.offline;
  const selected = history.selectedId === version.versionId;
  const description = [row.authors.join(", "), row.label ? versionRowLabelText(row.label) : null]
    .filter(Boolean)
    .join(" · ");

  const menu =
    version.name !== null ? (
      <DropdownMenu
        align="end"
        trigger={
          <IconButton
            label={L.rowMenu}
            icon={<EllipsisVertical className="size-4" aria-hidden />}
            size="sm"
            variant="ghost"
          />
        }
        items={[
          { label: L.rename, disabled: offline, onClick: () => actions.openRename?.(row) },
          { label: L.removeName, disabled: offline, onClick: () => void actions.rename(row, null) },
          {
            label: L.copyText,
            disabled: !row.available,
            onClick: () => void actions.copyText(row),
          },
        ]}
      />
    ) : null;

  return (
    <div
      className="version-history-row"
      data-named={version.name !== null || undefined}
      data-unavailable={!row.available || undefined}
    >
      <div className="version-history-row__line">
        <MenuItem
          className="version-history-row__item"
          icon={version.name !== null ? <Tag className="size-4" /> : undefined}
          label={version.name ?? formatListTime(row.time)}
          description={
            version.name !== null ? `${formatListTime(row.time)} · ${description}` : description
          }
          badge={row.available ? undefined : L.availableWhenOnline}
          selected={selected}
          disabled={!row.available}
          aria-expanded={inList ? selected : undefined}
          onClick={() => history.select(selected && inList ? null : version.versionId)}
        />
        {menu}
      </div>
      {inList && selected ? (
        <ExpandedRow
          row={row}
          history={history}
          collabEditable={collabEditable}
          actions={actions}
        />
      ) : null}
    </div>
  );
}

function ExpandedRow({ row, history, collabEditable, actions }: Omit<Props, "inList">) {
  const [preview, setPreview] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const offline = history.data.offline;
  const { versionId } = row.version;
  const { readText } = history;

  useEffect(() => {
    let live = true;
    void readText(versionId).then(
      (text) =>
        live &&
        setPreview(text === null ? null : text.split("\n").slice(0, PREVIEW_LINES).join("\n")),
      () => live && setPreview(null),
    );
    return () => {
      live = false;
    };
  }, [readText, versionId]);

  // From a list the restore always goes through the server (spec § UI behaviour, Offline).
  const restoreReason = offline
    ? collabEditable
      ? L.openToRestoreOffline
      : L.needsConnection
    : null;

  return (
    <div className="version-history-row__expanded">
      {preview !== null ? <pre className="version-history-row__preview">{preview}</pre> : null}
      {confirming ? (
        <div className="version-history-row__confirm" role="group" aria-label={L.restore}>
          <p>{L.confirmRestore(versionWhen(row.time))}</p>
          <p className="version-history-row__muted">{L.confirmRestoreHint}</p>
          <div className="version-history-row__actions">
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              {L.cancel}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setConfirming(false);
                void actions.restore(row);
              }}
            >
              {L.restore}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="version-history-row__actions">
            {actions.open ? (
              <Button variant="ghost" size="sm" onClick={() => actions.open?.(row)}>
                {L.open}
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => void actions.copyText(row)}>
              {L.copyText}
            </Button>
            <span className="version-history-row__spacer" />
            <Button
              variant="ghost"
              size="sm"
              disabled={offline}
              onClick={() => actions.openRename?.(row)}
            >
              {L.name}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={restoreReason !== null}
              onClick={() => setConfirming(true)}
            >
              {L.restoreEllipsis}
            </Button>
          </div>
          {restoreReason ? <p className="version-history-row__reason">{restoreReason}</p> : null}
        </>
      )}
    </div>
  );
}
