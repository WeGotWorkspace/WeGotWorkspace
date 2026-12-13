import { useId, useState } from "react";
import { Copy, Globe2, RefreshCw } from "lucide-react";
import { Button, buttonVariants } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { LoadingSpinner } from "@/loading-spinner/src/loading-spinner";
import { calendarAvailabilityLinkLabels as labels } from "@/calendar-core/src/calendar-availability-link-labels";
import type { AvailabilityPublicLinkController } from "@/calendar-core/src/use-availability-public-link";
import { ShareDialogInput } from "@/share-ui/share-dialog-input";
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
import { FieldLabelRow } from "@/ui/field-label-row";
import { Switch } from "@/ui/switch";
import "@/share-ui/share-ui.css";

type Confirm = "turn-off" | "new-link" | null;

/**
 * The public availability link (#2406) in the "Edit availability" dialog, built like a calendar's
 * Publish section: a switch, the read-only address with copy and regenerate icon buttons, and a "Busy
 * only" switch (on by default; off follows the per-calendar detail choices). Turning off and a new
 * link both end the old address at once, so both ask first.
 */
export function CalendarAvailabilityLinkSection({
  controller,
}: {
  controller: AvailabilityPublicLinkController;
}) {
  const { phase, link, busy, setEnabled, setFollowDetails, regenerate, copy, retry } = controller;
  const switchId = useId();
  const busyOnlyId = useId();
  const [confirm, setConfirm] = useState<Confirm>(null);

  if (phase === "loading") {
    return (
      <FieldLabelRow
        layout="inline"
        section
        icon={<Globe2 aria-hidden />}
        label={labels.publicLink}
        description={labels.publicLinkHint}
      >
        <span
          className="calendar-availability-link__pending"
          role="status"
          aria-label={labels.loading}
        >
          <LoadingSpinner size="sm" />
        </span>
      </FieldLabelRow>
    );
  }
  if (phase !== "ready" || !link) {
    return (
      <FieldLabelRow
        layout="inline"
        section
        icon={<Globe2 aria-hidden />}
        label={labels.publicLink}
        description={phase === "offline" ? labels.publicLinkOffline : labels.publicLinkLoadError}
      >
        <span role={phase === "error" ? "alert" : "status"}>
          <Button type="button" variant="outline" size="sm" label={labels.retry} onClick={retry} />
        </span>
      </FieldLabelRow>
    );
  }

  const enabled = link.enabled;
  const busyOnly = !link.followDetails;
  return (
    <>
      <FieldLabelRow
        layout="inline"
        section
        icon={<Globe2 aria-hidden />}
        label={labels.publicLink}
        description={enabled ? labels.publicLinkHint : labels.publicLinkOffHint}
        htmlFor={switchId}
        below={
          enabled && link.httpsUrl ? (
            <div className="share-dialog__link-row">
              <ShareDialogInput
                type="text"
                value={link.httpsUrl}
                readOnly
                aria-label={labels.publicLinkAddress}
              />
              <IconButton
                label={labels.publicLinkCopy}
                icon={<Copy aria-hidden />}
                variant="outline"
                onClick={() => void copy()}
              />
              <IconButton
                label={labels.publicLinkNew}
                icon={<RefreshCw aria-hidden />}
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm("new-link")}
              />
            </div>
          ) : null
        }
      >
        <Switch
          id={switchId}
          tooltip={enabled ? labels.publicLinkTurnOff : labels.publicLinkTurnOn}
          checked={enabled}
          disabled={busy}
          onCheckedChange={(next) => {
            if (!next && enabled) setConfirm("turn-off");
            else void setEnabled(next);
          }}
        />
      </FieldLabelRow>

      {enabled ? (
        <FieldLabelRow
          layout="inline"
          label={labels.busyOnly}
          htmlFor={busyOnlyId}
          description={labels.busyOnlyHint}
        >
          <Switch
            id={busyOnlyId}
            tooltip={busyOnly ? labels.busyOnlyTurnOff : labels.busyOnlyTurnOn}
            checked={busyOnly}
            disabled={busy}
            onCheckedChange={(next) => void setFollowDetails(!next)}
          />
        </FieldLabelRow>
      ) : null}

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => !busy && !open && setConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "new-link" ? labels.newLinkTitle : labels.turnOffTitle}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "new-link" ? labels.newLinkDescription : labels.turnOffDescription}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{labels.cancel}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                const action = confirm;
                setConfirm(null);
                void (action === "new-link" ? regenerate() : setEnabled(false));
              }}
            >
              {confirm === "new-link" ? labels.newLinkConfirm : labels.turnOffConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
