import { useId, useState, type ReactNode } from "react";
import { Copy, Globe2, RefreshCw } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { buttonVariants } from "@/button/src/button";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Switch } from "@/ui/switch";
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
import { ShareDialogInput } from "@/share-ui/share-dialog-input";
import "@/share-ui/share-ui.css";
import { publicFeedLabels } from "@/calendar-core/src/calendar-public-feed-labels";

/** Copy for one use of the public feed section; shared words live in {@link publicFeedLabels}. */
export type PublicFeedSectionLabels = {
  enabledHint: string;
  disabledHint: string;
  turnOn: string;
  turnOff: string;
  busyOnlyHint: string;
  busyOnlyTurnOn: string;
  busyOnlyTurnOff: string;
};

export type PublicFeedSectionProps = {
  labels: PublicFeedSectionLabels;
  /** The feed address while published, else null. */
  url: string | null;
  busyOnly: boolean;
  pending?: boolean;
  disabled?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onBusyOnlyChange: (busyOnly: boolean) => void;
  onCopy: () => void;
  /** Shows the regenerate icon button (asks first) when given. */
  onRegenerate?: () => void;
};

type Confirm = "stop" | "regenerate" | null;

/**
 * "Public feed" in Edit calendar and Edit availability: one switch, the read-only address with copy
 * (and regenerate where the feed supports it), and a "Busy only" switch. Stopping and regenerating
 * end the old address at once, so both ask first.
 */
export function PublicFeedSection({
  labels,
  url,
  busyOnly,
  pending = false,
  disabled = false,
  onEnabledChange,
  onBusyOnlyChange,
  onCopy,
  onRegenerate,
}: PublicFeedSectionProps) {
  const enabled = url !== null;
  const locked = disabled || pending;
  const [confirm, setConfirm] = useState<Confirm>(null);
  const switchId = useId();
  const busyOnlyId = useId();

  return (
    <>
      <FieldLabelRow
        layout="inline"
        section
        icon={<Globe2 aria-hidden />}
        label={publicFeedLabels.title}
        htmlFor={switchId}
        description={enabled ? labels.enabledHint : labels.disabledHint}
        below={
          enabled ? (
            <div className="share-dialog__link-row">
              <ShareDialogInput
                type="text"
                value={url}
                readOnly
                aria-label={publicFeedLabels.address}
              />
              <IconButton
                label={publicFeedLabels.copy}
                icon={<Copy aria-hidden />}
                variant="outline"
                onClick={onCopy}
              />
              {onRegenerate ? (
                <IconButton
                  label={publicFeedLabels.regenerate}
                  icon={<RefreshCw aria-hidden />}
                  variant="outline"
                  disabled={locked}
                  onClick={() => setConfirm("regenerate")}
                />
              ) : null}
            </div>
          ) : null
        }
      >
        <Switch
          id={switchId}
          tooltip={enabled ? labels.turnOff : labels.turnOn}
          checked={enabled}
          disabled={locked}
          onCheckedChange={(next) => {
            if (!next && enabled) setConfirm("stop");
            else onEnabledChange(next);
          }}
        />
      </FieldLabelRow>

      {enabled ? (
        <FieldLabelRow
          layout="inline"
          label={publicFeedLabels.busyOnly}
          htmlFor={busyOnlyId}
          description={labels.busyOnlyHint}
        >
          <Switch
            id={busyOnlyId}
            tooltip={busyOnly ? labels.busyOnlyTurnOff : labels.busyOnlyTurnOn}
            checked={busyOnly}
            disabled={locked}
            onCheckedChange={onBusyOnlyChange}
          />
        </FieldLabelRow>
      ) : null}

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => !pending && !open && setConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "regenerate"
                ? publicFeedLabels.regenerateTitle
                : publicFeedLabels.stopTitle}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "regenerate"
                ? publicFeedLabels.regenerateDescription
                : publicFeedLabels.stopDescription}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{publicFeedLabels.cancel}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                const action = confirm;
                setConfirm(null);
                if (action === "regenerate") onRegenerate?.();
                else onEnabledChange(false);
              }}
            >
              {confirm === "regenerate"
                ? publicFeedLabels.regenerate
                : publicFeedLabels.stopConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The section's frame while the feed is loading or failed: same row, a status in place of the switch. */
export function PublicFeedSectionStatus({
  description,
  children,
}: {
  description: string;
  children: ReactNode;
}) {
  return (
    <FieldLabelRow
      layout="inline"
      section
      icon={<Globe2 aria-hidden />}
      label={publicFeedLabels.title}
      description={description}
    >
      {children}
    </FieldLabelRow>
  );
}
