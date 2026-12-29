import type { MailAddress, MailThread, MailUIData } from "@/lib/models/mail-types";
import { createMailSeedData, MAIL_ME, MAIL_SEED_NOW } from "./mail-seed";

const SENDERS: MailAddress[] = [
  { name: "Priya Nair", email: "priya@example.org" },
  { name: "Sam de Boer", email: "sam@example.org" },
  { name: "Jonas Keller", email: "jonas@example.org" },
  { name: "Mara Visser", email: "mara@example.org" },
  { name: "Bright Labs Billing", email: "billing@brightlabs.example" },
  { name: "Field Notes", email: "digest@fieldnotes.example" },
];
const SUBJECTS = [
  "Weekly sync",
  "Invoice",
  "Re: Design review",
  "Travel plans",
  "Newsletter",
  "Question",
];
const TAGS = ["finance", "travel", "newsletters", "follow-up"];

/** A deterministic big inbox (no randomness, so stories and tests read the same every run). */
export function createLargeMailSeedData(threadCount = 20_000): MailUIData {
  const base = createMailSeedData();
  const start = Date.parse(MAIL_SEED_NOW);
  const threads: MailThread[] = [];
  for (let i = 0; i < threadCount; i += 1) {
    const from = SENDERS[i % SENDERS.length];
    const count = 1 + (i % 4 === 0 ? 2 : 0);
    const messages = Array.from({ length: count }, (_, m) => ({
      id: `big-${i}-${m}`,
      from: m % 2 === 0 ? from : MAIL_ME,
      to: m % 2 === 0 ? [MAIL_ME] : [from],
      cc: [],
      date: new Date(start - (i * 7 + (count - m)) * 60_000).toISOString(),
      body: [`Message ${m + 1} of conversation ${i + 1}.`],
      attachments:
        i % 9 === 0 && m === 0
          ? [{ id: `a-${i}`, name: "file.pdf", sizeBytes: 1200, contentType: "application/pdf" }]
          : [],
      unread: i % 5 === 0 && m === count - 1,
    }));
    threads.push({
      id: `big-${i}`,
      accountId: "me",
      mailboxId: "me:inbox",
      subject: `${SUBJECTS[i % SUBJECTS.length]} #${i + 1}`,
      messages,
      starred: i % 11 === 0,
      tags: i % 7 === 0 ? [TAGS[i % TAGS.length]] : [],
      snoozedUntil: null,
    });
  }
  return { ...base, threads };
}
