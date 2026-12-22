import {
  DestinationPickerNewFolderButton,
  DestinationPickerNewFolderRow,
} from "@/destination-picker/src/destination-picker-new-folder";
import type { DrivePickerNewFolderControl } from "@/drive-core/src/drive-picker-new-folder-utils";
import type { DriveUILabels } from "@/drive-core/src/drive-labels";

/** The folder being named, as a row above the listing (the shared picker row, Drive's labels). */
export function DrivePickerNewFolderRow({
  labels,
  ...props
}: {
  labels: Pick<DriveUILabels, "pickerNewFolderNameLabel">;
  value: string;
  error: string | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return <DestinationPickerNewFolderRow nameLabel={labels.pickerNewFolderNameLabel} {...props} />;
}

/** *New folder* for a dialog footer, left of Cancel; reads the picker's control. */
export function DrivePickerNewFolderButton({
  labels,
  control,
}: {
  labels: Pick<DriveUILabels, "pickerNewFolder">;
  control: DrivePickerNewFolderControl | null;
}) {
  return <DestinationPickerNewFolderButton label={labels.pickerNewFolder} control={control} />;
}
