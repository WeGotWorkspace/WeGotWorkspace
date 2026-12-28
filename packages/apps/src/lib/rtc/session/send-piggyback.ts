import type { HttpSignalingPollResult } from "@/lib/rtc/signaling/http-client";

/**
 * A send answers the sender's pending mailbox: the same `peers` / `messages` /
 * `rosterSig` a poll would return, so the client applies it without polling again.
 */
export function piggybackPoll(response: unknown): HttpSignalingPollResult | null {
  if (!response || typeof response !== "object") return null;
  const row = response as Record<string, unknown>;
  if (!Array.isArray(row.peers) || !Array.isArray(row.messages)) return null;
  return {
    peers: row.peers as HttpSignalingPollResult["peers"],
    messages: row.messages as HttpSignalingPollResult["messages"],
    rosterSig: typeof row.rosterSig === "string" ? row.rosterSig : undefined,
  };
}
