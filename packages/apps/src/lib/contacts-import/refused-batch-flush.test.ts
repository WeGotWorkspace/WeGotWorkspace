import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactsAppBootstrap } from "@/lib/api/mock/contacts-bootstrap";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { writeContactsBootstrapToCache } from "@/lib/offline/contacts/contacts-offline-store";
import { flushContactsOutbox } from "@/lib/offline/contacts/contacts-outbox-flush";
import { OUTBOX_CREATE_BATCH } from "@/lib/local-import/types";
import { CONTACTS_DOMAIN } from "@/lib/offline/contacts/contacts-schema";
import { dbFor } from "./import-record";

const username = "refused-batch-user";
const { setContactCards, pullAddressBookChanges } = vi.hoisted(() => ({
  setContactCards: vi.fn(),
  pullAddressBookChanges: vi.fn(),
}));

vi.mock("@/lib/api/wgw/contacts", () => ({
  getCard: vi.fn(),
  patchAddressBook: vi.fn(),
  listAddressBooks: vi.fn().mockResolvedValue([]),
  connectedContacts: async () => ({ contacts: { setContactCards }, accountId: "acc" }),
  contactsJmapClient: () => ({ isConnected: false }),
}));
vi.mock("@/lib/api/wgw/contacts-set", () => ({
  contactCardSet: vi.fn(),
  ContactStateMismatchError: class extends Error {},
}));
vi.mock("@/lib/api/wgw/contacts-sync", () => ({
  pullAddressBookChanges,
  syncAllContactBooks: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/offline/core/background-sync-pacer", () => ({
  backgroundSyncPacer: () => ({
    acquire: async () => undefined,
    reportSuccess: () => undefined,
    reportRateLimited: () => undefined,
  }),
  isRateLimitedError: () => false,
  retryAfterMsFromError: () => 0,
}));

const bootstrap = {
  session: mockWorkspaceSession,
  data: {
    addressBooks: [
      {
        id: "default",
        name: "Default",
        sortOrder: 0,
        isDefault: true,
        isSubscribed: true,
        isSharee: false,
        myRights: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: true },
      },
    ],
    cards: [],
  },
} satisfies ContactsAppBootstrap;

async function queueBatch(): Promise<void> {
  const db = dbFor(username);
  await db.outbox.put({
    id: "batch-1",
    domain: CONTACTS_DOMAIN,
    op: OUTBOX_CREATE_BATCH,
    payload: JSON.stringify({ importId: "i1", ids: [] }),
    createdAt: Date.now(),
    retries: 0,
  });
}

describe("flushContactsOutbox with an import batch", () => {
  beforeEach(async () => {
    pullAddressBookChanges.mockReset().mockResolvedValue(undefined);
    setContactCards.mockReset();
    await dbFor(username).outbox.clear();
    await writeContactsBootstrapToCache(username, bootstrap);
  });

  it("reaches the pull when the batch row is gone (settled or dropped)", async () => {
    await queueBatch(); // an empty batch is dropped by the sender: nothing left to send
    await flushContactsOutbox(username);
    expect(pullAddressBookChanges).toHaveBeenCalled();
  });

  it("does not hold the pull behind a batch that already failed and waits for its retry", async () => {
    await queueBatch();
    await dbFor(username).outbox.update("batch-1", { lastError: "offline", retries: 3 });
    await flushContactsOutbox(username);
    expect(pullAddressBookChanges).toHaveBeenCalled();
  });
});
