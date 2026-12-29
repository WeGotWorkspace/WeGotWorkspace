import type { AppToastApi } from "@/hooks/use-app-toast";
import { meetRelayCopy, type RelayCopyOutcome } from "@/meet-core/src/meet-relay-copy";

export type MeetRelayPresentation = {
  toast: string | null;
  tile: { peerId: string; message: string } | null;
};

/**
 * One viewer. The toast is only for this tab's own network: the join-time
 * pre-check (our net class looked blocked or symmetric) is the request made
 * on behalf of this tab itself. A link to one person that timed out or
 * failed only says so on that person's tile: the cause can be either side.
 */
export function presentMeetRelayOutcome(input: {
  selfId: string | null;
  remoteId: string;
  name: string;
  outcome: RelayCopyOutcome;
  admin?: boolean;
}): MeetRelayPresentation {
  if (input.selfId === null) return { toast: null, tile: null };
  const copy = (audience: "affected" | "participant") =>
    meetRelayCopy({ audience, outcome: input.outcome, name: input.name, admin: input.admin });
  if (input.remoteId === input.selfId) return { toast: copy("affected"), tile: null };
  const message = copy("participant");
  return { toast: null, tile: message ? { peerId: input.remoteId, message } : null };
}

/** Show a presentation: the toast for our own network, the tile line for one peer. */
export function applyMeetRelayPresentation(
  presented: MeetRelayPresentation,
  toast: Pick<AppToastApi, "show">,
  setTiles: (update: (current: Readonly<Record<string, string>>) => Record<string, string>) => void,
): void {
  if (presented.toast) toast.show(presented.toast, { severity: "warning" });
  const { tile } = presented;
  if (tile) setTiles((current) => ({ ...current, [tile.peerId]: tile.message }));
}
