import { useState } from "react";
import { Mail } from "lucide-react";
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
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { TIMEZONES } from "@/admin-core/src/admin-workspace-utils";
import { FeatureRow } from "@/admin-core/src/admin-workspace-widgets";
import { useAdminSettingsEditor } from "@/admin-core/src/use-admin-settings-autosave";
import type { AdminControllerState } from "@/admin-core/src/use-admin-controller";

export type AdminCalendarPaneProps = {
  controller: AdminControllerState;
};

export function AdminCalendarPane({ controller }: AdminCalendarPaneProps) {
  const form = controller.settingsForm;
  const { choose, type } = useAdminSettingsEditor();
  const [confirmOffOpen, setConfirmOffOpen] = useState(false);
  return (
    <>
      <WorkspacePageSection>
        <FieldLabelRow
          layout="inline"
          label="Default time zone"
          description="For calendars that do not set their own."
          htmlFor="admin-calendar-timezone"
        >
          <Select value={form.timezone} onValueChange={(value) => choose({ timezone: value })}>
            <CollectionGhostSelectTrigger id="admin-calendar-timezone" label={<SelectValue />} />
            <SelectContent align="end" className="max-h-72">
              {TIMEZONES.map((timezone) => (
                <SelectItem key={timezone} value={timezone}>
                  {timezone}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldLabelRow>
      </WorkspacePageSection>

      <WorkspacePageSection title="Invitations" icon={<Mail aria-hidden />}>
        <FeatureRow
          label="Invite people outside this server"
          desc="Updates and replies always send."
          value={form.imipExternalEnabled}
          onChange={(next) =>
            next ? choose({ imipExternalEnabled: true }) : setConfirmOffOpen(true)
          }
        />
        {form.imipExternalEnabled ? (
          <>
            <FieldLabelRow
              layout="inline"
              label="Per hour"
              description="Per person."
              htmlFor="admin-email-delivery-imip-hourly-limit"
            >
              <Input
                id="admin-email-delivery-imip-hourly-limit"
                type="number"
                min={1}
                className="admin-number-input"
                value={form.imipHourlyLimit}
                onChange={(event) => type({ imipHourlyLimit: event.target.value })}
              />
            </FieldLabelRow>
            <FieldLabelRow
              layout="inline"
              label="Per day"
              description="Per person."
              htmlFor="admin-email-delivery-imip-daily-limit"
            >
              <Input
                id="admin-email-delivery-imip-daily-limit"
                type="number"
                min={1}
                className="admin-number-input"
                value={form.imipDailyLimit}
                onChange={(event) => type({ imipDailyLimit: event.target.value })}
              />
            </FieldLabelRow>
          </>
        ) : null}
      </WorkspacePageSection>
      <AlertDialog open={confirmOffOpen} onOpenChange={setConfirmOffOpen}>
        <AlertDialogContent className="admin-dialog-surface">
          <AlertDialogHeader>
            <AlertDialogTitle>Stop inviting people outside this server?</AlertDialogTitle>
            <AlertDialogDescription>
              Invitations to outside addresses are no longer emailed. Updates and replies to
              invitations you already sent still go out.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                variant="outline"
                severity="danger"
                onClick={() => {
                  setConfirmOffOpen(false);
                  choose({ imipExternalEnabled: false });
                }}
              >
                Turn off
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
