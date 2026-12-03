import { DialogDangerButton } from "@/ui/dialog-danger-button";
import { useEffect, useId, useRef, useState } from "react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FieldLabelRow as FormField } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { Switch } from "@/ui/switch";
import { NO_AUTOFILL } from "@/ui/no-autofill";

/** Shown by the email field of a user: signing in with the address follows a change (#2508). */
export const EMAIL_SIGN_IN_HINT = "Signing in with this email follows the new address.";

type UserDialogPayload = { username: string; displayName: string; email: string; isAdmin: boolean };

type UserDialogProps = {
  open: boolean;
  title: string;
  initial?: { username: string; displayName: string; email: string; isAdmin: boolean };
  /** The signed-in admin edits their own account: the admin switch stays on. */
  isSelf?: boolean;
  /** The server's (or form's) reason the username is not usable, shown by the field. */
  usernameError?: string | null;
  /** The email address is in use by another account: shown by the field. */
  emailError?: string | null;
  /** The email was edited: the caller drops `emailError`. */
  onEmailEdit?: () => void;
  /** The username was edited: the caller drops `usernameError`. */
  onUsernameEdit?: () => void;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: UserDialogPayload) => void;
  onDelete?: () => void | Promise<void>;
};

function adminRoleHint(lockedOn: boolean): string {
  return lockedOn
    ? "You cannot remove your own organization admin role."
    : "Creates users and Teams, assigns people to Teams, and changes settings.";
}

export function UserDialog({
  open,
  title,
  initial,
  isSelf = false,
  usernameError,
  emailError,
  onEmailEdit,
  onUsernameEdit,
  onOpenChange,
  onSubmit,
  onDelete,
}: UserDialogProps) {
  const [username, setUsername] = useState(initial?.username ?? "");
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [isAdmin, setIsAdmin] = useState(initial?.isAdmin ?? false);
  const usernameId = useId();
  const usernameErrorId = useId();
  const displayNameId = useId();
  const emailId = useId();
  const emailMessageId = useId();
  const adminSwitchId = useId();
  const adminHintId = useId();
  const adminLockedOn = isSelf && (initial?.isAdmin ?? false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setConfirmDeleteOpen(false);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setUsername(initial?.username ?? "");
    setDisplayName(initial?.displayName ?? "");
    setEmail(initial?.email ?? "");
    setIsAdmin(initial?.isAdmin ?? false);
  }, [open, initial?.username, initial?.displayName, initial?.email, initial?.isAdmin]);

  const canDelete = Boolean(initial && onDelete);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="admin-dialog-surface">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {initial
                ? "Update display name and email. Username cannot be changed."
                : "Create a new user account."}
            </DialogDescription>
          </DialogHeader>
          <FormField
            layout="inline"
            fill
            label="Username"
            htmlFor={usernameId}
            readOnly={Boolean(initial)}
            description={
              usernameError ? (
                <span id={usernameErrorId} role="alert" className="text-destructive">
                  {usernameError}
                </span>
              ) : undefined
            }
          >
            <Input
              id={usernameId}
              value={username}
              readOnly={Boolean(initial)}
              aria-invalid={usernameError ? true : undefined}
              aria-describedby={usernameError ? usernameErrorId : undefined}
              onChange={(event) => {
                setUsername(event.currentTarget.value);
                onUsernameEdit?.();
              }}
              placeholder="jane.doe"
            />
          </FormField>
          <FormField layout="inline" fill label="Display name" htmlFor={displayNameId}>
            <Input
              id={displayNameId}
              value={displayName}
              onChange={(event) => setDisplayName(event.currentTarget.value)}
            />
          </FormField>
          <FormField
            layout="inline"
            fill
            label="Email"
            htmlFor={emailId}
            description={
              emailError ? (
                <span id={emailMessageId} role="alert" className="text-destructive">
                  {emailError}
                </span>
              ) : (
                <span id={emailMessageId}>{EMAIL_SIGN_IN_HINT}</span>
              )
            }
          >
            <Input
              id={emailId}
              type="email"
              value={email}
              aria-invalid={emailError ? true : undefined}
              aria-describedby={emailMessageId}
              onChange={(event) => {
                setEmail(event.currentTarget.value);
                onEmailEdit?.();
              }}
            />
          </FormField>
          <FormField
            layout="inline"
            label="Organization admin"
            htmlFor={adminSwitchId}
            description={<span id={adminHintId}>{adminRoleHint(adminLockedOn)}</span>}
          >
            <Switch
              id={adminSwitchId}
              checked={isAdmin}
              disabled={adminLockedOn}
              aria-describedby={adminHintId}
              onCheckedChange={(next) => setIsAdmin(next === true)}
            />
          </FormField>
          <DialogFooter
            start={
              canDelete ? (
                <DialogDangerButton
                  label="Delete user"
                  onClick={() => setConfirmDeleteOpen(true)}
                />
              ) : null
            }
          >
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => onSubmit({ username, displayName, email, isAdmin })}
              disabled={!username.trim() || !displayName.trim() || !email.trim()}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={confirmDeleteOpen}
        onOpenChange={(next) => {
          if (!next) setConfirmDeleteOpen(false);
        }}
      >
        <AlertDialogContent className="admin-dialog-surface">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete user?</AlertDialogTitle>
            <AlertDialogDescription>
              {initial
                ? `${initial.displayName} (@${initial.username}) will be permanently removed and unassigned from all teams.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline">Cancel</Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                variant="destructive"
                onClick={async (event) => {
                  event.preventDefault();
                  await onDelete?.();
                  setConfirmDeleteOpen(false);
                }}
              >
                Delete
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

type PasswordDialogProps = {
  open: boolean;
  user: { displayName: string } | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { password: string; confirmPassword: string }) => void;
};

export function PasswordDialog({ open, user, onOpenChange, onSubmit }: PasswordDialogProps) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const passwordId = useId();
  const confirmPasswordId = useId();
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setPassword("");
    setConfirmPassword("");
  }, [open, user?.displayName]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="admin-dialog-surface">
        <DialogHeader>
          <DialogTitle>Set password</DialogTitle>
          <DialogDescription>
            {user ? `Set a new password for ${user.displayName}.` : "Set a new password."}
          </DialogDescription>
        </DialogHeader>
        <FormField layout="inline" fill label="New password" htmlFor={passwordId}>
          <Input
            id={passwordId}
            variant="password"
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        </FormField>
        <FormField layout="inline" fill label="Confirm password" htmlFor={confirmPasswordId}>
          <Input
            id={confirmPasswordId}
            variant="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.currentTarget.value)}
          />
        </FormField>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => onSubmit({ password, confirmPassword })}
            disabled={!password || !confirmPassword}
          >
            Update password
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type GroupDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { name: string }) => void;
};

/** New team: a name, then Create. Members are added afterwards in Edit team. */
export function GroupDialog({ open, onOpenChange, onSubmit }: GroupDialogProps) {
  const [name, setName] = useState("");
  const nameId = useId();
  useEffect(() => {
    if (open) setName("");
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="admin-dialog-surface">
        <DialogHeader>
          <DialogTitle>New team</DialogTitle>
          <DialogDescription>Create a new team.</DialogDescription>
        </DialogHeader>
        <FormField layout="inline" fill label="Team name" htmlFor={nameId}>
          <Input
            id={nameId}
            {...NO_AUTOFILL}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </FormField>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => onSubmit({ name })} disabled={!name.trim()}>
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
