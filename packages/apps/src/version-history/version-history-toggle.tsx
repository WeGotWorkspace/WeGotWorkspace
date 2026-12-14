import { Clock } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { versionHistoryLabels as L } from "./version-history-labels";

/** The header clock that opens and closes version history; nothing when it is unavailable. */
export function VersionHistoryToggle({
  history,
}: {
  history: { open: boolean; onToggle: () => void } | undefined;
}) {
  if (!history) return null;
  return (
    <IconButton
      label={L.openHistory}
      icon={<Clock aria-hidden />}
      variant="outline"
      aria-pressed={history.open}
      onClick={history.onToggle}
    />
  );
}
