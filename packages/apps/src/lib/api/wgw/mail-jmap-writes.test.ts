import { describe, expect, it } from "vitest";
import type { JmapEmailMeta } from "@/lib/api/wgw/mail-jmap-mapping";
import { patchedEmail } from "@/lib/api/wgw/mail-jmap-writes";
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
