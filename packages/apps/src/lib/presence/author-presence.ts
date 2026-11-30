import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { ChatAuthorPresenceMap } from "@/lib/models/chat-types";

/** The part of the suite presence snapshot the status dots read. */
export type AuthorPresenceSnapshot = {
  status: string;
  selfUsername: string | null;
  roster: readonly { username: string; status: "online" | "away" }[];
};

/** What presence-core's store offers to shared UI: subscribe plus the current roster. */
export type AuthorPresenceSource = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => AuthorPresenceSnapshot;
};

/**
 * Filled by presence-core's provider with the live store, so shared UI (avatar stacks,
 * comment avatars) can show status dots without depending on presence-core itself.
 */
export const AuthorPresenceSourceContext = createContext<AuthorPresenceSource | null>(null);

const noopSubscribe = () => () => {};
const noSnapshot = (): AuthorPresenceSnapshot | null => null;

/** Roster usernames → online/away (anyone absent is treated offline). */
export function authorPresenceFromRoster(
  roster: AuthorPresenceSnapshot["roster"],
): ChatAuthorPresenceMap {
  const map: Record<string, NonNullable<ChatAuthorPresenceMap[string]>> = {};
  for (const coworker of roster) {
    if (!coworker.username) continue;
    map[coworker.username] = coworker.status;
  }
  return map;
}

/**
 * Live author presence from the suite presence roster (username → online/away),
 * for the status dot on avatars in Chat, Meet and comment threads. Absent
 * without a store (Storybook/mock trees) so fixture maps stay in control.
 */
export function useAuthorPresence(): ChatAuthorPresenceMap | undefined {
  const store = useContext(AuthorPresenceSourceContext);
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store ? () => store.getSnapshot() : noSnapshot,
  );
  return useMemo(() => {
    if (!snapshot) return undefined;
    const map = authorPresenceFromRoster(snapshot.roster);
    // The roster lists coworkers only; the signed-in user is online once joined.
    if (snapshot.selfUsername && snapshot.status === "online") {
      return { ...map, [snapshot.selfUsername]: "online" };
    }
    return map;
  }, [snapshot]);
}
