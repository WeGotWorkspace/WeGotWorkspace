import type { ReactNode } from "react";
import type { DestinationPickerColumn } from "@/destination-picker/src/destination-picker-list";
import type { DriveUILabels } from "@/drive-core/src/drive-labels";
import {
  DRIVE_KIND_LABEL,
  DRIVE_LIST_SORT_COLUMNS,
  formatDriveModified,
  type DriveListSort,
  type DriveListSortKey,
} from "@/drive-core/src/drive-list-sort";
import type { DriveFile } from "@/lib/files/drive-models";
import { listSortAria } from "@/lib/list-sort";
import { SortableColumnHeader } from "@/ui/sortable-column-header";

/**
 * The Name head and the columns after it in Drive's folder picker: Last modified, and Kind and
 * Size when picking a file. Heads sort a folder's contents; the drive roots keep their order.
 */
export function drivePickerListColumns({
  labels,
  sortable,
  sort,
  onSort,
  fileSelect,
}: {
  labels: Pick<
    DriveUILabels,
    "listColumnName" | "listColumnLastModified" | "listColumnKind" | "listColumnSize"
  >;
  sortable: boolean;
  sort: DriveListSort;
  onSort: (key: DriveListSortKey) => void;
  fileSelect: boolean;
}): {
  nameHead: ReactNode;
  nameAriaSort: ReturnType<typeof listSortAria> | undefined;
  columns: DestinationPickerColumn<DriveFile>[];
} {
  const head = (key: DriveListSortKey, label: string, end = false) =>
    sortable ? (
      <SortableColumnHeader
        label={label}
        sortKey={key}
        sort={sort}
        onSort={onSort}
        firstDirection={DRIVE_LIST_SORT_COLUMNS[key]}
        align={end ? "end" : "start"}
      />
    ) : (
      label
    );
  const ariaSort = (key: DriveListSortKey) => (sortable ? listSortAria(sort, key) : undefined);
  const modified: DestinationPickerColumn<DriveFile> = {
    key: "modified",
    head: head("modified", labels.listColumnLastModified, !fileSelect),
    ariaSort: ariaSort("modified"),
    align: fileSelect ? "start" : "end",
    width: "9rem",
    cell: (file) => formatDriveModified(file),
  };
  const fileColumns: DestinationPickerColumn<DriveFile>[] = [
    {
      key: "kind",
      head: head("kind", labels.listColumnKind),
      ariaSort: ariaSort("kind"),
      width: "6.5rem",
      cell: (file) => DRIVE_KIND_LABEL[file.kind],
    },
    {
      key: "size",
      head: head("size", labels.listColumnSize, true),
      ariaSort: ariaSort("size"),
      align: "end",
      width: "6rem",
      cell: (file) => file.size,
    },
  ];
  return {
    nameHead: head("name", labels.listColumnName),
    nameAriaSort: ariaSort("name"),
    columns: fileSelect ? [modified, ...fileColumns] : [modified],
  };
}
