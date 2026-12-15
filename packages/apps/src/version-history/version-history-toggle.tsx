import { Clock } from "lucide-react";
import { IconButton } from "@/button/src/button";

/** Its own string: the full history labels load with the panel. */
const OPEN_HISTORY = "Version history";

/** The header clock that opens and closes version history; nothing when it is unavailable. */
export function VersionHistoryToggle({
  history,
}: {
  history: { open: boolean; onToggle: () => void } | undefined;
}) {
  if (!history) return null;
  return (
    <IconButton
      label={OPEN_HISTORY}
      icon={<Clock aria-hidden />}
      variant="outline"
      aria-pressed={history.open}
      onClick={history.onToggle}
    />
  );
}
