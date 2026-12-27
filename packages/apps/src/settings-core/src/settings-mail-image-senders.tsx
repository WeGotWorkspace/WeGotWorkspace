import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import { mailPrefsLabels as T } from "@/lib/mail-prefs";
import { useMailImageSenders } from "@/lib/mail/mail-image-senders";
import type { MailImageSenders } from "@/lib/models/mail-types";
import { AutosaveStatusProvider, AutosaveStatusTag, useTrackAutosave } from "@/ui/autosave-status";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import "@/settings-core/src/settings-mail-image-senders.css";

/**
 * Settings → Mail, from the menu beside Remote images: the senders whose remote images always
 * load, the same list Always from this sender adds to. Each row removes itself and saves at
 * once (the tag in the header says so); offline the list shows and cannot change. Done closes.
 */
export function SettingsMailImageSendersDialog({
  open,
  onOpenChange,
  store,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  store: MailImageSenders;
}) {
  const { online } = useConnectivity();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <AutosaveStatusProvider>
          <DialogHeader end={<AutosaveStatusTag />}>
            <DialogTitle>{T.imageSenders}</DialogTitle>
            <DialogDescription>
              {online ? T.imageSendersHint : T.imageSendersOffline}
            </DialogDescription>
          </DialogHeader>
          <SenderList store={store} online={online} />
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              {T.done}
            </Button>
          </DialogFooter>
        </AutosaveStatusProvider>
      </DialogContent>
    </Dialog>
  );
}

function SenderList({ store, online }: { store: MailImageSenders; online: boolean }) {
  const { senders, loaded } = useMailImageSenders(store);
  const { showError } = useAppToast();
  const track = useTrackAutosave();
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = async (id: string) => {
    setRemoving(id);
    try {
      await track(() => store.remove(id));
    } catch {
      showError(T.imageSendersRemoveFailed);
    } finally {
      setRemoving(null);
    }
  };

  if (senders.length === 0) {
    return loaded ? (
      <p className="settings-mail-image-senders__note">{T.imageSendersEmpty}</p>
    ) : null;
  }
  return (
    <ul className="settings-mail-image-senders__list" aria-label={T.imageSenders}>
      {senders.map((sender) => (
        <li key={sender.id} className="settings-mail-image-senders__row">
          <span className="settings-mail-image-senders__address">{sender.address}</span>
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            icon={<X aria-hidden />}
            label={T.imageSendersRemove(sender.address)}
            disabled={!online || removing !== null || sender.id.startsWith("pending:")}
            onClick={() => void remove(sender.id)}
          />
        </li>
      ))}
    </ul>
  );
}
