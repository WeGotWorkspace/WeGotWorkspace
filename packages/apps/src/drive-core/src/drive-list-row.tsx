import { memo, useRef } from "react";
import { Star } from "lucide-react";
import type { DriveFile } from "@/lib/files/drive-models";
import { cn } from "@/lib/utils";
import type {
  FolderDropZoneProps,
  ItemDragHandlers,
} from "@/drive-core/src/drive-browser-item-parts";
import { DriveFileItemActions } from "@/drive-core/src/drive-file-actions";
import {
  DriveOfflineBadge,
  type DriveOfflineBadgeLabels,
} from "@/drive-core/src/drive-offline-pin-button";
import { DriveUploadStatus } from "@/drive-core/src/drive-upload-status";
import {
  DriveLocationLabel,
  DriveShareIndicators,
} from "@/drive-core/src/drive-browser-indicators";
import { DriveRowTags, type RowTagEditor } from "@/drive-core/src/drive-row-tags";
import type { DriveRowTagsLabels } from "@/drive-core/src/drive-row-tags";
import { DriveFileAvatar } from "@/drive-core/src/drive-file-avatar";
import type { ActionBarAction } from "@/action-bar/src/action-bar";
import type { DriveUILabels } from "@/drive-core/src/drive-labels";
import { DRIVE_KIND_LABEL, formatDriveModified } from "@/drive-core/src/drive-list-sort";
import { DriveFileOfflinePinCell } from "@/drive-core/src/drive-offline-pin-cell";

/**
 * What every row of one list shares: labels, columns and handlers. `DriveListView` keeps
 * it as one object that only changes when one of its members does, so a row renders
 * again only when its own file or state changed, or when this did (#3270).
 */
export type DriveListRowShared = {
  labels: DriveUILabels;
  rowTagsLabels: DriveRowTagsLabels;
  offlineBadgeLabels?: DriveOfflineBadgeLabels;
  pickerChrome: boolean;
  selectionMode: boolean;
  isTouch: boolean;
  inTrash: boolean;
  slotColumn: boolean;
  showTagsColumn: boolean;
  showLocationColumn: boolean;
  showKindColumn: boolean;
  showSizeColumn: boolean;
  endColumn: "modified" | "kind" | "size" | "actions";
  offlineEnabled: boolean;
  canPinOffline: boolean;
  rowTagEditor?: RowTagEditor;
  setTagEditorId: (update: (current: string | null) => string | null) => void;
  itemDragHandlers: (id: string) => ItemDragHandlers;
  folderDropZoneProps: (destinationPath: string) => FolderDropZoneProps;
  onSelect: (id: string, e: React.MouseEvent) => void;
  onOpen: (f: DriveFile) => void;
  onStar: (id: string) => void;
  onDownload: (file: DriveFile) => void;
  onRename: (file: DriveFile) => void;
  onMove: (file: DriveFile) => void;
  onTrash: (file: DriveFile) => void;
  onShare?: (file: DriveFile) => void;
  onLongPress: (id: string) => void;
  onMakeOfflineAvailable?: (file: DriveFile) => void;
  extraFileActions?: (file: DriveFile) => ActionBarAction[];
};

/** One row's own state, worked out by the list for each render. */
export type DriveListRowState = {
  folderPath: string;
  isSelected: boolean;
  isActive: boolean;
  tabbable: boolean;
  isDisabled: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  isStarred: boolean;
  isOfflineAvailable: boolean;
  isOfflinePinned: boolean;
  isOfflinePendingSync: boolean;
  isOfflineFailed: boolean;
  isPinning: boolean;
  canShare?: boolean;
  canManageStructure?: boolean;
  tagEditorOpen: boolean;
};

type DriveListRowProps = DriveListRowState & { file: DriveFile; shared: DriveListRowShared };

