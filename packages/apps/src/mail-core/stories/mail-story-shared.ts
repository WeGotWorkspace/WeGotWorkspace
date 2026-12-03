import { createMailAppBootstrap } from "@/lib/api/mock/mail-bootstrap";
import { createMockMailOperations } from "@/lib/api/mock/mail-mock-operations";
import { MAIL_SEED_NOW } from "@/lib/api/mock/mail-seed";
import { withStoryDraftRooms } from "./mail-story-room";
import { defaultMailLabels } from "@/mail-core/src/mail-labels";

export const mailBootstrap = createMailAppBootstrap();

/** Writes succeed at once; the controller holds the state. */
export const mailStoryOperations = withStoryDraftRooms(createMockMailOperations());

/** The demo clock, so dates and snooze choices read the same every run. */
export const mailStoryNow = new Date(MAIL_SEED_NOW);

export const L = defaultMailLabels;

export const mailStoryMyEmails: ReadonlySet<string> = new Set(
  mailBootstrap.data.accounts.map((account) => account.address.toLowerCase()),
);

export function storyThread(id: string) {
  const found = mailBootstrap.data.threads.find((thread) => thread.id === id);
  if (!found) throw new Error(`Unknown story thread ${id}`);
  return found;
}
