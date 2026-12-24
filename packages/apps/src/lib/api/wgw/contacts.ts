import { WgwAppDisabledError } from "@/lib/api/wgw/app-disabled-error";
import { ApiError } from "@/lib/api/api-error";
import type {
  AddressBook,
  ContactCard,
  ContactCardImportResponse,
} from "@wgw/openapi-types/contacts-types";
import type { AddressBookMutationPatch } from "@/lib/models/contacts-types";
import { contactCardToVCard } from "@/lib/models/contacts-vcard-export";
import type { ContactsAppBootstrap } from "@/lib/api/mock/contacts-bootstrap";
import {
  parseApiErrorJson,
  wgwApiBaseUrl,
  wgwErrorMessageFromBody,
  wgwFetch,
  wgwFetchPrincipal,
  wgwLooksLikeHtml,
  wgwReadJson,
  wgwSettingsStateRead,
  wgwReadJsonFailureMessage,
} from "@/lib/api/wgw/http";
import { isFetchNetworkError } from "@/lib/offline/core/browser-online";
import { backgroundSyncPacer } from "@/lib/offline/core/background-sync-pacer";
import {
  CONTACTS_CAPABILITY,
  JmapClient,
  JmapContactsClient,
  JmapMethodError,
  type ChangesResponse,
  type JmapAddressBook,
  type JmapContactCard,
} from "@/lib/jmap-client";
import {
  cachedCollectionAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";

export class ContactsRequestError extends ApiError {}

/**
 * JmapClient fetches sessionUrl and the session's absolute apiUrl verbatim;
 * this bridge routes both through wgwFetch (bearer + refresh) by reducing the
 * URL back to an API-relative path.
 */
function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, window.location.origin);
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

function interpolateJmapUrl(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(vars[key] ?? ""));
}

let cachedClient: JmapClient | null = null;
/** Serialize vCard import POSTs — php -S / Apache reset when two large bodies overlap. */
let importVcardsTail: Promise<void> = Promise.resolve();

