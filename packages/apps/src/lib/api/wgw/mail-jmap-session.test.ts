import { describe, expect, it } from "vitest";
import { queuedDraftBody } from "@/lib/api/wgw/mail-jmap-session";
import { mapMessage, type JmapEmailMeta } from "@/lib/api/wgw/mail-jmap-mapping";
import type { PendingMailWrite } from "@/lib/offline/mail/mail-outbox";

const ACCOUNT = "mail-abcdefghij";

const input = {
  accountId: ACCOUNT,
  to: [{ email: "bob@example.test" }],
  cc: [],
  bcc: [],
  subject: "Re: Hello",
  html: "<p>Thanks</p>",
  text: "Thanks",
  attachments: [],
};

const send: PendingMailWrite = {
  id: "w1",
  createdAt: 1,
  payload: {
    kind: "send",
    accountId: ACCOUNT,
    drafts: "drafts",
    sent: "sent",
    subject: "Re: Hello",
    create: {},
    replaces: null,
    threadId: "t1",
    input,
  },
};

describe("queuedDraftBody", () => {
  it("gives a queued send its text, so its card is not left as placeholder lines", () => {
    const view = queuedDraftBody(send);
    expect(view?.[0]).toBe(`${ACCOUNT}:queued-w1`);
    expect(view?.[1]).toMatchObject({ body: ["Thanks"], html: "<p>Thanks</p>", attachments: [] });

    const meta = { id: "queued-w1", mailboxIds: {}, keywords: {} } as unknown as JmapEmailMeta;
    expect(mapMessage(ACCOUNT, meta, view?.[1]).bodyPending).toBeUndefined();
  });

  it("gives nothing for a write that carries no message", () => {
    expect(
      queuedDraftBody({
        id: "w2",
        createdAt: 1,
        payload: { kind: "destroy", accountId: ACCOUNT, ids: ["e1"] },
      }),
    ).toBeNull();
  });
});
