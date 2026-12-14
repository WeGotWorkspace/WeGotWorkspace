import type { CalendarAvailabilityPublicLinkOperations } from "@/lib/api/wgw/calendar-availability-public-link";
import { CalendarAvailabilityLinkSection } from "@/calendar-core/src/calendar-availability-link-section";
import { calendarAvailabilityLinkLabels as labels } from "@/calendar-core/src/calendar-availability-link-labels";
import { useAvailabilityPublicLink } from "@/calendar-core/src/use-availability-public-link";
import { publicFeedLabels } from "@/calendar-core/src/calendar-public-feed-labels";
import { CollectionDialogActions } from "@/share-ui/collection-dialog-actions";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import "./calendar-availability-dialog.css";

export type CalendarAvailabilityDialogProps = {
  open: boolean;
  onClose: () => void;
  /** Stories and tests; the app uses the live REST resource (mock without an API). */
  publicLinkOperations?: CalendarAvailabilityPublicLinkOperations;
};

/**
 * "Edit availability", opened from the pencil on the user's own row under Team availability
 * (#2404 revision 2026-12-12). Same pattern as a calendar's edit dialog: the Publish-style public
 * link section saves at once, so the footer is Done alone. The own row exists only while "Share my
 * availability" is on, which the link needs.
 */
export function CalendarAvailabilityDialog({
  open,
  onClose,
  publicLinkOperations,
}: CalendarAvailabilityDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="calendar-dialog-surface calendar-availability-dialog"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{labels.dialogTitle}</DialogTitle>
        </DialogHeader>
        {/* Mounted only while open: the link is read fresh each time the dialog opens. */}
        {open ? <AvailabilityDialogBody operations={publicLinkOperations} /> : null}
        <DialogFooter>
          <CollectionDialogActions
            doneOnly
            doneLabel={labels.done}
            cancelLabel={publicFeedLabels.cancel}
            submitLabel={labels.done}
            canSubmit={false}
            onClose={onClose}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AvailabilityDialogBody({
  operations,
}: {
  operations?: CalendarAvailabilityPublicLinkOperations;
}) {
  const controller = useAvailabilityPublicLink(operations);
  return (
    <div className="calendar-availability-dialog__body">
      <CalendarAvailabilityLinkSection controller={controller} />
    </div>
  );
}
