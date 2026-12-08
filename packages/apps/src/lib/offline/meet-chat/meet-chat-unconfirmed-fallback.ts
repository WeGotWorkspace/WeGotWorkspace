import { syncChatChannelMessages } from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import { listUnconfirmedChatMessageIds } from "@/lib/offline/meet-chat/meet-chat-unconfirmed";
import { readUiChannelIdMap } from "@/lib/offline/meet-chat/meet-chat-offline-store";

/**
 * A forged preview causes no wake, ring or pull. When no pull has judged a
 * channel's unconfirmed rows this long after the first preview, run ONE pull
 * for that channel (spec 5.3.1). 10 s is the slow class of the traffic budget
 * (#2523 section 8): an honest writer's wake and pull land well inside it.
 */
export const UNCONFIRMED_FALLBACK_MS = 10_000;

const armed = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Arm the channel's fallback. Coalesced: while one is armed, further previews
 * for the channel add nothing, so a burst of N previews costs one pull. The
 * episode ends when the timer fires; a failed or incomplete pull gets no
 * second try here (a later preview starts a new episode).
 */
export function armUnconfirmedFallback(
  username: string,
  uiChannelId: string,
  onChanged?: () => void,
): void {
  const key = `${username}\u0000${uiChannelId}`;
  if (armed.has(key)) return;
  armed.set(
    key,
    setTimeout(() => {
      armed.delete(key);
      void runFallback(username, uiChannelId, onChanged);
    }, UNCONFIRMED_FALLBACK_MS),
  );
}

async function runFallback(
  username: string,
  uiChannelId: string,
  onChanged?: () => void,
): Promise<void> {
  try {
    // A pull that finished meanwhile already judged the rows: nothing to do.
    const before = await listUnconfirmedChatMessageIds(username, uiChannelId);
    if (before.length === 0) return;
    const map = await readUiChannelIdMap(username);
    // A DM whose channel is not cached yet has no REST id: the pull then fails
    // and the rows wait for the next pull.
    const restId = [...map].find(([, ui]) => ui === uiChannelId)?.[0] ?? uiChannelId;
    await syncChatChannelMessages(username, restId);
    onChanged?.();
  } catch {
    // Offline or refused: the rows stay unconfirmed until the next pull judges them.
  }
}

/** Test hook: forget every armed timer. */
export function resetUnconfirmedFallbackForTests(): void {
  for (const timer of armed.values()) clearTimeout(timer);
  armed.clear();
}
