import { useMemo } from "react";
import {
  CircleCheck,
  CirclePause,
  FolderInput,
  HardDrive,
  RotateCcw,
  ShieldAlert,
  X,
} from "lucide-react";
import { useShowAdminApp } from "@/app-switch-button/src/use-show-admin-app";
import { Button } from "@/button/src/button";
import { Callout } from "@/callout/src/callout";
import { CollectionState } from "@/collection-state/src/collection-state";
import { DriveFileAvatar } from "@/drive-core/src/drive-file-avatar";
import {
  DriveFileItemActionsMenu,
  segmentDriveFileMenu,
  type DriveFileMenuAction,
} from "@/drive-core/src/drive-file-actions";
import { driveFolderIcon, useProjectFolders } from "@/drive-core/src/drive-project-folder";
import { driveLabels } from "@/drive-core/src/drive-labels";
import type { DriveFile } from "@/lib/files/drive-models";
import {
  canChooseDriveUploadFolder,
  driveUploadIssueLabels as issueLabels,
  driveUploadReasonDetail,
} from "@/drive-core/src/drive-upload-issue-labels";
import type { DriveUploadRowState } from "@/drive-core/src/drive-upload-row-state";
import {
  driveUploadRowStateFor,
  useDriveUploadQueueContext,
  type DriveUploadQueueModel,
} from "@/drive-core/src/drive-upload-queue";
import { useListSort } from "@/hooks/use-list-sort";
import {
  compareListNumber,
  compareListText,
  listSortAria,
  type ListSort,
  type ListSortDirection,
} from "@/lib/list-sort";
import { Tag, type TagTone } from "@/tag/src/tag";
import { SortableColumnHeader } from "@/ui/sortable-column-header";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { cn } from "@/lib/utils";
import "@/ui/list-table.css";
import "@/drive-core/src/drive-browser.css";
import "@/drive-core/src/drive-uploads.css";

type DriveUploadsPaneProps = {
  /** Upload files of the view (see `driveFilesFromUploadQueue`), search applied. */
  files: DriveFile[];
  searchActive: boolean;
  onOpenFolder: (uiPath: string) => void;
};

type UploadsSortKey = "name" | "location" | "status" | "size";

const UPLOADS_SORT_COLUMNS: Readonly<Record<UploadsSortKey, ListSortDirection>> = {
  name: "asc",
  location: "asc",
  status: "asc",
  size: "desc",
};

/** Status order, first click: what needs a person first, then what is moving, then waiting. */
const STATUS_RANK: Record<DriveUploadRowState["kind"], number> = {
  failed: 0,
  waitingForAnswer: 1,
  uploading: 2,
  assembling: 3,
  waitingServerFull: 4,
  waitingOffline: 5,
  waiting: 6,
};

/** The folder the Location column shows: the last segment of the breadcrumb. */
function folderName(file: DriveFile): string {
  return file.location?.split(" / ").pop() ?? "";
}

function sortUploadFiles(
  files: DriveFile[],
  model: DriveUploadQueueModel,
  sort: ListSort<UploadsSortKey>,
): DriveFile[] {
  const rank = (file: DriveFile) =>
    file.upload ? STATUS_RANK[driveUploadRowStateFor(file.upload, model).kind] : 99;
  const sign = sort.direction === "asc" ? 1 : -1;
  return [...files].sort((a, b) => {
    let result = 0;
    if (sort.key === "name") result = sign * compareListText(a.title, b.title);
    else if (sort.key === "location") result = sign * compareListText(folderName(a), folderName(b));
    else if (sort.key === "status") result = sign * (rank(a) - rank(b));
    else result = compareListNumber(a.sizeBytes, b.sizeBytes, sort.direction);
    return result || compareListText(a.title, b.title);
  });
}

/**
 * The Uploads view: every queued, uploading, and failed file across folders,
 * with its target folder, progress, status, and *Retry* / *Remove*. When the
 * queue empties while the view is open, it says so. Each row links to its own
 * folder; there is no single "last folder", since batches go to many folders.
 * A queue paused on a full server says so on top, with *Retry* (#1522).
 */
