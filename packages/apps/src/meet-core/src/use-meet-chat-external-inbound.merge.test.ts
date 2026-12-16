// #2841 chunk E: a server re-read that was in flight while pushes and own writes landed.
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/models/meet-types";
import { mergeFreshMessages } from "@/meet-core/src/use-meet-chat-external-inbound";

const row = (id: string, body: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, channelId: "c1", body, reactions: [], ...extra }) as ChatMessage;

describe("mergeFreshMessages", () => {
  it("keeps a guest row and a pushed row that the fresh list lacks", () => {
    const base = [row("a", "one")];
    const current = [row("a", "one"), row("g", "mine"), row("p", "pushed")];
    const merged = mergeFreshMessages(base, current, [row("a", "one fresh")]);
    expect(merged.map((m) => m.id)).toEqual(["a", "g", "p"]);
    expect(merged[0]?.body).toBe("one fresh");
  });

  it("a tombstone wins over a fresh body", () => {
    const base = [row("a", "one")];
    const current = [row("a", "", { deletedAt: 5 })];
    expect(mergeFreshMessages(base, current, [row("a", "one")])[0]?.deletedAt).toBe(5);
  });

  it("a bumped replyCount wins over a lower fresh count", () => {
    const base = [row("a", "one", { replyCount: 0 })];
    const current = [row("a", "one", { replyCount: 1 })];
    expect(mergeFreshMessages(base, current, [row("a", "one", { replyCount: 0 })])[0]).toBe(
      current[0],
    );
  });

  it("drops a fresh row destroyed during the read", () => {
    const base = [row("a", "one")];
    expect(mergeFreshMessages(base, [], [row("a", "one")])).toEqual([]);
  });

  it("an unchanged row takes the fresh body", () => {
    const base = [row("a", "one")];
    expect(mergeFreshMessages(base, [row("a", "one")], [row("a", "two")])[0]?.body).toBe("two");
  });
});
