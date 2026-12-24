import { describe, expect, it } from "vitest";
import type { JmapEmailMeta } from "@/lib/api/wgw/mail-jmap-mapping";
import { patchedEmail, threadPatches } from "@/lib/api/wgw/mail-jmap-writes";
import { onSuccessMove } from "@/lib/offline/mail/mail-outbox";

describe("patchedEmail", () => {
  it("shows a queued submission as sent: out of Drafts, into Sent, no longer a draft", () => {
    const draft = {
      id: "e1",
      mailboxIds: { drafts: true },
      keywords: { $draft: true },
    } as unknown as JmapEmailMeta;
    const sent = patchedEmail(draft, onSuccessMove({ drafts: "drafts", sent: "sent" }));
    expect(sent.mailboxIds).toEqual({ sent: true });
    expect(sent.keywords).toEqual({});
    expect(draft.mailboxIds).toEqual({ drafts: true });
  });
});

describe("snooze writes", () => {
  it("snoozes a thread through its newest Email and shows it at once", () => {
    const older = { id: "e1", threadId: "t1", keywords: {} } as unknown as JmapEmailMeta;
    const newest = { id: "e2", threadId: "t1", keywords: {} } as unknown as JmapEmailMeta;
    const groups = new Map([
      ["g1", { uiId: "g1", accountId: "a1", uiMailboxId: "a1:inbox", emails: [older, newest] }],
    ]) as unknown as Parameters<typeof threadPatches>[2];
    const until = "2026-12-25T08:00:00.000Z";
    const updates = threadPatches(["g1"], { snoozedUntil: until }, groups, () => null);
    expect(updates.get("a1")).toEqual({ e2: { snoozedUntil: until } });
    expect(patchedEmail(newest, { snoozedUntil: until }).snoozedUntil).toBe(until);
    expect(
      patchedEmail({ ...newest, snoozedUntil: until }, { snoozedUntil: null }).snoozedUntil,
    ).toBeNull();
  });
});