export function DriveUploadsPane({ files, searchActive, onOpenFolder }: DriveUploadsPaneProps) {
  const model = useDriveUploadQueueContext();
  // One check for the whole list; only administrators get the way to Admin.
  const showAdmin = useShowAdminApp();
  const { sort, toggleSort } = useListSort<UploadsSortKey>({
    columns: UPLOADS_SORT_COLUMNS,
    defaultSort: { key: "status", direction: "asc" },
  });
  const sortedFiles = useMemo(
    () => (model ? sortUploadFiles(files, model, sort) : files),
    [files, model, sort],
  );

  // No model yet means the first queue read is still pending, not an empty queue.
  if (!model) return null;

  if (model.snapshot.items.length === 0) {
    return (
      <CollectionState icon={<CircleCheck className="size-12" />}>
        <p>{driveLabels.uploadsAllDone}</p>
      </CollectionState>
    );
  }

  const paused = model.snapshot.state === "paused_server_full";
  return (
    <section className="drive-uploads" aria-labelledby="drive-uploads-summary">
      {paused ? (
        <Callout
          className="drive-uploads__paused"
          severity="warning"
          icon={<CirclePause className="callout__icon" aria-hidden />}
          title={issueLabels.serverFullTitle}
          message={issueLabels.serverFullMessage}
          action={
            model.resume ? (
              <Button variant="secondary" size="sm" onClick={model.resume}>
                <RotateCcw className="size-4" aria-hidden="true" />
                {issueLabels.serverFullRetry}
              </Button>
            ) : null
          }
        />
      ) : null}
      <div className="drive-uploads__header">
        <div id="drive-uploads-summary" className="drive-uploads__counts">
          <Tag label={driveLabels.uploadsCount(model.snapshot.items.length)} />
          {model.failedCount > 0 ? (
            <Tag label={driveLabels.uploadsFailedCount(model.failedCount)} />
          ) : null}
        </div>
        {model.retryableCount > 0 && model.retryAllFailed ? (
          <Button variant="secondary" size="sm" onClick={model.retryAllFailed}>
            {driveLabels.uploadRetryAll}
          </Button>
        ) : null}
      </div>
      {files.length === 0 && searchActive ? (
        <CollectionState>{driveLabels.uploadsNoMatch}</CollectionState>
      ) : (
        <div className="drive-list-view">
          <table className="drive-list-table list-table" aria-labelledby="drive-uploads-summary">
            <thead className="list-head-bar">
              <tr className="drive-list-head">
                {(
                  [
                    ["name", "drive-list-col-name", driveLabels.listColumnName],
                    ["location", "drive-list-col-location", driveLabels.listColumnLocation],
                    ["status", "drive-uploads-col-status", driveLabels.uploadsColumnStatus],
                  ] as const
                ).map(([key, className, label]) => (
                  <th
                    key={key}
                    className={cn(className, "list-table__head-cell")}
                    aria-sort={listSortAria(sort, key)}
                  >
                    <SortableColumnHeader
                      label={label}
                      sortKey={key}
                      sort={sort}
                      onSort={toggleSort}
                      firstDirection={UPLOADS_SORT_COLUMNS[key]}
                    />
                  </th>
                ))}
                <th
                  className="drive-list-col-size list-table__head-cell list-table__cell--end"
                  aria-sort={listSortAria(sort, "size")}
                >
                  <SortableColumnHeader
                    label={driveLabels.listColumnSize}
                    sortKey="size"
                    sort={sort}
                    onSort={toggleSort}
                    firstDirection={UPLOADS_SORT_COLUMNS.size}
                    align="end"
                  />
                </th>
                <th className="drive-list-col-actions list-table__head-cell list-table__cell--end">
                  {driveLabels.listColumnActions}
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedFiles.map((file) => (
                <DriveUploadsRow
                  key={file.id}
                  file={file}
                  model={model}
                  showAdmin={showAdmin}
                  onOpenFolder={onOpenFolder}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DriveUploadsRow({
  file,
  model,
  showAdmin,
  onOpenFolder,
}: {
  file: DriveFile;
  showAdmin: boolean;
  model: DriveUploadQueueModel;
  onOpenFolder: (uiPath: string) => void;
}) {
  if (!file.upload) return null;
  const itemId = file.upload.id;
  const state = driveUploadRowStateFor(file.upload, model);
  const reasonDetail = state.kind === "failed" ? driveUploadReasonDetail(state.reason) : null;
  const withPercent = (kind: "uploading" | "assembling") =>
    `${driveLabels.uploadState[kind]} · ${driveLabels.uploadPercent(state.percent ?? 0)}`;
  const baseText =
    state.kind === "failed"
      ? (state.reasonText ?? driveLabels.uploadState.failed)
      : (state.kind === "uploading" || state.kind === "assembling") && state.percent !== null
        ? withPercent(state.kind)
        : driveLabels.uploadState[state.kind];
  // A file only held in this tab says so on the tag: reloading or going offline loses it.
  const statusText = state.notOnDevice
    ? `${baseText} · ${driveLabels.uploadNotOnDevice}`
    : baseText;
  // The longer explanation sits in the tooltip, not on a second line; each sentence once.
  const detail = [
    state.statusText,
    state.kind === "failed" && state.addAgain ? driveLabels.uploadAddAgain : null,
    state.notOnDevice ? driveLabels.uploadNotOnDeviceDetail : null,
    reasonDetail,
  ]
    .filter((part): part is string => Boolean(part))
    .filter((part, index, all) => !all.slice(0, index).some((earlier) => earlier.includes(part)))
    .filter((part) => part !== statusText)
    .join(" ");
  const menuActions: DriveFileMenuAction[] = [];
  if (state.canRetry && model.retry) {
    menuActions.push({
      id: "retry",
      label: driveLabels.uploadRetry,
      icon: <RotateCcw />,
      onClick: () => model.retry?.(itemId),
    });
  }
  if (state.kind === "failed" && canChooseDriveUploadFolder(state.reason) && model.chooseFolder) {
    menuActions.push({
      id: "choose-folder",
      label: issueLabels.chooseFolder,
      icon: <FolderInput />,
      onClick: () => model.chooseFolder?.(itemId),
    });
  }
  if (state.canRemove && model.remove) {
    menuActions.push({
      id: "delete",
      label: driveLabels.uploadRemove,
      icon: <X />,
      severity: "danger",
      onClick: () => model.remove?.(itemId),
    });
  }
  if (state.kind === "failed" && state.reason === "insecure_context" && showAdmin) {
    menuActions.push({
      id: "open-admin",
      label: issueLabels.openAdmin,
      icon: <ShieldAlert />,
      onClick: () => window.location.assign("/admin"),
    });
  }
  return (
    <tr
      className={cn(
        "drive-list-row list-table__row drive-uploads__row",
        `drive-uploads__row--${state.kind}`,
      )}
    >
      <td className="drive-list-col-name py-2 min-w-0">
        <div className="drive-list-row__name flex items-center gap-2.5 min-w-0">
          <DriveFileAvatar file={file} size="sm" />
          <span className="min-w-0 truncate font-medium">{file.title}</span>
        </div>
      </td>
      <td className="drive-list-col-location py-2 list-table__muted min-w-0">
        {file.location ? (
          <button
            type="button"
            className="drive-uploads__folder"
            aria-label={driveLabels.uploadsTargetFolder(file.location)}
            onClick={() => onOpenFolder(file.parent)}
          >
            <UploadLocation file={file} />
          </button>
        ) : (
          <UploadLocation file={file} />
        )}
      </td>
      <td className="drive-uploads-col-status py-2">
        <DriveUploadStatusTag state={state} label={statusText} detail={detail} />
      </td>
      <td className="drive-list-col-size py-2 text-right tabular-nums list-table__muted">
        {file.size}
      </td>
      <td className="drive-list-col-actions py-2">
        <div className="flex justify-end">
          {menuActions.length > 0 ? (
            <DriveFileItemActionsMenu actions={segmentDriveFileMenu(menuActions)} />
          ) : null}
        </div>
      </td>
    </tr>
  );
}

/**
 * Where the file is going: just the folder it lands in, with the icon of where that
 * is (a drive, a Project, or a plain folder). Dash when this device does not know it.
 */
function UploadLocation({ file }: { file: DriveFile }) {
  const projectFolders = useProjectFolders();
  if (!file.location) return <>—</>;
  const parts = file.location.split(" / ");
  const Icon =
    parts.length === 1
      ? HardDrive
      : driveFolderIcon(projectFolders.isProjectFolderUiPath(file.parent));
  return (
    <span className="drive-location-label" title={file.location}>
      <Icon className="drive-location-label__icon" aria-hidden />
      <span className="drive-location-label__text">{parts[parts.length - 1]}</span>
    </span>
  );
}

const STATUS_TONE: Partial<Record<DriveUploadRowState["kind"], TagTone>> = {
  uploading: "pending",
  assembling: "pending",
  waitingForAnswer: "warning",
  failed: "danger",
};

/** The status as a tag (the one saving and saved use); the longer explanation is its tooltip. */
function DriveUploadStatusTag({
  state,
  label,
  detail,
}: {
  state: DriveUploadRowState;
  label: string;
  detail: string;
}) {
  const tag = (
    <span
      className="drive-uploads__status"
      // Focusable so keyboard users can reach the tooltip.
      tabIndex={detail ? 0 : undefined}
    >
      <Tag label={label} tone={STATUS_TONE[state.kind]} dot />
    </span>
  );
  if (!detail) return tag;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tag}</TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}
