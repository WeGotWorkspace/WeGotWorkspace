import { DriveImagePickerDialog } from "@/drive-core/src/drive-image-picker-dialog";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DocsHomeGroupRoot } from "@/docs-core/src/docs-home-drives";
import { docsLabels } from "@/docs-core/src/docs-labels";

export type DocsImagePickerDialogProps = {
  open: boolean;
  operations?: DriveAPIOperations;
  currentUsername: string;
  /** The Team drives; left out, the dialog loads them while open. */
  groupRoots?: readonly DocsHomeGroupRoot[];
  onClose: () => void;
  onSelectFile: (file: DriveFile) => void;
  onUploadFiles: (files: File[]) => void;
};

const DOCS_IMAGE_PICKER_LABELS = {
  title: docsLabels.insertImageTitle,
  description: docsLabels.insertImageChooserDescription,
  upload: docsLabels.insertImageUpload,
  personalDrive: docsLabels.homeMyDrive,
};

/** Docs' "Insert image": the shared Drive image picker in Docs words and chrome. */
export function DocsImagePickerDialog(props: DocsImagePickerDialogProps) {
  return (
    <DriveImagePickerDialog
      {...props}
      labels={DOCS_IMAGE_PICKER_LABELS}
      dialogSurfaceClassName="docs-dialog-surface"
      listingTheme="docs"
    />
  );
}
