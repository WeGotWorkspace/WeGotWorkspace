import { lazy, Suspense, useState, type ReactNode } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { VersionHistoryBoundary } from "./version-history-boundary";
import type { VersionHistoryHostInput } from "./version-history-host";

export type { VersionHistoryHostInput } from "./version-history-host";

const VersionHistoryHost = lazy(() => import("./version-history-lazy-host"));

/**
 * Version history for Docs and Sheets (Epic #2399), loaded on demand: the panel, the
 * view and their data load the first time history opens, so the editors' own bundles
 * stay as they were. `panel` goes where the side panels go; `view` takes the
 * document's place while a version is shown.
 */
export function useVersionHistoryHost(input: VersionHistoryHostInput): {
  panel: ReactNode;
  view: ReactNode;
} {
  // Stays mounted after the first open, so closing slides the panel out.
  const [mounted, setMounted] = useState(false);
  if (input.open && !mounted) setMounted(true);
  const [viewShown, setViewShown] = useState(false);
  const [viewSlot, setViewSlot] = useState<HTMLElement | null>(null);

  const { showError } = useAppToast();
  // Closed and unmounted, so the next click on the clock says it again.
  const fail = () => {
    setMounted(false);
    setViewShown(false);
    input.onClose();
    showError("Version history could not be loaded", {
      description: "Reload the page to try again.",
    });
  };

  const panel = mounted ? (
    <VersionHistoryBoundary onFail={fail}>
      <Suspense fallback={null}>
        <VersionHistoryHost {...input} viewSlot={viewSlot} onViewChange={setViewShown} />
      </Suspense>
    </VersionHistoryBoundary>
  ) : null;
  // The slot adds no box of its own: the view lays out as the document did.
  const view =
    mounted && viewShown ? <div ref={setViewSlot} style={{ display: "contents" }} /> : null;
  return { panel, view };
}
