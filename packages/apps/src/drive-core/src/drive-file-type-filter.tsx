import { File, FileImage, FileSpreadsheet, FileText, FileType } from "lucide-react";
import type { DriveUILabels } from "@/drive-core/src/drive-labels";
import type { FileTypeGroup } from "@/lib/files/file-type-groups";

/** The filter row's name for a file type group. */
export function driveFileTypeLabel(group: FileTypeGroup, labels: DriveUILabels): string {
  switch (group) {
    case "documents":
      return labels.fileTypeDocuments;
    case "spreadsheets":
      return labels.fileTypeSpreadsheets;
    case "pdfs":
      return labels.fileTypePdfs;
    case "images":
      return labels.fileTypeImages;
    case "other":
      return labels.fileTypeOther;
  }
}

/** The filter row's icon for a file type group. */
export function FileTypeGroupIcon({ group }: { group: FileTypeGroup }) {
  const Icon = {
    documents: FileText,
    spreadsheets: FileSpreadsheet,
    pdfs: FileType,
    images: FileImage,
    other: File,
  }[group];
  return <Icon aria-hidden />;
}