function enqueueImportVcards<T>(job: () => Promise<T>): Promise<T> {
  const run = importVcardsTail.then(job, job);
  importVcardsTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function createContactsJmapClient(): JmapClient {
  return new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
}

export function contactsJmapClient(): JmapClient {
  if (!cachedClient) {
    cachedClient = createContactsJmapClient();
  }
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetContactsJmapClientForTests(): void {
  cachedClient = null;
  importVcardsTail = Promise.resolve();
}

export async function connectedContacts(client: JmapClient = contactsJmapClient()): Promise<{
  contacts: JmapContactsClient;
  accountId: string;
  client: JmapClient;
}> {
  if (!client.isConnected) {
    await client.connect();
  }
  return {
    contacts: new JmapContactsClient(client),
    accountId: client.primaryAccountId(CONTACTS_CAPABILITY),
    client,
  };
}

export function isCannotCalculateChanges(error: unknown): boolean {
  return error instanceof JmapMethodError && error.errorType === "cannotCalculateChanges";
}

export function isContactsNotFound(error: unknown): boolean {
  return error instanceof ContactsRequestError && error.status === 404;
}

export async function patchAddressBook(
  addressBookId: string,
  patch: AddressBookMutationPatch,
  _opts?: { signal?: AbortSignal },
): Promise<AddressBook> {
  const before = cachedCollectionAudience("contacts", [addressBookId]);
  const { contacts, accountId } = await connectedContacts();
  await contacts.setAddressBooks({
    accountId,
    update: { [addressBookId]: patch },
  });
  const book = await getAddressBook(addressBookId);
  wakeAfterCollectionWrite([before], { shareWith: book.shareWith });
  return book;
}

function toAddressBook(book: JmapAddressBook): AddressBook {
  return book as AddressBook;
}

function toContactCard(card: JmapContactCard): ContactCard {
  return card as ContactCard;
}

export async function listAddressBooks(_opts?: { signal?: AbortSignal }): Promise<AddressBook[]> {
  const { contacts, accountId } = await connectedContacts();
  const response = await contacts.getAddressBooks(accountId);
  return response.list.map(toAddressBook);
}

export async function getAddressBook(
  addressBookId: string,
  _opts?: { signal?: AbortSignal },
): Promise<AddressBook> {
  const { contacts, accountId } = await connectedContacts();
  const response = await contacts.getAddressBooks(accountId, [addressBookId]);
  const book = response.list[0];
  if (!book) {
    throw new ContactsRequestError(`AddressBook/get did not return ${addressBookId}`, 404);
  }
  return toAddressBook(book);
}

export async function listCards(opts?: {
  addressBookId?: string;
  signal?: AbortSignal;
}): Promise<ContactCard[]> {
  const { contacts, accountId } = await connectedContacts();
  const response = await contacts.getContactCardsByQuery(
    accountId,
    opts?.addressBookId ? { inAddressBook: opts.addressBookId } : undefined,
  );
  return response.list.map(toContactCard);
}

export async function getCard(
  cardId: string,
  _opts?: { signal?: AbortSignal },
): Promise<ContactCard> {
  const { contacts, accountId } = await connectedContacts();
  const response = await contacts.getContactCards(accountId, [cardId]);
  const card = response.list[0];
  if (!card) {
    throw new ContactsRequestError(`ContactCard/get did not return ${cardId}`, 404);
  }
  return toContactCard(card);
}

/**
 * One ContactCard/get page of cards by id. `paced` waits for a background sync
 * slot first, for every page after a run's first. Ids the server no longer has
 * are left out.
 */
export async function getCards(
  cardIds: readonly string[],
  opts?: { signal?: AbortSignal; paced?: boolean },
): Promise<ContactCard[]> {
  if (cardIds.length === 0) return [];
  if (opts?.paced) await backgroundSyncPacer().acquire(opts.signal);
  const { contacts, accountId } = await connectedContacts();
  const response = await contacts.getContactCards(accountId, [...cardIds]);
  return response.list.map(toContactCard);
}

export async function addressBookChanges(
  sinceState: string,
  _opts?: { signal?: AbortSignal },
): Promise<ChangesResponse> {
  const { contacts, accountId } = await connectedContacts();
  return contacts.addressBookChanges(accountId, sinceState);
}

export async function contactCardChanges(
  sinceState: string,
  _opts?: { signal?: AbortSignal },
): Promise<ChangesResponse> {
  const { contacts, accountId } = await connectedContacts();
  return contacts.contactCardChanges(accountId, sinceState);
}

export async function downloadContactBlob(
  blobId: string,
  opts?: { name?: string; type?: string; signal?: AbortSignal },
): Promise<Response> {
  const { client, accountId } = await connectedContacts();
  const path = interpolateJmapUrl(client.session.downloadUrl, {
    accountId,
    blobId,
    name: opts?.name ?? "photo",
    type: opts?.type ?? "application/octet-stream",
  });
  return wgwFetch(toApiRelativePath(path), { method: "GET", signal: opts?.signal });
}

export async function uploadContactBlob(
  body: Blob,
  opts?: { type?: string; signal?: AbortSignal },
): Promise<{ blobId: string; size: number; type: string }> {
  const { client, accountId } = await connectedContacts();
  const path = interpolateJmapUrl(client.session.uploadUrl, { accountId });
  const contentType = opts?.type ?? body.type ?? "application/octet-stream";
  const res = await wgwFetch(toApiRelativePath(path), {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
    signal: opts?.signal,
  });
  if (!res.ok) {
    throw new ContactsRequestError(`POST /jmap/upload failed (${res.status})`, res.status);
  }
  return (await wgwReadJson(res)) as { blobId: string; size: number; type: string };
}

/** Client-side JSContact → vCard. Does not call GET …/vcf. */
export async function downloadCardVcf(
  cardId: string,
  opts?: { signal?: AbortSignal },
): Promise<string> {
  const card = await getCard(cardId, opts);
  return contactCardToVCard(card);
}

export async function importVcards(
  vcardText: string,
  opts?: { addressBookId: string; signal?: AbortSignal },
): Promise<ContactCardImportResponse> {
  return enqueueImportVcards(() => importVcardsOnce(vcardText, opts));
}

async function importVcardsOnce(
  vcardText: string,
  opts?: { addressBookId: string; signal?: AbortSignal },
): Promise<ContactCardImportResponse> {
  if (!opts?.addressBookId) {
    throw new ContactsRequestError("addressBookId is required for vCard import", 400);
  }
  if (typeof vcardText !== "string" || vcardText.trim() === "") {
    throw new ContactsRequestError("vCard body is required.", 400);
  }
  const query = `?addressBookId=${encodeURIComponent(opts.addressBookId)}`;
  const body = new Blob([vcardText], { type: "text/vcard" });
  try {
    const res = await wgwFetch(`/contacts/cards/import${query}`, {
      method: "POST",
      headers: { "Content-Type": "text/vcard", Accept: "application/json" },
      body,
      signal: opts.signal,
    });
    const result = await readContactCardImportResponse(res);
    wakeAfterCollectionWrite([cachedCollectionAudience("contacts", [opts.addressBookId])]);
    return result;
  } catch (error) {
    if (error instanceof ContactsRequestError) throw error;
    if (isFetchNetworkError(error)) {
      throw new ContactsRequestError(
        error instanceof Error && error.message.trim() ? error.message.trim() : "Failed to fetch",
        0,
      );
    }
    throw error;
  }
}

function isContactCardImportResponse(value: unknown): value is ContactCardImportResponse {
  if (value == null || typeof value !== "object") return false;
  return Array.isArray((value as ContactCardImportResponse).list);
}

/**
 * 2xx + JSON list is success; 2xx empty/text is accepted; HTML or error JSON is not.
 * A 400 with the list/errors body is the per-card result of a request that
 * created nothing (every card failed or was already in the book), not a
 * request failure: the caller reads each card's error.
 */
export async function readContactCardImportResponse(
  res: Pick<Response, "ok" | "status" | "statusText" | "text">,
): Promise<ContactCardImportResponse> {
  const text = await res.text();
  const parsed = parseApiErrorJson(text);
  if (isContactCardImportResponse(parsed)) {
    const perCardResult = res.status === 400 && Array.isArray(parsed.errors);
    if (!res.ok && !perCardResult) {
      const detail = wgwErrorMessageFromBody(text, res.status, res.statusText);
      throw new ContactsRequestError(detail, res.status);
    }
    return {
      list: parsed.list,
      errors: Array.isArray(parsed.errors) ? parsed.errors : [],
    };
  }
  const errorMessage =
    parsed == null
      ? null
      : typeof parsed.error === "string" && parsed.error.trim()
        ? parsed.error.trim()
        : typeof parsed.message === "string" && parsed.message.trim()
          ? parsed.message.trim()
          : typeof parsed.code === "string" && parsed.code.trim()
            ? parsed.code.trim()
            : null;
  if (errorMessage) {
    const status = parsed?.code === "post_too_large" && res.status < 400 ? 413 : res.status;
    throw new ContactsRequestError(errorMessage, status);
  }
  if (!res.ok) {
    throw new ContactsRequestError(
      wgwErrorMessageFromBody(text, res.status, res.statusText),
      res.status,
    );
  }
  if (!text.trim()) {
    return { list: [], errors: [] };
  }
  if (wgwLooksLikeHtml(text)) {
    throw new ContactsRequestError(wgwReadJsonFailureMessage(text, res.status), res.status);
  }
  return { list: [], errors: [] };
}

/**
 * State strings to store for the next `/changes` call.
 * ContactCard state is taken at query time (empty ContactCard/get in the
 * same batch), not from the last card page. A change while pages download
 * must stay visible to `/changes`. Replaying a change is safe; skipping
 * one is not.
 */
export type ContactsBootstrapSyncAnchor = {
  addressBookState: string;
  contactCardState: string;
};

export type ContactsLiveBootstrap = ContactsAppBootstrap & {
  syncAnchor?: ContactsBootstrapSyncAnchor;
};

/** Query result of a first download, before the first card page. */
export type ContactsDownloadStart = {
  session: ContactsAppBootstrap["session"];
  addressBooks: AddressBook[];
  /** Every card id the query returned, in page order. */
  cardIds: string[];
  /** Group card ids, so a resumed download can count contacts; null when unknown. */
  groupIds: string[] | null;
  syncAnchor: ContactsBootstrapSyncAnchor;
};

/** One card page: the cards in it and the query ids not requested yet. */
export type ContactsCardPage = {
  cards: ContactCard[];
  remainingCardIds: string[];
};

/** Load address books and cards from the configured WeGotWorkspace API. */
export async function fetchContactsLiveBootstrap(options?: {
  /**
   * First download of a device with no copy: lean cards (name, emails and what
   * the list needs) in pages of 500. The caller stores them as partial cards.
   */
  lean?: boolean;
  /** First card page (and each later page) so the list can open before the last request. */
  onProgress?: (bootstrap: ContactsAppBootstrap) => void;
  /** Awaited after the query, before the first card page. */
  onStart?: (start: ContactsDownloadStart) => void | Promise<void>;
  /** Awaited after each card page, before the next request. */
  onCardPage?: (page: ContactsCardPage) => void | Promise<void>;
}): Promise<ContactsLiveBootstrap> {
  const session = await wgwFetchPrincipal();

  const settingsRead = await wgwSettingsStateRead.read();
  if (settingsRead.ok) {
    const settings = settingsRead.json as {
      apps?: { contacts?: boolean };
    };
    if (settings.apps?.contacts === false) {
      throw new WgwAppDisabledError("CONTACTS_SETTINGS_MISSING");
    }
  }

  const { contacts, accountId } = await connectedContacts();
  const { books, cards, contactCardStateAtQuery } = await contacts.getAddressBooksAndCards(
    accountId,
    {
      lean: options?.lean,
      onQuery: ({ books: queriedBooks, queryIds, contactCardStateAtQuery: cardState, groupIds }) =>
        options?.onStart?.({
          session,
          addressBooks: queriedBooks.list.map(toAddressBook),
          cardIds: queryIds,
          groupIds,
          syncAnchor: { addressBookState: queriedBooks.state, contactCardState: cardState },
        }),
      onPage: async (snapshot) => {
        await options?.onCardPage?.({
          cards: snapshot.page.list.map(toContactCard),
          remainingCardIds: snapshot.remainingIds,
        });
        options?.onProgress?.({
          session,
          data: {
            addressBooks: snapshot.books.list.map(toAddressBook),
            cards: snapshot.cards.list.map(toContactCard),
          },
          pendingContactCount: snapshot.pendingContactCount,
        });
        await paceNextCardPage(snapshot.remainingIds);
      },
    },
  );

  return {
    data: {
      addressBooks: books.list.map(toAddressBook),
      cards: cards.list.map(toContactCard),
    },
    session,
    syncAnchor: {
      addressBookState: books.state,
      contactCardState: contactCardStateAtQuery,
    },
  };
}

/**
 * Shared hosting traffic budget: the first card page goes at once (so the list
 * paints), and every further page takes a turn from the browser-wide
 * background schedule it shares with Docs and Drive downloads. Card pages go
 * before those: Contacts and Calendar invitee search wait on them.
 */
async function paceNextCardPage(remainingIds: readonly string[]): Promise<void> {
  if (remainingIds.length === 0) return;
  await backgroundSyncPacer().acquire(undefined, "first");
}

/**
 * Rest of an interrupted first download: ContactCard/get for `ids`, one page
 * per request. `onCardPage` is awaited before the next request.
 */
export async function fetchContactCardPages(
  ids: string[],
  onCardPage: (page: ContactsCardPage) => void | Promise<void>,
  options?: { lean?: boolean },
): Promise<void> {
  const { contacts, accountId } = await connectedContacts();
  // A resumed download already painted its saved pages: every page after the
  // first request is paced.
  await contacts.getContactCardPages(
    accountId,
    ids,
    async ({ page, remainingIds }) => {
      await onCardPage({ cards: page.list.map(toContactCard), remainingCardIds: remainingIds });
      await paceNextCardPage(remainingIds);
    },
    options,
  );
}

/**
 * The detail pass after a lean first download: every property but `media` of
 * `ids`, one page per request, each request paced as bulk background work.
 * `onPage` is awaited before the next request.
 */
export async function fetchContactCardDetails(
  ids: string[],
  onPage: (page: ContactsCardPage) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const { contacts, accountId } = await connectedContacts();
  await contacts.getContactCardDetailPages(
    accountId,
    ids,
    ({ page, remainingIds }) =>
      onPage({ cards: page.list.map(toContactCard), remainingCardIds: remainingIds }),
    () => backgroundSyncPacer().acquire(signal, "bulk"),
  );
}

/**
 * The photo pass after a photo-less first download: `media` and `state` of
 * `ids`, one page per request, each request paced as bulk background work in
 * the browser-wide schedule (after Contacts pages, alongside Docs and Drive).
 * `onPage` is awaited before the next request.
 */
export async function fetchContactCardPhotos(
  ids: string[],
  onPage: (page: {
    photos: Pick<ContactCard, "id" | "media" | "state">[];
    remainingCardIds: string[];
  }) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const { contacts, accountId } = await connectedContacts();
  await contacts.getContactCardMediaPages(
    accountId,
    ids,
    ({ page, remainingIds }) =>
      onPage({
        photos: page.list.map((card) => ({
          id: card.id,
          media: card.media as ContactCard["media"],
          state: card.state,
        })),
        remainingCardIds: remainingIds,
      }),
    () => backgroundSyncPacer().acquire(signal, "bulk"),
  );
}
