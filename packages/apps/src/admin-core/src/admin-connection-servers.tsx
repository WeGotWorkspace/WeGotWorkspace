import { useEffect, useRef, useState } from "react";
import { EllipsisVertical, Network, Server } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FieldLabelRow as FormField } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { Tag } from "@/tag/src/tag";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { AdminIceUrlList } from "@/admin-core/src/admin-ice-url-list";
import { splitIceUrlRows } from "@/admin-core/src/admin-settings-form-utils";
import { MAX_ICE_URLS_PER_KIND, parseUrlList } from "@/lib/rtc/config";
import { DEFAULT_PUBLIC_STUN_URLS, DEFAULT_PUBLIC_STUN_URLS_CSV } from "@/lib/rtc/default-stun";
import type { AdminControllerState } from "@/admin-core/src/use-admin-controller";

/** `stun:host:443` reads as `host:443`; a `turns:` url keeps its scheme (it is TLS). */
function shortUrl(url: string): string {
  return url.replace(/^(stun|turn):/, "");
}

function isDefaultStun(url: string): boolean {
  return (DEFAULT_PUBLIC_STUN_URLS as readonly string[]).includes(url);
}

type StunEdit = { index: number | null } | null;

export type AdminConnectionServersProps = {
  controller: AdminControllerState;
};

/**
 * STUN servers as a short list (add, edit, remove) and the TURN relay as one row; each
 * is stored from a dialog in one go, not by typing in loose fields.
 */
