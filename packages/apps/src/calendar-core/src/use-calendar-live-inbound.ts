import { useLiveSource } from "@/lib/live/use-live-source";
import type { JmapEventsAdapter } from "@/lib/jmap-client";

/**
 * Live inbound Calendar sync (#1664): a push for `CalendarEvent` or `Calendar`
 * runs one `/changes` round when the pushed state differs from the adapter's
 * own. The poll backs it up: every 10 s, only while push is
 * not healthy. One tab per browser does this; in the others `onSharedRound`
 * re-reads the cache it writes (#2252). `adapter` is null until it has loaded
 * its first states.
 */
export function useCalendarLiveInbound(
  adapter: JmapEventsAdapter | null,
  username: string | null | undefined,
  onSharedRound: () => void,
): void {
  useLiveSource("Calendar", adapter, { username, onSharedRound });
}
