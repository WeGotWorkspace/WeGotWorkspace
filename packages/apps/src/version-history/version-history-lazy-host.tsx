import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useVersionHistoryHost, type VersionHistoryHostInput } from "./version-history-host";

/**
 * The host as one component, for the lazy entry in `use-version-history-host`: the panel
 * renders here, the version view into the slot the document left for it.
 */
export default function VersionHistoryHost({
  viewSlot,
  onViewChange,
  ...input
}: VersionHistoryHostInput & {
  viewSlot: HTMLElement | null;
  onViewChange: (shown: boolean) => void;
}) {
  const { panel, view } = useVersionHistoryHost(input);
  const shown = view !== null;
  useEffect(() => onViewChange(shown), [onViewChange, shown]);
  useEffect(() => () => onViewChange(false), [onViewChange]);
  return (
    <>
      {panel}
      {view && viewSlot ? createPortal(view, viewSlot) : null}
    </>
  );
}
