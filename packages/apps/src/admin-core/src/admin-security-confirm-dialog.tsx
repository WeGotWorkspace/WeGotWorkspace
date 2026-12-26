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
import { buttonVariants } from "@/button/src/button";
import { AdminSecurityPeople } from "@/admin-core/src/admin-security-people";
import { securityLabels as labels } from "@/admin-core/src/admin-security-labels";
import { formatDayMonth } from "@/lib/datetime/format-day-month";
import type { SecurityPolicyConfirm } from "@/admin-core/src/use-admin-security-policy";

function title(confirm: SecurityPolicyConfirm): string {
  if (confirm.kind === "two_factor") {
    return labels.confirmTwoFactorTitle(confirm.values.twoFactor ?? "everyone");
  }
  return confirm.kind === "app_passwords"
    ? labels.confirmAppPasswordsTitle
    : labels.confirmDavOffTitle;
}

function body(confirm: SecurityPolicyConfirm): string {
  const count = confirm.people.length;
  const day = formatDayMonth(confirm.deadline);
  if (confirm.kind === "two_factor") return labels.confirmTwoFactorBody(count, day);
  if (confirm.kind === "app_passwords") return labels.confirmAppPasswordsBody(count, day);
  return labels.confirmDavOffBody(count);
}

/** Names everyone a stricter security policy affects before it is saved (#3049). */
export function AdminSecurityConfirmDialog({
  confirm,
  onApply,
  onCancel,
}: {
  confirm: SecurityPolicyConfirm | null;
  onApply: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open={confirm !== null} onOpenChange={(open) => (open ? null : onCancel())}>
      <AlertDialogContent className="admin-dialog-surface">
        {confirm ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{title(confirm)}</AlertDialogTitle>
              <AlertDialogDescription>{body(confirm)}</AlertDialogDescription>
            </AlertDialogHeader>
            <AdminSecurityPeople people={confirm.people} label="Affected people" />
            <AlertDialogFooter>
              <AlertDialogCancel>{labels.confirmCancel}</AlertDialogCancel>
              <AlertDialogAction
                className={buttonVariants({
                  variant: confirm.kind === "dav_off" ? "destructive" : "primary",
                })}
                onClick={onApply}
              >
                {labels.confirmApply}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}
