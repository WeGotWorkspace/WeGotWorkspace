import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";
import { contactsDownloadTotal } from "@/contacts-core/src/contacts-group-utils";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import {
  enqueueOutboxMutation,
  readAddressBooksSyncToken,
  readContactsBootstrapFromCache,
  readContactsColdDownload,
  readContactsPhotoPass,
  readSyncToken,
  saveContactsColdDownloadPage,
  startContactsColdDownload,
  startContactsPhotoPass,
  upsertContactCardInCache,
  writeContactsBootstrapToCache,
} from "@/lib/offline/contacts/contacts-offline-store";
import { CONTACTS_DOMAIN } from "@/lib/offline/contacts/contacts-schema";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { contactsBooksTable, contactsCardsTable } from "@/lib/offline/contacts/contacts-schema";

const username = "alice";
const session = { ...mockWorkspaceSession, user: { ...mockWorkspaceSession.user, username } };
const book = {
  id: "default",
  name: "Default",
  sortOrder: 0,
  isDefault: true,
  isSubscribed: true,
  isSharee: false,
  myRights: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: true },
} as AddressBook;
const syncAnchor = { addressBookState: "books-at-query", contactCardState: "cards-at-query" };

function card(id: string, full = id): ContactCard {
  return {
    id,
    "@type": "Card",
    version: "1.0",
    uid: `urn:uuid:${id}`,
    addressBookIds: { default: true },
    name: { "@type": "Name", isOrdered: false, full },
    state: `${id}-state`,
  } as unknown as ContactCard;
}

vi.mock("@/lib/offline/core/browser-online", () => ({
  readBrowserOnline: vi.fn(() => true),
  isServerUnreachableError: vi.fn(
    (error: unknown) => error instanceof TypeError && error.message.includes("network"),
  ),
  subscribeBrowserOnline: vi.fn(() => () => undefined),
}));

const {
  connectedContacts,
  patchAddressBook,
  pullAddressBookChanges,
  syncAllContactBooks,
  syncContactBooksAfterAddressBookChanges,
} = vi.hoisted(() => ({
  connectedContacts: vi.fn(),
  patchAddressBook: vi.fn(),
  pullAddressBookChanges: vi.fn(),
  syncAllContactBooks: vi.fn(),
  syncContactBooksAfterAddressBookChanges: vi.fn(),
}));

vi.mock("@/lib/api/wgw/contacts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/contacts")>();
  return { ...actual, connectedContacts, patchAddressBook };
});

vi.mock("@/lib/api/wgw/contacts-bootstrap", () => ({
  fetchContactsLiveBootstrap: vi.fn(),
  fetchContactCardPages: vi.fn(),
  fetchContactCardDetails: vi.fn(async () => undefined),
  fetchContactCardPhotos: vi.fn(async () => undefined),
}));

vi.mock("@/lib/api/wgw/contacts-sync", () => ({
  pullAddressBookChanges,
  syncAllContactBooks,
  syncContactBooksAfterAddressBookChanges,
}));

import {
  fetchContactCardPages,
  fetchContactCardPhotos,
  fetchContactsLiveBootstrap,
} from "@/lib/api/wgw/contacts-bootstrap";
import { runContactsPhotoPass } from "@/lib/offline/contacts/contacts-photo-pass";
import { subscribeContactsCacheChanged } from "@/lib/offline/contacts/contacts-cache-changed";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  ensureContactsDownloaded,
  fetchContactsHybridBootstrap,
  getContactsSyncRunner,
  loadContactsBootstrapForBoot,
  loadContactsBootstrapHybrid,
  readContactsCacheForBoot,
  refreshCachedContacts,
} from "@/lib/offline/contacts/contacts-hybrid-operations";

type LiveOptions = NonNullable<Parameters<typeof fetchContactsLiveBootstrap>[0]>;

