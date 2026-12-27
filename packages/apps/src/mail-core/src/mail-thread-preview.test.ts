import { describe, expect, it } from "vitest";
import type { MailThread } from "@/lib/models/mail-types";
import { threadPreview } from "@/mail-core/src/mail-thread-utils";

function withBody(body: string[]): MailThread {
  return { messages: [{ body }] } as unknown as MailThread;
}

describe("threadPreview", () => {
  it("drops plain-text rules before the first words", () => {
    expect(threadPreview(withBody(["**************** Daily update  for you"]))).toBe(
      "Daily update for you",
    );
  });

  it("skips a line that is only a rule", () => {
    expect(threadPreview(withBody(["", "=========", "----", "Hello there"]))).toBe("Hello there");
  });

  it("keeps ordinary punctuation and short runs", () => {
    expect(threadPreview(withBody(["Price -- 5 * 3 = 15"]))).toBe("Price -- 5 * 3 = 15");
  });
});
