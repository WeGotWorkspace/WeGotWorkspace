import { useEffect } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import type { CollabRestoreNotices } from "@/lib/versions/use-collab-restore-notices";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The time a version id (ULID) was made: its first 10 characters, in ms. Null when malformed. */
export function versionIdTime(versionId: string): number | null {
  if (versionId.length < 10) return null;
  let ms = 0;
  for (const char of versionId.slice(0, 10).toUpperCase()) {
    const digit = CROCKFORD.indexOf(char);
    if (digit < 0) return null;
    ms = ms * 32 + digit;
  }
  return ms;
}

function versionDate(versionId: string, versionDay: (ms: number) => string): string {
  const ms = versionIdTime(versionId);
  return ms === null ? "" : versionDay(ms);
}

/**
 * Restores by others as toasts (spec § UI behaviour, Notices): a quiet one per live
 * restore, and one bundled notice for restores made while this device was offline.
 * "View" opens the history panel.
 */
export function useVersionRestoreToasts(
  notices: CollabRestoreNotices | null,
  options: { nameFor: (principal: string) => string; onView: () => void },
): void {
  const { show } = useAppToast();
  const { nameFor, onView } = options;

  useEffect(() => {
    if (!notices) return;
    const { live, whileAway, dismiss } = notices;
    if (live.length === 0 && whileAway.length === 0) return;
    // The labels load with the first notice, not with the editor.
    let stale = false;
    const showNotice = ({
      versionHistoryLabels: L,
      versionDay,
    }: typeof import("./version-history-labels")) => {
      if (stale) return;
      const view = { canRetry: true, onRetry: onView, retryLabel: L.view };
      // One toast at a time: the bundled offline notice wins over a live one.
      const last = live.at(-1);
      const away = whileAway[0];
      if (whileAway.length > 1) {
        show(L.restoredWhileAwayMany(whileAway.length), view);
      } else if (away) {
        show(L.restoredWhileAway(nameFor(away.by), versionDate(away.versionId, versionDay)), view);
      } else if (last) {
        show(L.peerRestored(nameFor(last.by), versionDate(last.versionId, versionDay)), view);
      }
      dismiss();
    };
    // Without the labels (the download failed) the notice is still shown, only shorter.
    const showPlainNotice = () => {
      if (stale) return;
      show("This file was restored to an earlier version", {
        canRetry: true,
        onRetry: onView,
        retryLabel: "View",
      });
      dismiss();
    };
    import("./version-history-labels").then(showNotice, showPlainNotice);
    return () => {
      stale = true;
    };
  }, [nameFor, notices, onView, show]);
}