/** First download that gets the query and page 1, then loses the connection. */
function stopAfterFirstPage(cardIds: string[], groupIds: string[] | null = []) {
  vi.mocked(fetchContactsLiveBootstrap).mockImplementation(async (options?: LiveOptions) => {
    await options?.onStart?.({ session, addressBooks: [book], cardIds, groupIds, syncAnchor });
    await options?.onCardPage?.({ cards: [card(cardIds[0]!)], remainingCardIds: cardIds.slice(1) });
    throw new TypeError("network error");
  });
}

/** A promise plus its resolver, to hold a request until the test lets it go. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** Empty offline store and a fresh localStorage, as on a new device. */
async function freshDevice(): Promise<void> {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
    clear: () => memory.clear(),
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("localStorage", storage);
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
  await db.outbox.clear();
  await contactsCardsTable(db).clear();
  await contactsBooksTable(db).clear();
  await db.meta.clear();
}

async function cachedIds(): Promise<string[]> {
  const cached = await readContactsBootstrapFromCache(username);
  return (cached?.data.cards ?? []).map((row) => row.id).sort();
}

describe("contacts first download, saved page by page", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    connectedContacts.mockResolvedValue({
      client: { getState: () => "state-now" },
      accountId: username,
    });
    syncContactBooksAfterAddressBookChanges.mockResolvedValue(undefined);
    pullAddressBookChanges.mockResolvedValue(undefined);
    syncAllContactBooks.mockResolvedValue(undefined);
    await freshDevice();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the pages that arrived when the first download stops halfway", async () => {
    stopAfterFirstPage(["a", "b", "c"]);

    await expect(fetchContactsHybridBootstrap()).rejects.toThrow("network error");

    expect(await cachedIds()).toEqual(["a"]);
    expect(await readContactsColdDownload(username)).toMatchObject({
      ...syncAnchor,
      remainingCardIds: ["b", "c"],
    });
    // The anchor becomes a sync token only once every card is in.
    expect(await readSyncToken(username, "default")).toBeNull();
    expect(await readAddressBooksSyncToken(username)).toBeNull();
  });

  it("next online boot fetches only the missing cards and stores the query-time anchor", async () => {
    stopAfterFirstPage(["a", "b", "c"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: ["c"] });
      await onCardPage({ cards: [card("c")], remainingCardIds: [] });
    });

    expect(await readContactsCacheForBoot(username)).toBeNull();
    const painted: number[] = [];
    const loaded = await loadContactsBootstrapForBoot((partial) => {
      painted.push(partial.data.cards.length);
    });

    expect(fetchContactCardPages).toHaveBeenCalledWith(["b", "c"], expect.any(Function), {
      lean: true,
    });
    expect(fetchContactsLiveBootstrap).toHaveBeenCalledTimes(1);
    expect(painted).toEqual([1, 2, 3]);
    expect(loaded.data.cards.map((row) => row.id).sort()).toEqual(["a", "b", "c"]);
    expect(await cachedIds()).toEqual(["a", "b", "c"]);
    expect(await readContactsColdDownload(username)).toBeNull();
    // Not "state-now": changes between the first attempt and the resume stay visible to /changes.
    expect(await readSyncToken(username, "default")).toBe("cards-at-query");
    expect(await readAddressBooksSyncToken(username)).toBe("books-at-query");
  });

  it("a resume shows All Contacts' full count from the start, groups left out", async () => {
    stopAfterFirstPage(["a", "g", "b", "c"], ["g"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    const group = { ...card("g"), kind: "group", members: {} } as unknown as ContactCard;
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [group], remainingCardIds: ["b", "c"] });
      await onCardPage({ cards: [card("b")], remainingCardIds: ["c"] });
      await onCardPage({ cards: [card("c")], remainingCardIds: [] });
    });

    const pending: (number | undefined)[] = [];
    const totals: (number | undefined)[] = [];
    await loadContactsBootstrapForBoot((partial) => {
      pending.push(partial.pendingContactCount);
      totals.push(
        contactsDownloadTotal(
          "all",
          "",
          new Set(),
          partial.data.cards,
          partial.pendingContactCount,
        ),
      );
    });

    expect(pending).toEqual([2, 2, 1, 0]);
    // Three contacts the whole way: the header does not climb page by page.
    expect(totals).toEqual([3, 3, 3, 3]);
  });

  it("a resume leaves the count unknown when the server could not tell groups apart", async () => {
    stopAfterFirstPage(["a", "b"], null);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: [] });
    });

    const pending: (number | undefined)[] = [];
    await loadContactsBootstrapForBoot((partial) => {
      pending.push(partial.pendingContactCount);
    });

    expect(pending).toEqual([undefined, undefined]);
  });

  it("offline boot shows the cards that were kept", async () => {
    stopAfterFirstPage(["a", "b"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(readBrowserOnline).mockReturnValue(false);

    const loaded = await loadContactsBootstrapForBoot();

    expect(loaded.data.cards.map((row) => row.id)).toEqual(["a"]);
    expect((await readContactsCacheForBoot(username))?.data.cards).toHaveLength(1);
    expect(fetchContactCardPages).not.toHaveBeenCalled();
  });

  it.each([
    ["the connection drops", new TypeError("network error")],
    ["the server answers 502", new Error("Bad Gateway")],
  ])("a resume where %s keeps what it has and shows it", async (_label, failure) => {
    stopAfterFirstPage(["a", "b", "c"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: ["c"] });
      throw failure;
    });

    const loaded = await loadContactsBootstrapForBoot();

    expect(loaded.data.cards.map((row) => row.id).sort()).toEqual(["a", "b"]);
    expect((await readContactsColdDownload(username))?.remainingCardIds).toEqual(["c"]);
    expect(await readSyncToken(username, "default")).toBeNull();
  });

  it("a page does not overwrite a card with unsynced local edits", async () => {
    stopAfterFirstPage(["a", "b"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    await upsertContactCardInCache(username, card("b", "Edited offline"), true);
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b", "Server copy")], remainingCardIds: [] });
    });

    const loaded = await loadContactsBootstrapForBoot();

    const b = loaded.data.cards.find((row) => row.id === "b");
    expect(b?.name?.full).toBe("Edited offline");
  });

  it("finishes the download before the first /changes after an offline open", async () => {
    stopAfterFirstPage(["a", "b"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    const order: string[] = [];
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      order.push("resume");
      await onCardPage({ cards: [card("b")], remainingCardIds: [] });
    });
    syncContactBooksAfterAddressBookChanges.mockImplementation(async () => {
      order.push(`changes since ${await readSyncToken(username, "default")}`);
    });

    await refreshCachedContacts(username);

    expect(order).toEqual(["resume", "changes since cards-at-query"]);
  });

  it("a refresh over a finished copy replaces it only at the end", async () => {
    await writeContactsBootstrapToCache(username, {
      session,
      data: { addressBooks: [book], cards: [card("old")] },
    });
    stopAfterFirstPage(["a", "b"]);

    await expect(fetchContactsHybridBootstrap()).rejects.toThrow("network error");

    expect(await cachedIds()).toEqual(["old"]);
    expect(await readContactsColdDownload(username)).toBeNull();
  });

  it("an outbox flush waits while the first download is unfinished", async () => {
    stopAfterFirstPage(["a", "b"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);

    await getContactsSyncRunner(username).flush();

    // No sync token yet: a pull now would start at "0:" and download every card again.
    expect(pullAddressBookChanges).not.toHaveBeenCalled();
    expect(syncAllContactBooks).not.toHaveBeenCalled();

    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: [] });
    });
    pullAddressBookChanges.mockImplementation(async () => {
      expect(await readAddressBooksSyncToken(username)).toBe("books-at-query");
    });
    // An edit queued offline on the partial copy goes out once the download is finished.
    patchAddressBook.mockResolvedValue(book);
    await enqueueOutboxMutation(username, {
      id: "queued-book-edit",
      domain: CONTACTS_DOMAIN,
      op: "bookUpdate",
      payload: JSON.stringify({ addressBookId: "default", patch: { isSubscribed: true } }),
    });
    await loadContactsBootstrapForBoot();

    expect(patchAddressBook).toHaveBeenCalledTimes(1);
    expect(pullAddressBookChanges).toHaveBeenCalledTimes(1);
  });

  it("a Refresh during a resume joins it instead of restarting the download", async () => {
    stopAfterFirstPage(["a", "b", "c"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    const held = gate();
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: ["c"] });
      await held.opened;
      await onCardPage({ cards: [card("c")], remainingCardIds: [] });
    });

    const resume = refreshCachedContacts(username);
    await vi.waitFor(() => expect(fetchContactCardPages).toHaveBeenCalled());
    // Refresh in the header while the resume runs; a restart would clear the saved cards.
    const refresh = loadContactsBootstrapHybrid();
    // Let the refresh read the stored copy while the resume still holds the marker.
    await new Promise((resolve) => setTimeout(resolve, 50));
    held.open();
    await Promise.all([resume, refresh.catch(() => undefined)]);

    expect(fetchContactsLiveBootstrap).toHaveBeenCalledTimes(1);
    expect(fetchContactCardPages).toHaveBeenCalledTimes(1);
    expect(await cachedIds()).toEqual(["a", "b", "c"]);
    expect(await readContactsColdDownload(username)).toBeNull();
    expect(await readSyncToken(username, "default")).toBe("cards-at-query");
  });

  it("a resume never finishes a download that another one took over", async () => {
    stopAfterFirstPage(["a", "b", "c"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      // Another tab restarts the download with a new anchor while this one runs.
      await startContactsColdDownload(username, session, [book], {
        id: "other-download",
        addressBookState: "books-later",
        contactCardState: "cards-later",
        remainingCardIds: ["x", "y"],
      });
      await onCardPage({ cards: [card("b")], remainingCardIds: ["c"] });
      await onCardPage({ cards: [card("c")], remainingCardIds: [] });
    });

    await loadContactsBootstrapForBoot();

    // The other download still owns the copy: its ids and anchor stay, no token is stored.
    expect(await readContactsColdDownload(username)).toMatchObject({
      id: "other-download",
      contactCardState: "cards-later",
      remainingCardIds: ["x", "y"],
    });
    expect(await readSyncToken(username, "default")).toBeNull();
    expect(await readAddressBooksSyncToken(username)).toBeNull();
  });

  it("a full download over an unfinished copy resumes it instead of replacing it", async () => {
    stopAfterFirstPage(["a", "b", "c"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(fetchContactsLiveBootstrap).mockClear();
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b"), card("c")], remainingCardIds: [] });
    });

    await fetchContactsHybridBootstrap();

    expect(fetchContactsLiveBootstrap).not.toHaveBeenCalled();
    expect(fetchContactCardPages).toHaveBeenCalledWith(["b", "c"], expect.any(Function), {
      lean: true,
    });
    expect(await cachedIds()).toEqual(["a", "b", "c"]);
  });

  it("a finished first download does not clear and rewrite the pages it saved", async () => {
    const clears: string[] = [];
    vi.mocked(fetchContactsLiveBootstrap).mockImplementation(async (options?: LiveOptions) => {
      await options?.onStart?.({
        session,
        addressBooks: [book],
        cardIds: ["a", "b"],
        groupIds: [],
        syncAnchor,
      });
      await options?.onCardPage?.({ cards: [card("a")], remainingCardIds: ["b"] });
      await options?.onCardPage?.({ cards: [card("b")], remainingCardIds: [] });
      // From here a clear followed by a rewrite could lose saved cards on a tab close.
      vi.spyOn(IDBObjectStore.prototype, "clear").mockImplementation(function (
        this: IDBObjectStore,
      ) {
        clears.push(this.name);
        throw new Error("cleared after the last page");
      });
      return { session, data: { addressBooks: [book], cards: [card("a"), card("b")] }, syncAnchor };
    });

    await fetchContactsHybridBootstrap();
    vi.restoreAllMocks();

    expect(clears).toEqual([]);
    expect(await cachedIds()).toEqual(["a", "b"]);
    expect(await readContactsColdDownload(username)).toBeNull();
    expect(await readSyncToken(username, "default")).toBe("cards-at-query");
  });
});