export function AdminConnectionServers({ controller }: AdminConnectionServersProps) {
  const form = controller.settingsForm;
  const save = controller.actions.autosaveSettings;
  const [stunEdit, setStunEdit] = useState<StunEdit>(null);
  const [stunRemove, setStunRemove] = useState<number | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [turnOpen, setTurnOpen] = useState(false);
  const [turnRemoveOpen, setTurnRemoveOpen] = useState(false);

  const stunUrls = parseUrlList(form.stunUrls, "stun");
  const stunIsDefault =
    stunUrls.length === DEFAULT_PUBLIC_STUN_URLS.length && stunUrls.every(isDefaultStun);
  const turnUrls = parseUrlList(form.turnUrls, "turn");
  const hasTurn = turnUrls.length > 0;

  /**
   * Shows the new values at once, then stores them; the form goes back when it did not
   * store (the autosave merge keeps a value that differs from what was sent).
   */
  const store = async (patch: Partial<typeof form>): Promise<boolean> => {
    const next = { ...form, ...patch };
    controller.setSettingsForm(next);
    const ok = await save(next);
    if (!ok) controller.setSettingsForm(form);
    return ok;
  };

  const saveStun = (urls: string[]) => store({ stunUrls: urls.join(",") });

  const removeTurn = async () => {
    const next = { ...form, turnUrls: "" };
    controller.setSettingsForm(next);
    try {
      await controller.actions.clearTurnSecret(next);
    } catch {
      // The action already reported the error.
      controller.setSettingsForm(form);
    }
  };

  return (
    <>
      <WorkspacePageSection
        title="STUN servers"
        icon={<Network aria-hidden />}
        action={
          <Button
            label="Add"
            variant="outline"
            size="sm"
            disabled={stunUrls.length >= MAX_ICE_URLS_PER_KIND}
            onClick={() => setStunEdit({ index: null })}
          />
        }
      >
        <p className="workspace-page-section__lead">STUN helps people find each other.</p>

        {stunUrls.map((url, index) => (
          <FormField
            key={url}
            layout="inline"
            label={shortUrl(url)}
            labelAccessory={isDefaultStun(url) ? <Tag label="Default" /> : undefined}
            description={
              isDefaultStun(url)
                ? "Public server, sees participants' IP addresses."
                : "STUN server."
            }
          >
            <span className="admin-row-actions">
              <Button
                label="Edit"
                variant="ghost"
                size="sm"
                onClick={() => setStunEdit({ index })}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    type="button"
                    variant="ghost"
                    label={`More options: ${shortUrl(url)}`}
                    icon={<EllipsisVertical aria-hidden />}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {stunIsDefault ? null : (
                    <DropdownMenuItem onSelect={() => setRestoreOpen(true)}>
                      Restore default
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    className="menu-item--severity-danger menu-item--interactive"
                    onSelect={() => setStunRemove(index)}
                  >
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </FormField>
        ))}
        {stunUrls.length === 0 ? (
          <FormField
            layout="inline"
            label="No STUN server"
            description="Without one, calls may only work on the same network."
          >
            <Button
              label="Restore default"
              variant="outline"
              size="sm"
              onClick={() => setRestoreOpen(true)}
            />
          </FormField>
        ) : null}
      </WorkspacePageSection>

      <WorkspacePageSection title="TURN relay" icon={<Server aria-hidden />}>
        <p className="workspace-page-section__lead">
          TURN relays calls when a firewall blocks the direct route.
        </p>
        <FormField
          layout="inline"
          label={hasTurn ? shortUrl(turnUrls[0] ?? "") : "No relay configured"}
          labelAccessory={
            turnUrls.length > 1 ? <Tag label={`+ ${turnUrls.length - 1} more`} /> : undefined
          }
          description={
            hasTurn
              ? form.turnSecretSet
                ? "Shared secret saved."
                : "No shared secret yet. The relay stays off."
              : "Calls may fail behind strict firewalls."
          }
        >
          <span className="admin-row-actions">
            <Button
              label={hasTurn ? "Edit" : "Set up"}
              variant={hasTurn ? "ghost" : "outline"}
              size="sm"
              onClick={() => setTurnOpen(true)}
            />
            {hasTurn ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    type="button"
                    variant="ghost"
                    label="More options: TURN relay"
                    icon={<EllipsisVertical aria-hidden />}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    className="menu-item--severity-danger menu-item--interactive"
                    onSelect={() => setTurnRemoveOpen(true)}
                  >
                    Remove relay
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </span>
        </FormField>
      </WorkspacePageSection>

      <StunServerDialog
        edit={stunEdit}
        urls={stunUrls}
        onOpenChange={(open) => {
          if (!open) setStunEdit(null);
        }}
        onSave={(urls) => saveStun(urls)}
      />
      <TurnRelayDialog
        open={turnOpen}
        onOpenChange={setTurnOpen}
        initialUrls={form.turnUrls}
        secretSet={form.turnSecretSet}
        onSave={(urls, secret) => store({ turnUrls: urls, turnSecret: secret })}
      />

      <ConfirmDialog
        open={stunRemove !== null}
        onOpenChange={(open) => {
          if (!open) setStunRemove(null);
        }}
        title="Remove this STUN server?"
        description={
          stunUrls.length <= 1
            ? "Without a STUN server, calls may only work on the same network."
            : `${shortUrl(stunUrls[stunRemove ?? 0] ?? "")} is no longer used.`
        }
        action="Remove"
        onConfirm={() => {
          const index = stunRemove;
          setStunRemove(null);
          if (index !== null) void saveStun(stunUrls.filter((_, row) => row !== index));
        }}
      />
      <ConfirmDialog
        open={restoreOpen}
        onOpenChange={setRestoreOpen}
        title="Restore the default STUN server?"
        description="This replaces your STUN servers with Nextcloud's public one."
        action="Restore default"
        onConfirm={() => {
          setRestoreOpen(false);
          void store({ stunUrls: DEFAULT_PUBLIC_STUN_URLS_CSV });
        }}
      />
      <ConfirmDialog
        open={turnRemoveOpen}
        onOpenChange={setTurnRemoveOpen}
        title="Remove the TURN relay?"
        description="The servers and the stored shared secret are removed. Calls behind strict firewalls may fail."
        action="Remove"
        onConfirm={() => {
          setTurnRemoveOpen(false);
          void removeTurn();
        }}
      />
    </>
  );
}

function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  action,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="admin-dialog-surface">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button variant="outline" severity="danger" onClick={onConfirm}>
              {action}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Resets `reset` once per opening, so our own save does not clobber what is being typed. */
function useResetOnOpen(open: boolean, reset: () => void) {
  const wasOpenRef = useRef(false);
  const resetRef = useRef(reset);
  resetRef.current = reset;
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    resetRef.current();
  }, [open]);
}

function StunServerDialog({
  edit,
  urls,
  onOpenChange,
  onSave,
}: {
  edit: StunEdit;
  urls: string[];
  onOpenChange: (open: boolean) => void;
  onSave: (urls: string[]) => Promise<boolean>;
}) {
  const open = edit !== null;
  const index = edit?.index ?? null;
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  useResetOnOpen(open, () => {
    setValue(index === null ? "" : (urls[index] ?? ""));
    setSaving(false);
  });

  const url = value.trim();
  const invalid = url.includes(",") || /\s/.test(url);
  const duplicate = urls.some(
    (other, row) => row !== index && other === parseUrlList(url, "stun")[0],
  );
  const canSave = url !== "" && !invalid && !duplicate;

  const submit = async () => {
    if (!canSave || saving) return;
    const next = [...urls];
    if (index === null) next.push(url);
    else next[index] = url;
    setSaving(true);
    try {
      if (await onSave(next)) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="admin-dialog-surface">
        <DialogHeader>
          <DialogTitle>{index === null ? "Add STUN server" : "STUN server"}</DialogTitle>
          <DialogDescription>Helps people find a direct route.</DialogDescription>
        </DialogHeader>
        <FormField
          layout="inline"
          fill
          label="URL"
          htmlFor="admin-stun-url"
          description={
            invalid
              ? "Enter one URL, without spaces or commas."
              : duplicate
                ? "Already in the list."
                : undefined
          }
        >
          <Input
            id="admin-stun-url"
            {...NO_AUTOFILL}
            placeholder="stun.example.com:3478"
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
          />
        </FormField>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!canSave || saving} onClick={() => void submit()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TurnRelayDialog({
  open,
  onOpenChange,
  initialUrls,
  secretSet,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialUrls: string;
  secretSet: boolean;
  onSave: (urls: string, secret: string) => Promise<boolean>;
}) {
  const [urls, setUrls] = useState(initialUrls);
  const [secret, setSecret] = useState("");
  const [replacing, setReplacing] = useState(!secretSet);
  const [saving, setSaving] = useState(false);
  useResetOnOpen(open, () => {
    setUrls(initialUrls);
    setSecret("");
    setReplacing(!secretSet);
    setSaving(false);
  });

  const hasUrl = splitIceUrlRows(urls).some((row) => row !== "");
  const needsSecret = !secretSet && secret.trim() === "";
  const canSave = hasUrl && !needsSecret;

  const submit = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      const cleaned = splitIceUrlRows(urls)
        .filter((row) => row !== "")
        .join(",");
      if (await onSave(cleaned, secret)) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="admin-dialog-surface">
        <DialogHeader>
          <DialogTitle>TURN relay</DialogTitle>
          <DialogDescription>Used when a direct connection is blocked.</DialogDescription>
        </DialogHeader>
        <FormField layout="inline" fill label="Servers" htmlFor="admin-turn-urls-1">
          <AdminIceUrlList
            id="admin-turn-urls"
            label="TURN servers"
            itemLabel="TURN URL"
            value={urls}
            onChange={setUrls}
          />
        </FormField>
        <FormField
          layout="inline"
          fill
          label="Shared secret"
          description={replacing ? "The use-auth-secret of your TURN server." : undefined}
          htmlFor="admin-turn-secret"
        >
          {replacing ? (
            <Input
              id="admin-turn-secret"
              variant="password"
              autoComplete="new-password"
              value={secret}
              onChange={(event) => setSecret(event.currentTarget.value)}
            />
          ) : (
            <span className="admin-value-control">
              <span className="admin-smtp-secret">
                <span aria-hidden>••••••••</span> Saved
              </span>
              <Button label="Replace" variant="ghost" onClick={() => setReplacing(true)} />
            </span>
          )}
        </FormField>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!canSave || saving} onClick={() => void submit()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
