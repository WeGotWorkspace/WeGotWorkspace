import { Button } from "@/button/src/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** "Delete “Kwartalen”?" — from the sheet list (Delete key) and the sheet dialog. */
export function SheetsDeleteSheetDialog({
  sheetName,
  onCancel,
  onConfirm,
  labels = sheetsLabels,
}: {
  /** The sheet to delete; undefined keeps the dialog closed. */
  sheetName: string | undefined;
  onCancel: () => void;
  onConfirm: () => void;
  labels?: SheetsLabels;
}) {
  return (
    <AlertDialog open={sheetName !== undefined} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{sheetName ? labels.deleteSheetTitle(sheetName) : ""}</AlertDialogTitle>
          <AlertDialogDescription>{labels.deleteSheetDescription}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant="ghost"
              severity="danger"
              className="sheets-danger-wash"
              label={labels.deleteSheetConfirm}
              onClick={onConfirm}
            />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
