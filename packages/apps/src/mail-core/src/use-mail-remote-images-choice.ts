import { useMemo, useState } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import { mailSenderAllowed, useMailImageSenders } from "@/lib/mail/mail-image-senders";
import type { MailRemoteImages } from "@/lib/mail-prefs";
import type { MailImageSenders, MailRemoteImage } from "@/lib/models/mail-types";
import { mailHtmlHasRemoteContent } from "@/mail-core/src/mail-html-document";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

/** Messages whose images the reader loaded with Load images; kept until the page closes. */
const loadedThisSession = new Set<string>();

export type MailRemoteImagesChoice = {
  /** Rewrite the listed images to the proxy and let the frame load them. */
  load: boolean;
  /** Images are held back: show the banner. */
  banner: boolean;
  loadHere?: () => void;
  alwaysFromSender?: () => void;
  /** The list cannot change (no connection). */
  offline: boolean;
};

/**
 * Whether a message's remote images load: always with the setting Always; with Ask when the
 * reader loaded them for this message this session or the sender is on the list; never with
 * Never. Only images the server signed can load, so Load images is offered only for those.
 * The list is read only with Ask, once per session (see `useMailImageSenders`).
 */
export function useMailRemoteImagesChoice({
  html,
  pref,
  messageId,
  images,
  sender,
  imageSenders,
  L,
}: {
  html: string;
  pref: MailRemoteImages;
  messageId?: string;
  images: readonly MailRemoteImage[];
  sender?: string;
  imageSenders?: MailImageSenders;
  L: MailUILabels;
}): MailRemoteImagesChoice {
  const { online } = useConnectivity();
  const { showError } = useAppToast();
  const list = useMailImageSenders(pref === "ask" ? imageSenders : undefined);
  const [loadedHere, setLoadedHere] = useState(
    () => messageId !== undefined && loadedThisSession.has(messageId),
  );
  const hasRemote = useMemo(
    () => images.length > 0 || mailHtmlHasRemoteContent(html),
    [html, images],
  );
  const allowed =
    pref === "always" || (pref === "ask" && (loadedHere || mailSenderAllowed(list, sender)));
  const canLoad = pref === "ask" && images.length > 0;

  const loadHere = () => {
    if (messageId !== undefined) loadedThisSession.add(messageId);
    setLoadedHere(true);
  };
  const alwaysFromSender =
    canLoad && imageSenders && sender
      ? () => {
          loadHere();
          void imageSenders.add(sender).catch(() => showError(L.alwaysFromSenderFailed));
        }
      : undefined;

  return {
    load: allowed && images.length > 0,
    banner: hasRemote && !allowed,
    loadHere: canLoad ? loadHere : undefined,
    alwaysFromSender,
    offline: !online,
  };
}