const photo = (blobId: string) =>
  ({ p1: { "@type": "Media", kind: "photo", blobId } }) as unknown as ContactCard["media"];

async function cachedCard(id: string): Promise<ContactCard | undefined> {
  return (await readContactsBootstrapFromCache(username))?.data.cards.find((row) => row.id === id);
}

/** A first download of `ids` in one photo-less page each, start to finish. */
function downloadInPages(ids: string[]) {
  vi.mocked(fetchContactsLiveBootstrap).mockImplementation(async (options?: LiveOptions) => {
    await options?.onStart?.({
      session,
      addressBooks: [book],
      cardIds: ids,
      groupIds: [],
      syncAnchor,
    });
    for (const [index, id] of ids.entries()) {
      await options?.onCardPage?.({ cards: [card(id)], remainingCardIds: ids.slice(index + 1) });
    }
    return {
      session,
      data: { addressBooks: [book], cards: ids.map((id) => card(id)) },
      syncAnchor,
    };
  });
}

describe("contacts photo pass after a photo-less first download", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    vi.mocked(fetchContactCardPhotos).mockResolvedValue(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await freshDevice();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("fetches the photos once every card is in, and saves them to the cards", async () => {
    downloadInPages(["a", "b"]);
    const order: string[] = [];
    vi.mocked(fetchContactCardPhotos).mockImplementation(async (ids, onPage) => {
      order.push(`photos for ${ids.join(",")}`);
      await onPage({
        photos: [
          { id: "a", state: "a-state", media: photo("blob-a") },
          { id: "b", state: "b-state" },
        ],
        remainingCardIds: [],
      });
    });

    const loaded = await fetchContactsHybridBootstrap();
    order.push(`download done with ${loaded.data.cards.length} cards`);
    await runContactsPhotoPass(username);

    // The photo-less list opens first (initials); the photos follow.
    expect(loaded.data.cards.every((row) => !row.media)).toBe(true);
    expect(order).toEqual(["download done with 2 cards", "photos for a,b"]);
    expect((await cachedCard("a"))?.media).toEqual(photo("blob-a"));
    expect((await cachedCard("b"))?.media).toBeUndefined();
    expect(await readContactsPhotoPass(username)).toEqual([]);
  });

  it("a pass replaced mid-page leaves the new list in place, and that list is fetched", async () => {
    downloadInPages(["a", "b", "c"]);
    const inFirstPage = gate();
    const letFirstPageFinish = gate();
    const fetched: string[][] = [];
    vi.mocked(fetchContactCardPhotos).mockImplementation(async (ids, onPage, signal) => {
      fetched.push(ids);
      if (fetched.length === 1) {
        inFirstPage.open();
        await letFirstPageFinish.opened;
        await onPage({ photos: [{ id: "a", state: "a-state" }], remainingCardIds: ["b", "c"] });
        // The second page would come next; a replaced pass stops before it.
        if (signal?.aborted) throw new DOMException("Background sync aborted", "AbortError");
        await onPage({ photos: [{ id: "b", state: "b-state" }], remainingCardIds: [] });
        return;
      }
      await onPage({
        photos: ids.map((id) => ({ id, state: `${id}-state`, media: photo(`blob-${id}`) })),
        remainingCardIds: [],
      });
    });

    await fetchContactsHybridBootstrap();
    const pass = runContactsPhotoPass(username);
    await inFirstPage.opened;
    // A Refresh installs a new list while the first page is still being saved.
    await startContactsPhotoPass(username, ["c", "d"]);
    letFirstPageFinish.open();
    await pass;

    expect(fetched).toEqual([
      ["a", "b", "c"],
      ["c", "d"],
    ]);
    expect((await cachedCard("c"))?.media).toEqual(photo("blob-c"));
    expect(await readContactsPhotoPass(username)).toEqual([]);
  });

  it("another tab waits for the running pass instead of skipping a newer list", async () => {
    downloadInPages(["a"]);
    await fetchContactsHybridBootstrap();
    await runContactsPhotoPass(username);
    vi.mocked(fetchContactCardPhotos).mockClear();
    // Another tab holds the photo-pass lock.
    const otherTabDone = gate();
    let otherHolds: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      otherHolds = resolve;
    });
    const otherTab = navigator.locks.request(`wgw.contacts.photoPass/${username}`, async () => {
      otherHolds();
      await otherTabDone.opened;
    });
    await holding;
    await startContactsPhotoPass(username, ["a"]);
    vi.mocked(fetchContactCardPhotos).mockImplementation(async (ids, onPage) => {
      await onPage({ photos: [{ id: "a", state: "a-state" }], remainingCardIds: [] });
    });

    const pass = runContactsPhotoPass(username);
    otherTabDone.open();
    await otherTab;
    await pass;

    expect(vi.mocked(fetchContactCardPhotos).mock.calls.map(([ids]) => ids)).toEqual([["a"]]);
    expect(await readContactsPhotoPass(username)).toEqual([]);
  });

  it("an unfinished download fetches no photos yet", async () => {
    stopAfterFirstPage(["a", "b"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    await runContactsPhotoPass(username);

    expect(fetchContactCardPhotos).not.toHaveBeenCalled();
    expect(await readContactsPhotoPass(username)).toEqual([]);
  });

  it("a photo pass stopped halfway goes on from the ids left on the next boot", async () => {
    downloadInPages(["a", "b"]);
    vi.mocked(fetchContactCardPhotos).mockImplementationOnce(async (_ids, onPage) => {
      await onPage({
        photos: [{ id: "a", state: "a-state", media: photo("blob-a") }],
        remainingCardIds: ["b"],
      });
      throw new TypeError("network error");
    });
    await fetchContactsHybridBootstrap();
    await runContactsPhotoPass(username);
    expect(await readContactsPhotoPass(username)).toEqual(["b"]);

    vi.mocked(fetchContactCardPhotos).mockImplementationOnce(async (ids, onPage) => {
      expect(ids).toEqual(["b"]);
      await onPage({
        photos: [{ id: "b", state: "b-state", media: photo("blob-b") }],
        remainingCardIds: [],
      });
    });
    await loadContactsBootstrapForBoot();
    await runContactsPhotoPass(username);

    expect(fetchContactCardPhotos).toHaveBeenCalledTimes(2);
    expect((await cachedCard("a"))?.media).toEqual(photo("blob-a"));
    expect((await cachedCard("b"))?.media).toEqual(photo("blob-b"));
    expect(await readContactsPhotoPass(username)).toEqual([]);
  });

  it("keeps a card whose stored version differs or that has local edits as it is", async () => {
    downloadInPages(["a", "b"]);
    await fetchContactsHybridBootstrap();
    await upsertContactCardInCache(username, card("b", "Edited offline"), true);
    vi.mocked(fetchContactCardPhotos).mockImplementation(async (_ids, onPage) => {
      await onPage({
        photos: [
          // Changed on the server since the download: the live sync fetches it whole.
          { id: "a", state: "a-state-2", media: photo("blob-new") },
          { id: "b", state: "b-state", media: photo("blob-b") },
        ],
        remainingCardIds: [],
      });
    });

    await runContactsPhotoPass(username);

    expect((await cachedCard("a"))?.media).toBeUndefined();
    expect((await cachedCard("b"))?.media).toBeUndefined();
    expect((await cachedCard("b"))?.name?.full).toBe("Edited offline");
  });

  it("tells the open views to re-read the cache after a page with photos", async () => {
    downloadInPages(["a"]);
    const heard = vi.fn();
    await fetchContactsHybridBootstrap();
    const stop = subscribeContactsCacheChanged(username, heard);
    vi.mocked(fetchContactCardPhotos).mockImplementation(async (_ids, onPage) => {
      await onPage({
        photos: [{ id: "a", state: "a-state", media: photo("blob-a") }],
        remainingCardIds: [],
      });
    });

    await runContactsPhotoPass(username);
    stop();

    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("a refresh over a stored copy keeps the photos of unchanged cards until the pass", async () => {
    await writeContactsBootstrapToCache(username, {
      session,
      data: {
        addressBooks: [book],
        cards: [
          { ...card("a"), media: photo("blob-a") },
          { ...card("b"), media: photo("blob-b-old") },
        ],
      },
    });
    vi.mocked(fetchContactsLiveBootstrap).mockResolvedValue({
      session,
      data: { addressBooks: [book], cards: [card("a"), { ...card("b"), state: "b-state-2" }] },
      syncAnchor,
    });

    const loaded = await fetchContactsHybridBootstrap();
    await runContactsPhotoPass(username);

    const byId = new Map(loaded.data.cards.map((row) => [row.id, row]));
    expect(byId.get("a")?.media).toEqual(photo("blob-a"));
    // b changed: its old photo may be gone; initials until the pass brings the new one.
    expect(byId.get("b")?.media).toBeUndefined();
    // Only b goes to the photo pass: a kept its unchanged photo, so a Refresh
    // does not download every photo again.
    expect(vi.mocked(fetchContactCardPhotos).mock.calls[0]?.[0]).toEqual(["b"]);
  });

  it("an offline boot fetches no photos", async () => {
    downloadInPages(["a"]);
    vi.mocked(fetchContactCardPhotos).mockRejectedValueOnce(new TypeError("network error"));
    await fetchContactsHybridBootstrap();
    await runContactsPhotoPass(username);
    const callsOnline = vi.mocked(fetchContactCardPhotos).mock.calls.length;
    vi.mocked(readBrowserOnline).mockReturnValue(false);

    await loadContactsBootstrapForBoot();
    await runContactsPhotoPass(username);

    expect(vi.mocked(fetchContactCardPhotos).mock.calls.length).toBe(callsOnline);
    expect(await readContactsPhotoPass(username)).toEqual(["a"]);
  });
});

describe("one first download per browser", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    vi.mocked(fetchContactCardPhotos).mockResolvedValue(undefined);
    await freshDevice();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a second tab that starts while the first downloads waits and reads that copy", async () => {
    const pageGate = gate();
    vi.mocked(fetchContactsLiveBootstrap).mockImplementation(async (options?: LiveOptions) => {
      await options?.onStart?.({
        session,
        addressBooks: [book],
        cardIds: ["a", "b"],
        groupIds: [],
        syncAnchor,
      });
      await options?.onCardPage?.({ cards: [card("a")], remainingCardIds: ["b"] });
      await pageGate.opened;
      await options?.onCardPage?.({ cards: [card("b")], remainingCardIds: [] });
      return { session, data: { addressBooks: [book], cards: [card("a"), card("b")] }, syncAnchor };
    });

    // Contacts (or Calendar) in one tab, and another app's tab right after it.
    const first = fetchContactsHybridBootstrap();
    const second = fetchContactsHybridBootstrap();
    pageGate.open();
    const [, joined] = await Promise.all([first, second]);

    expect(fetchContactsLiveBootstrap).toHaveBeenCalledTimes(1);
    expect(fetchContactCardPages).not.toHaveBeenCalled();
    expect(joined.data.cards.map((row) => row.id).sort()).toEqual(["a", "b"]);
  });

  it("a tab that gets the lock never waits on its own queued resume (no deadlock)", async () => {
    // Tab B runs the first download and holds the lock.
    const bCloses = gate();
    let bHolds: () => void = () => undefined;
    const bHolding = new Promise<void>((resolve) => {
      bHolds = resolve;
    });
    const tabB = navigator.locks.request("wgw.contacts.firstDownload", async () => {
      bHolds();
      await bCloses.opened;
    });
    await bHolding;

    // 1. In this tab, a Calendar search before B saved anything queues for the lock.
    const search = fetchContactsHybridBootstrap();
    // 2. B saves its first page.
    await startContactsColdDownload(username, session, [book], {
      id: "download-b",
      ...syncAnchor,
      remainingCardIds: ["a", "b"],
      groupIds: [],
    });
    await saveContactsColdDownloadPage(username, "download-b", [card("a")], ["b"]);
    // 3. This tab switches to Contacts: its boot starts a resume, which queues for the lock too.
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: [] });
    });
    const boot = loadContactsBootstrapForBoot();
    await vi.waitFor(async () => {
      const queued = (await navigator.locks.query()).pending ?? [];
      expect(queued.filter((lock) => lock.name === "wgw.contacts.firstDownload")).toHaveLength(2);
    });
    // 4. B closes before it finished.
    bCloses.open();
    await tabB;

    // 5. The search gets the lock first and resumes; the boot's resume then finds it done.
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("deadlock: the first-download lock was never released")),
        2_000,
      ),
    );
    const [fromSearch, fromBoot] = await Promise.race([Promise.all([search, boot]), timeout]);

    expect(fetchContactsLiveBootstrap).not.toHaveBeenCalled();
    expect(fetchContactCardPages).toHaveBeenCalledTimes(1);
    expect(fromSearch.data.cards.map((row) => row.id).sort()).toEqual(["a", "b"]);
    expect(fromBoot.data.cards.map((row) => row.id).sort()).toEqual(["a", "b"]);
    expect(await readContactsColdDownload(username)).toBeNull();
  });

  it("a copy with another tab's marker is never refreshed while that tab holds the lock", async () => {
    const aCloses = gate();
    let aHolds: () => void = () => undefined;
    const aHolding = new Promise<void>((resolve) => {
      aHolds = resolve;
    });
    const tabA = navigator.locks.request("wgw.contacts.firstDownload", async () => {
      aHolds();
      await aCloses.opened;
    });
    await aHolding;
    await startContactsColdDownload(username, session, [book], {
      id: "download-a",
      ...syncAnchor,
      remainingCardIds: ["a"],
      groupIds: [],
    });
    await saveContactsColdDownloadPage(username, "download-a", [card("a")], []);

    const waiter = fetchContactsHybridBootstrap();
    await vi.waitFor(async () => {
      const queued = (await navigator.locks.query()).pending ?? [];
      expect(queued.filter((lock) => lock.name === "wgw.contacts.firstDownload")).toHaveLength(1);
    });

    expect(fetchContactsLiveBootstrap).not.toHaveBeenCalled();
    expect((await readContactsColdDownload(username))?.id).toBe("download-a");

    aCloses.open();
    await tabA;
    // A closed with the marker still set: the waiter resumes that download.
    const result = await waiter;

    expect(fetchContactsLiveBootstrap).not.toHaveBeenCalled();
    expect(result.data.cards.map((row) => row.id)).toEqual(["a"]);
  });

  it("every saved page tells the open views to re-read the cache", async () => {
    downloadInPages(["a", "b"]);
    const heard = vi.fn();
    const stop = subscribeContactsCacheChanged(username, heard);

    await fetchContactsHybridBootstrap();
    stop();

    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("ensureContactsDownloaded leaves a complete copy alone and finishes an unfinished one", async () => {
    downloadInPages(["a"]);
    await fetchContactsHybridBootstrap();
    vi.mocked(fetchContactsLiveBootstrap).mockClear();

    await ensureContactsDownloaded();
    expect(fetchContactsLiveBootstrap).not.toHaveBeenCalled();
    expect(fetchContactCardPages).not.toHaveBeenCalled();

    await freshDevice();
    stopAfterFirstPage(["a", "b"]);
    await fetchContactsHybridBootstrap().catch(() => undefined);
    vi.mocked(fetchContactsLiveBootstrap).mockClear();
    vi.mocked(fetchContactCardPages).mockImplementation(async (_ids, onCardPage) => {
      await onCardPage({ cards: [card("b")], remainingCardIds: [] });
    });

    await ensureContactsDownloaded();

    expect(fetchContactsLiveBootstrap).not.toHaveBeenCalled();
    expect(fetchContactCardPages).toHaveBeenCalledWith(["b"], expect.any(Function), { lean: true });
    expect(await cachedIds()).toEqual(["a", "b"]);
  });
});
