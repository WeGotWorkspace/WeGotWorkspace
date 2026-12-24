import { useState } from "react";
import { X } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import { mailPrefsLabels as T } from "@/lib/mail-prefs";
import { useMailImageSenders } from "@/lib/mail/mail-image-senders";
import type { MailImageSenders } from "@/lib/models/mail-types";
import { FieldLabelRow } from "@/ui/field-label-row";
import "@/settings-core/src/settings-mail-image-senders.css";

/**
 * Settings → Mail: the senders whose remote images always load, the same list Always from this
 * sender adds to. Each row removes itself; offline the list shows and cannot change.
 */
export function SettingsMailImageSenders({ store }: { store: MailImageSenders }) {
  const { senders, loaded } = useMailImageSenders(store);
  const { online } = useConnectivity();
  const { showError } = useAppToast();
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = async (id: string) => {
    setRemoving(id);
    try {
      await store.remove(id);
    } catch {
      showError(T.imageSendersRemoveFailed);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <FieldLabelRow
      layout="inline"
      label={T.imageSenders}
      description={online ? T.imageSendersHint : T.imageSendersOffline}
      below={
        senders.length > 0 ? (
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
        ) : loaded ? (
          <p className="settings-mail-image-senders__note">{T.imageSendersEmpty}</p>
        ) : null
      }
    >
      {null}
    </FieldLabelRow>
  );
}
