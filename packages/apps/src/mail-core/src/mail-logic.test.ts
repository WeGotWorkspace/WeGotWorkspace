// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createMailSeedData, MAIL_SEED_NOW } from "@/lib/api/mock/mail-seed";
import { buildReplyDraft, parseRecipient, type MailQuoteLabels } from "./mail-compose-model";
import { mailSnoozePresets } from "./mail-snooze";
import { mailSearchIsEmpty, parseMailSearch, threadMatchesSearch } from "./mail-search";
import {
  applyThreadPatch,
  compareThreadsDesc,
  inversePatch,
  threadCorrespondent,
  threadUnread,
} from "./mail-thread-utils";
import {
  MAIL_VIEW_ALL_INBOXES,
  MAIL_VIEW_SNOOZED,
  MAIL_VIEW_STARRED,
  tagView,
  mailboxView,
  threadsForView,
  viewBadgeCount,
  viewTitle,
} from "./mail-views";

const data = createMailSeedData();
const now = new Date(MAIL_SEED_NOW);
const me = new Set(["alex@example.org"]);
const thread = (id: string) => data.threads.find((t) => t.id === id)!;

describe("views", () => {
  it("lists every inbox once, newest first, without snoozed or trashed threads", () => {
    const ids = threadsForView(data.threads, data.mailboxes, MAIL_VIEW_ALL_INBOXES, now).map(
      (t) => t.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("t-contract");
    expect(ids).not.toContain("t-trash");
    expect(ids).toContain("t-support-reset");
    const sorted = [...ids].sort((a, b) => compareThreadsDesc(thread(a), thread(b)));
    expect(ids).toEqual(sorted);
  });

  it("shows a snoozed thread only in Snoozed until it comes back", () => {
    const inInbox = (at: Date) =>
      threadsForView(data.threads, data.mailboxes, mailboxView("me:inbox"), at).map((t) => t.id);
    expect(inInbox(now)).not.toContain("t-contract");
    expect(
      threadsForView(data.threads, data.mailboxes, MAIL_VIEW_SNOOZED, now).map((t) => t.id),
    ).toEqual(["t-contract"]);
    expect(inInbox(new Date("2026-12-05T00:00:00Z"))).toContain("t-contract");
  });

  it("lists a thread whose snooze ran out at the top, as new from that moment", () => {
    const woke = new Date("2026-12-05T00:00:00Z");
    const ids = threadsForView(data.threads, data.mailboxes, mailboxView("me:inbox"), woke).map(
      (t) => t.id,
    );
    expect(ids[0]).toBe("t-contract");
    // Still snoozed it sorts by its last message, wherever it is listed.
    const until = thread("t-contract").snoozedUntil!;
    expect(
      compareThreadsDesc(thread("t-contract"), thread("t-flight"), Date.parse(until) - 1),
    ).toBe(compareThreadsDesc({ ...thread("t-contract"), snoozedUntil: null }, thread("t-flight")));
  });

  it("keeps trash and spam out of Starred and tags", () => {
    const starred = threadsForView(data.threads, data.mailboxes, MAIL_VIEW_STARRED, now);
    expect(starred.map((t) => t.id).sort()).toEqual(["t-flight", "t-planning", "t-support-refund"]);
    const moved = data.threads.map((t) =>
      t.id === "t-flight" ? { ...t, mailboxId: "me:trash" } : t,
    );
    expect(threadsForView(moved, data.mailboxes, tagView("travel"), now)).toEqual([]);
  });

  it("counts unread threads in an inbox and every draft in Drafts", () => {
    expect(viewBadgeCount(data.threads, data.mailboxes, mailboxView("me:inbox"), now)).toBe(4);
    expect(viewBadgeCount(data.threads, data.mailboxes, mailboxView("me:drafts"), now)).toBe(1);
    expect(viewBadgeCount(data.threads, data.mailboxes, mailboxView("me:archive"), now)).toBe(0);
  });

  it("titles a Team inbox with its account", () => {
    const titles = {
      allInboxes: "All inboxes",
      starred: "Starred",
      snoozed: "Snoozed",
      unread: "Unread",
      roles: {
        drafts: "All drafts",
        sent: "All sent",
        archive: "All archived",
        spam: "All spam",
        trash: "All trash",
      },
    };
    expect(viewTitle(mailboxView("support:inbox"), data, titles)).toBe("Support · Inbox");
    expect(viewTitle(mailboxView("me:inbox"), data, titles)).toBe("Inbox");
    expect(viewTitle(tagView("travel"), data, titles)).toBe("travel");
  });
});

describe("thread patch", () => {
  it("marks a thread read, then back to unread on the newest message", () => {
    const unread = thread("t-planning");
    expect(threadUnread(unread)).toBe(true);
    const read = applyThreadPatch(unread, { read: true });
    expect(threadUnread(read)).toBe(false);
    const again = applyThreadPatch(read, { read: false });
    expect(again.messages.map((m) => m.unread)).toEqual([false, false, true]);
  });

  it("undoes a move and a star with the inverse patch", () => {
    const original = thread("t-lunch");
    const patch = { mailboxId: "me:archive", starred: true };
    const changed = applyThreadPatch(original, patch);
    expect(applyThreadPatch(changed, inversePatch(original, patch))).toEqual(original);
  });

  it("names the other person on a thread you wrote last", () => {
    expect(threadCorrespondent(thread("t-lunch"), me).email).toBe("sam@example.org");
    expect(threadCorrespondent(thread("t-draft"), me).email).toBe("priya@example.org");
  });
});

describe("search", () => {
  const run = (q: string) =>
    data.threads.filter((t) => threadMatchesSearch(t, parseMailSearch(q))).map((t) => t.id);

  it("reads operators and words", () => {
    const parsed = parseMailSearch('from:priya is:unread "q1 planning" has:attachment');
    expect(parsed.from).toEqual(["priya"]);
    expect(parsed.isUnread).toBe(true);
    expect(parsed.hasAttachment).toBe(true);
    expect(parsed.terms).toEqual(["q1 planning"]);
    expect(mailSearchIsEmpty(parseMailSearch("  "))).toBe(true);
  });

  it("searches a thread's new text once it changes", () => {
    const thread = data.threads[0];
    const query = parseMailSearch("zebracrossing");
    expect(threadMatchesSearch(thread, query)).toBe(false);
    const renamed = { ...thread, subject: "Zebracrossing plans" };
    expect(threadMatchesSearch(renamed, query)).toBe(true);
    const answered = {
      ...thread,
      messages: [
        ...thread.messages,
        { ...thread.messages[0], id: "m-new", body: ["a zebracrossing"] },
      ],
    };
    expect(threadMatchesSearch(answered, query)).toBe(true);
    expect(threadMatchesSearch(thread, query)).toBe(false);
  });

  it("matches people, subject, text, tags and flags", () => {
    expect(run("from:priya")).toEqual(["t-planning"]);
    expect(run("invoice")).toContain("t-invoice");
    expect(run("tag:travel")).toEqual(["t-flight"]);
    expect(run("is:starred has:attachment").sort()).toEqual(["t-flight", "t-planning"]);
    expect(run("nothing-like-this")).toEqual([]);
  });

  it("a scope sends plain words to one field; operators keep their own", () => {
    const parsed = parseMailSearch("priya is:unread to:sam", "from");
    expect(parsed.from).toEqual(["priya"]);
    expect(parsed.to).toEqual(["sam"]);
    expect(parsed.terms).toEqual([]);
    expect(parseMailSearch("agenda", "subject").subject).toEqual(["agenda"]);
    expect(parseMailSearch("agenda", "body").body).toEqual(["agenda"]);
    expect(mailSearchIsEmpty(parseMailSearch("agenda", "body"))).toBe(false);
  });

  it("the Body scope looks in the message text only, not the subject or people", () => {
    const thread = {
      ...data.threads[0],
      subject: "Quokka meeting",
      messages: [{ ...data.threads[0].messages[0], body: ["see you by the wombat"] }],
    };
    expect(threadMatchesSearch(thread, parseMailSearch("wombat", "body"))).toBe(true);
    expect(threadMatchesSearch(thread, parseMailSearch("quokka", "body"))).toBe(false);
    expect(threadMatchesSearch(thread, parseMailSearch("quokka", "subject"))).toBe(true);
    expect(threadMatchesSearch(thread, parseMailSearch("wombat", "subject"))).toBe(false);
  });
});

describe("snooze presets", () => {
  it("offers today, tomorrow, the weekend and next week from a Wednesday morning", () => {
    const wednesday = new Date(2026, 11, 2, 9, 30);
    const presets = mailSnoozePresets(wednesday);
    expect(presets.map((p) => p.id)).toEqual(["later-today", "tomorrow", "weekend", "next-week"]);
    const by = Object.fromEntries(presets.map((p) => [p.id, p.date]));
    expect([by["later-today"].getDate(), by["later-today"].getHours()]).toEqual([2, 18]);
    expect([by.tomorrow.getDate(), by.tomorrow.getHours()]).toEqual([3, 8]);
    expect(by.weekend.getDay()).toBe(6);
    expect(by["next-week"].getDay()).toBe(1);
  });

  it("drops Later today after 15:00", () => {
    const late = mailSnoozePresets(new Date(2026, 11, 2, 16, 0));
    expect(late.map((p) => p.id)).not.toContain("later-today");
  });

  it("never picks a weekend or Monday in the past on a Saturday", () => {
    const saturday = new Date(2026, 11, 5, 10, 0);
    for (const preset of mailSnoozePresets(saturday)) {
      expect(preset.date.getTime()).toBeGreaterThan(saturday.getTime());
    }
  });
});

describe("compose model", () => {
  const labels: MailQuoteLabels = {
    quoteHeader: (who, date) => `On ${date}, ${who} wrote:`,
    forwardedHeader: "---------- Forwarded message ----------",
    fromLine: "From",
    dateLine: "Date",
    subjectLine: "Subject",
    toLine: "To",
  };
  const formatDate = (iso: string) => iso.slice(0, 10);

  it("parses recipients", () => {
    expect(parseRecipient("Priya Nair <priya@example.org>")).toEqual({
      name: "Priya Nair",
      email: "priya@example.org",
    });
    expect(parseRecipient("sam@example.org,")).toEqual({ email: "sam@example.org" });
    expect(parseRecipient("not an address")).toBeNull();
  });

  it("answers the sender, and everyone but you on reply all", () => {
    const t = thread("t-design-review");
    const message = t.messages[1];
    const reply = buildReplyDraft({
      thread: t,
      message,
      mode: "reply",
      myEmails: me,
      labels,
      formatDate,
    });
    expect(reply.to.map((a) => a.email)).toEqual(["mara@example.org"]);
    expect(reply.subject).toBe("Re: Design review follow-ups");
    expect(reply.text).toContain("On 2026-12-02, Mara Visser wrote:");
    expect(reply.html).toContain("<p>On 2026-12-02, Mara Visser wrote:</p><blockquote>");
    const all = buildReplyDraft({
      thread: t,
      message,
      mode: "replyAll",
      myEmails: me,
      labels,
      formatDate,
    });
    expect(all.to.map((a) => a.email)).toEqual(["mara@example.org", "jonas@example.org"]);
    expect(all.cc).toEqual([]);
  });

  it("forwards with the attachments and no recipients, without doubling the prefix", () => {
    const t = thread("t-planning");
    const message = t.messages[2];
    const fwd = buildReplyDraft({
      thread: t,
      message,
      mode: "forward",
      myEmails: me,
      labels,
      formatDate,
    });
    expect(fwd.to).toEqual([]);
    expect(fwd.attachments).toHaveLength(1);
    expect(fwd.subject).toBe("Fwd: Q1 planning: agenda and pre-reads");
    const again = buildReplyDraft({
      thread: { ...t, subject: fwd.subject },
      message,
      mode: "forward",
      myEmails: me,
      labels,
      formatDate,
    });
    expect(again.subject).toBe(fwd.subject);
  });
});