/** One row of the Drive list table; memoised, so a sync tick repaints only rows that changed. */
export const DriveListRow = memo(function DriveListRow({
  file: f,
  shared,
  folderPath,
  isSelected,
  isActive,
  tabbable,
  isDisabled,
  isDragging,
  isDropTarget,
  isStarred,
  isOfflineAvailable,
  isOfflinePinned,
  isOfflinePendingSync,
  isOfflineFailed,
  isPinning,
  canShare,
  canManageStructure,
  tagEditorOpen,
}: DriveListRowProps) {
  const {
    labels,
    pickerChrome,
    selectionMode,
    isTouch,
    endColumn,
    offlineEnabled,
    rowTagEditor,
    onSelect,
    onOpen,
    onLongPress,
  } = shared;
  const isFolder = f.kind === "folder";
  const dropZone = isFolder ? shared.folderDropZoneProps(folderPath) : ({} as FolderDropZoneProps);
  const dragHandlers = shared.itemDragHandlers(f.id);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStart = () => {
    pressTimer.current = setTimeout(() => onLongPress(f.id), 450);
  };
  const longPressCancel = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  return (
    <tr
      data-list-item-id={f.id}
      data-list-item-focus=""
      tabIndex={tabbable ? 0 : -1}
      aria-selected={isSelected}
      data-selection-mode={selectionMode ? "true" : "false"}
      aria-disabled={isDisabled || undefined}
      onClick={isDisabled ? undefined : (e) => onSelect(f.id, e)}
      onDoubleClick={selectionMode ? undefined : () => onOpen(f)}
      onTouchStart={pickerChrome ? undefined : longPressStart}
      onTouchEnd={pickerChrome ? undefined : longPressCancel}
      onTouchMove={pickerChrome ? undefined : longPressCancel}
      onContextMenu={
        pickerChrome
          ? undefined
          : (e) => {
              if (!isTouch) {
                e.preventDefault();
                onLongPress(f.id);
              }
            }
      }
      draggable={!pickerChrome && !isTouch}
      onDragStart={pickerChrome ? undefined : dragHandlers.onDragStart}
      onDragEnd={pickerChrome ? undefined : dragHandlers.onDragEnd}
      className={cn(
        "drive-list-row list-table__row group",
        isDragging && "drive-list-row--dragging",
        isFolder && isDropTarget && "drive-list-row--drop-target",
        isSelected && "drive-list-row--selected",
        isActive && !isSelected && "drive-list-row--active",
        isDisabled && "drive-list-row--disabled",
      )}
    >
      <td
        className="drive-list-col-name py-2 min-w-0"
        {...(isFolder && !pickerChrome ? dropZone : {})}
      >
        <div className="drive-list-row__name flex items-center gap-2.5 min-w-0">
          <DriveFileAvatar file={f} size="sm" />
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="min-w-0 truncate font-medium">{f.title}</span>
            <DriveShareIndicators file={f} labels={labels} />
            <DriveUploadStatus file={f} />
            {isStarred ? (
              <Star className="size-3 shrink-0 drive-list-folder-icon" fill="currentColor" />
            ) : null}
            {!offlineEnabled ? (
              <DriveOfflineBadge
                pinned={isOfflinePinned}
                pending={isOfflinePendingSync}
                labels={shared.offlineBadgeLabels}
              />
            ) : null}
          </div>
        </div>
      </td>
      {shared.showTagsColumn ? (
        <td className="drive-list-col-tags py-2 min-w-0">
          <DriveRowTags
            tags={f.tags}
            labels={shared.rowTagsLabels}
            editor={
              rowTagEditor && !f.upload && rowTagEditor.canEdit(f)
                ? {
                    onAdd: (tag) => rowTagEditor.onAdd(f, tag),
                    onRemove: (tag) => rowTagEditor.onRemove(f, tag),
                    suggestions: rowTagEditor.suggestions,
                    open: tagEditorOpen,
                    onOpenChange: (open) =>
                      shared.setTagEditorId((current) =>
                        open ? f.id : current === f.id ? null : current,
                      ),
                  }
                : undefined
            }
          />
        </td>
      ) : null}
      {shared.slotColumn ? (
        <td className="drive-list-col-offline py-2" onClick={(event) => event.stopPropagation()}>
          <DriveFileOfflinePinCell
            file={f}
            labels={labels}
            offlineEnabled={offlineEnabled}
            isOfflineAvailable={isOfflineAvailable}
            isOfflinePendingSync={isOfflinePendingSync}
            isOfflineFailed={isOfflineFailed}
            isPinning={isPinning}
            canPinOffline={shared.canPinOffline}
            onMakeOfflineAvailable={shared.onMakeOfflineAvailable}
          />
        </td>
      ) : null}
      {shared.showLocationColumn ? (
        <td className="drive-list-col-location py-2 list-table__muted min-w-0">
          <DriveLocationLabel file={f} />
        </td>
      ) : null}
      <td
        className={cn(
          "drive-list-col-modified py-2 tabular-nums list-table__muted whitespace-nowrap",
          endColumn === "modified" && "text-right",
        )}
      >
        {formatDriveModified(f)}
      </td>
      {shared.showKindColumn ? (
        <td
          className={cn(
            "drive-list-col-kind py-2 list-table__muted",
            endColumn === "kind" && "text-right",
          )}
        >
          {DRIVE_KIND_LABEL[f.kind]}
        </td>
      ) : null}
      {shared.showSizeColumn ? (
        <td className="drive-list-col-size py-2 text-right tabular-nums list-table__muted">
          {f.size}
        </td>
      ) : null}
      {pickerChrome ? null : (
        <td className="drive-list-col-actions py-2" onClick={(event) => event.stopPropagation()}>
          <div className="flex justify-end">
            <DriveFileItemActions
              labels={labels}
              file={f}
              isStarred={isStarred}
              inTrash={shared.inTrash}
              canOpen={!selectionMode}
              onOpen={() => onOpen(f)}
              onDownload={shared.onDownload}
              onStar={() => shared.onStar(f.id)}
              onRename={() => shared.onRename(f)}
              onMove={() => shared.onMove(f)}
              onDelete={() => shared.onTrash(f)}
              canShare={canShare}
              canManageStructure={canManageStructure}
              onShare={shared.onShare ? () => shared.onShare?.(f) : undefined}
              extraActions={shared.extraFileActions?.(f)}
              disabled={isPinning}
            />
          </div>
        </td>
      )}
    </tr>
  );
});
