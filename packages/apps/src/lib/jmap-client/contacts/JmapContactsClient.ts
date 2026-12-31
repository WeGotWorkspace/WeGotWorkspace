import { JmapMethodError, JmapRequestError, JmapSetItemError } from "../core/errors.js";
import { fetchAllByQuery } from "../core/fetch-all.js";
import type { JmapClient } from "../core/JmapClient.js";
import { CONTACTS_CAPABILITY, CORE_CAPABILITY } from "../core/types.js";
import type {
  ChangesResponse,
  GetResponse,
  JmapId,
  JmapInvocation,
  JmapMethodErrorArgs,
  JmapState,
  QueryResponse,
  SetArgs,
  SetResponse,
} from "../core/types.js";
import type { JmapAddressBook, JmapContactCard, JmapContactCardFilterCondition } from "./types.js";

const ADDRESS_BOOK_TYPE = "AddressBook";
const CONTACT_CARD_TYPE = "ContactCard";
const DEFAULT_MAX_OBJECTS_IN_GET = 500;
/**
 * ContactCard/get maps each id through vCard conversion (and inlined photo
 * bytes). A single php -S request of `maxObjectsInGet` (500) cards exceeds
 * the 30s limit and queues every other connection behind it — the
 * Accepted/Closing storm on :9080. Keep one small page per HTTP request.
 */
export const CONTACT_CARD_GET_MAX_IDS_PER_REQUEST = 40;

/**
 * First download pages leave out `media`. The server's cost is the vCard
 * conversion per card (200 cards ≈ 0.15 s); photos add size and blob work,
 * not conversion time. So pages are large and photo-less, and the photos
 * follow in a second pass ({@link JmapContactsClient.getContactCardMediaPages}).
 */
export const CONTACT_CARD_PHOTOLESS_PAGE_SIZE = 200;

/**
 * Every ContactCard property the server sends except `media` (`id` always
 * comes back). The API test `ContactCardProjectedGetTest` reads this list and
 * fails when the server sends a property that is not in it, so a first download
 * never loses a field.
 */
export const CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA = [
  "@type",
  "version",
  "created",
  "updated",
  "kind",
  "language",
  "members",
  "memberCardIds",
  "prodId",
  "relatedTo",
  "uid",
  "name",
  "nicknames",
  "organizations",
  "speakToAs",
  "titles",
  "emails",
  "onlineServices",
  "phones",
  "preferredLanguages",
  "calendars",
  "schedulingAddresses",
  "addresses",
  "cryptoKeys",
  "directories",
  "links",
  "localizations",
  "anniversaries",
  "keywords",
  "notes",
  "personalInfo",
  "vCardProps",
  "addressBookIds",
  "etag",
  "state",
];

/**
 * The lean first download asks for these only: what the contacts list and
 * Calendar's invitee search read. Name, organization (the list's second line),
 * emails, and the group fields (`kind`, `members`, `memberCardIds`) so groups
 * stay usable; `anniversaries` so Calendar's Birthdays and Home are complete
 * on a lean device (#2934); `addressBookIds` places the card in its book; `uid`, `etag` and
 * `state` identify the version. Everything else arrives in the detail pass.
 * A card stored from this projection is partial and must never be edited.
 */
export const CONTACT_CARD_PROPERTIES_LEAN = [
  "@type",
  "version",
  "uid",
  "kind",
  "name",
  "organizations",
  "emails",
  "anniversaries",
  "members",
  "memberCardIds",
  "addressBookIds",
  "etag",
  "state",
];

/** Lean first-download pages: the server's maximum, a few hundred bytes a card. */
export const CONTACT_CARD_LEAN_PAGE_SIZE = DEFAULT_MAX_OBJECTS_IN_GET;

/** The photo pass asks for these: the photos, and the card state they belong to. */
export const CONTACT_CARD_MEDIA_PROPERTIES = ["media", "state"];

/** How one paged ContactCard/get asks: page size and projection. */
type CardPaging = { pageSize: number; properties?: string[] | null };

const FULL_CARD_PAGES: CardPaging = { pageSize: CONTACT_CARD_GET_MAX_IDS_PER_REQUEST };
const PHOTOLESS_CARD_PAGES: CardPaging = {
  pageSize: CONTACT_CARD_PHOTOLESS_PAGE_SIZE,
  properties: CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA,
};
const LEAN_CARD_PAGES: CardPaging = {
  pageSize: CONTACT_CARD_LEAN_PAGE_SIZE,
  properties: CONTACT_CARD_PROPERTIES_LEAN,
};
const MEDIA_PAGES: CardPaging = {
  pageSize: CONTACT_CARD_PHOTOLESS_PAGE_SIZE,
  properties: CONTACT_CARD_MEDIA_PROPERTIES,
};

/**
 * Ids not fetched yet that are not groups. Undefined when the group ids are
 * unknown (the server rejected the kind filter).
 */
export function countPendingContacts(
  remainingIds: readonly JmapId[],
  groupIds: readonly JmapId[] | null,
): number | undefined {
  if (!groupIds) return undefined;
  const groups = new Set(groupIds);
  return remainingIds.filter((id) => !groups.has(id)).length;
}

export const CONTACTS_USING = [CORE_CAPABILITY, CONTACTS_CAPABILITY];

/** One ContactCard/get request: its response and the ids not requested yet. */
export type ContactCardPage = {
  page: GetResponse<JmapContactCard>;
  remainingIds: JmapId[];
};

function assertSetSucceeded<T>(response: SetResponse<T>): void {
  const notCreated = Object.entries(response.notCreated ?? {});
  if (notCreated.length) throw new JmapSetItemError("create", notCreated[0][0], notCreated[0][1]);
  const notUpdated = Object.entries(response.notUpdated ?? {});
  if (notUpdated.length) throw new JmapSetItemError("update", notUpdated[0][0], notUpdated[0][1]);
  const notDestroyed = Object.entries(response.notDestroyed ?? {});
  if (notDestroyed.length)
    throw new JmapSetItemError("destroy", notDestroyed[0][0], notDestroyed[0][1]);
}

/**
 * Typed AddressBook / ContactCard methods (RFC 9610) over {@link JmapClient}.
 * `using` is always core + contacts so a calendars-default request cannot
 * mark these methods unknownMethod.
 */
export class JmapContactsClient {
  readonly client: JmapClient;

  constructor(client: JmapClient) {
    this.client = client;
  }

  // ---- AddressBook ----

  async getAddressBooks(
    accountId: JmapId,
    ids?: JmapId[] | null,
  ): Promise<GetResponse<JmapAddressBook>> {
    const response = await this.client.call<GetResponse<JmapAddressBook>>(
      "AddressBook/get",
      { accountId, ids: ids ?? null },
      CONTACTS_USING,
    );
    this.client.recordGetState(accountId, ADDRESS_BOOK_TYPE, response.state, ids);
    return response;
  }

  async addressBookChanges(accountId: JmapId, sinceState: JmapState, maxChanges?: number) {
    const response = await this.client.call<ChangesResponse>(
      "AddressBook/changes",
      {
        accountId,
        sinceState,
        ...(maxChanges !== undefined ? { maxChanges } : {}),
      },
      CONTACTS_USING,
    );
    this.client.setState(accountId, ADDRESS_BOOK_TYPE, response.newState);
    return response;
  }

  async setAddressBooks(
    args: Omit<SetArgs<JmapAddressBook>, "accountId"> & { accountId: JmapId },
  ): Promise<SetResponse<JmapAddressBook>> {
    const response = await this.client.call<SetResponse<JmapAddressBook>>(
      "AddressBook/set",
      args,
      CONTACTS_USING,
    );
    this.client.setState(args.accountId, ADDRESS_BOOK_TYPE, response.newState);
    assertSetSucceeded(response);
    return response;
  }

  // ---- ContactCard ----

  /** No `ids` lists every card through {@link getAllContactCards}. */
  async getContactCards(
    accountId: JmapId,
    ids?: JmapId[] | null,
    properties?: string[] | null,
  ): Promise<GetResponse<JmapContactCard>> {
    if (ids === undefined || ids === null) return this.getAllContactCards(accountId, properties);
    return this.#getContactCardsByIds(accountId, ids, { ...FULL_CARD_PAGES, properties });
  }

  /**
   * Every card, via `ContactCard/query` and explicit-id gets of
   * {@link CONTACT_CARD_GET_MAX_IDS_PER_REQUEST}. The recorded state is the
   * one from before the listing (#1792).
   */
  getAllContactCards(
    accountId: JmapId,
    properties?: string[] | null,
  ): Promise<GetResponse<JmapContactCard>> {
    return fetchAllByQuery<JmapContactCard>(this.client, {
      accountId,
      type: CONTACT_CARD_TYPE,
      using: CONTACTS_USING,
      properties,
      maxIdsPerGet: CONTACT_CARD_GET_MAX_IDS_PER_REQUEST,
    });
  }

  /**
   * The rest of a first download: photo-less ContactCard/get for known ids,
   * one {@link CONTACT_CARD_PHOTOLESS_PAGE_SIZE} page per request. `onPage` is
   * awaited before the next request, so a caller can save each page before the
   * next one is asked for.
   */
  async getContactCardPages(
    accountId: JmapId,
    ids: JmapId[],
    onPage: (page: ContactCardPage) => void | Promise<void>,
    options?: { lean?: boolean },
  ): Promise<void> {
    await this.#getContactCardsByIds(
      accountId,
      ids,
      options?.lean ? LEAN_CARD_PAGES : PHOTOLESS_CARD_PAGES,
      (_all, page) => onPage(page),
    );
  }

  /**
   * The detail pass after a lean download: every property but `media` of
   * known ids, in {@link CONTACT_CARD_PHOTOLESS_PAGE_SIZE} pages. `beforePage`
   * is awaited before every request (the caller's pacing); `onPage` after it.
   */
  async getContactCardDetailPages(
    accountId: JmapId,
    ids: JmapId[],
    onPage: (page: ContactCardPage) => void | Promise<void>,
    beforePage?: () => Promise<void>,
  ): Promise<void> {
    const pageSize = Math.min(this.#maxObjectsInGet(), PHOTOLESS_CARD_PAGES.pageSize);
    for (let index = 0; index < ids.length; index += pageSize) {
      await beforePage?.();
      const pageIds = ids.slice(index, index + pageSize);
      const page = await this.#getContactCardsPage(
        accountId,
        pageIds,
        PHOTOLESS_CARD_PAGES.properties,
      );
      await onPage({ page, remainingIds: ids.slice(index + pageSize) });
    }
  }

  /**
   * The photo pass after a photo-less download: only `media` and `state` of
   * known ids, in {@link CONTACT_CARD_PHOTOLESS_PAGE_SIZE} pages. `beforePage`
   * is awaited before every request (the caller's pacing); `onPage` after it.
   */
  async getContactCardMediaPages(
    accountId: JmapId,
    ids: JmapId[],
    onPage: (page: ContactCardPage) => void | Promise<void>,
    beforePage?: () => Promise<void>,
  ): Promise<void> {
    const pageSize = Math.min(this.#maxObjectsInGet(), MEDIA_PAGES.pageSize);
    for (let index = 0; index < ids.length; index += pageSize) {
      await beforePage?.();
      const pageIds = ids.slice(index, index + pageSize);
      const page = await this.#getContactCardsPage(accountId, pageIds, MEDIA_PAGES.properties);
      await onPage({ page, remainingIds: ids.slice(index + pageSize) });
    }
  }

  async contactCardChanges(accountId: JmapId, sinceState: JmapState, maxChanges?: number) {
    const response = await this.client.call<ChangesResponse>(
      "ContactCard/changes",
      {
        accountId,
        sinceState,
        ...(maxChanges !== undefined ? { maxChanges } : {}),
      },
      CONTACTS_USING,
    );
    this.client.setState(accountId, CONTACT_CARD_TYPE, response.newState);
    return response;
  }

  /**
   * `ContactCard/changes` from several states in one request (one call per
   * state). Each address book keeps its own copy of the account's card state,
   * usually the same one, so a sync of every book asks once. A state the
   * server cannot resolve maps to its method error instead of failing the rest.
   */
  async contactCardChangesFrom(
    accountId: JmapId,
    sinceStates: readonly JmapState[],
  ): Promise<Map<JmapState, ChangesResponse | Error>> {
    const calls = [...new Set(sinceStates)].map((sinceState): JmapInvocation => [
      "ContactCard/changes",
      { accountId, sinceState },
      this.client.nextCallId(),
    ]);
    const out = new Map<JmapState, ChangesResponse | Error>();
    if (calls.length === 0) return out;
    const perRequest = this.#coreLimit("maxCallsInRequest", 16);
    for (let index = 0; index < calls.length; index += perRequest) {
      const chunk = calls.slice(index, index + perRequest);
      const response = await this.client.request(chunk, CONTACTS_USING);
      for (const [name, args, callId] of chunk) {
        const since = args.sinceState as JmapState;
        const answer = response.methodResponses.find(([, , id]) => id === callId);
        if (!answer) {
          out.set(since, new JmapRequestError(`No response for method call ${name} (${callId})`));
        } else if (answer[0] === "error") {
          out.set(since, new JmapMethodError(name, callId, answer[1] as JmapMethodErrorArgs));
        } else {
          const changes = answer[1] as ChangesResponse;
          this.client.setState(accountId, CONTACT_CARD_TYPE, changes.newState);
          out.set(since, changes);
        }
      }
    }
    return out;
  }

  /**
   * ContactCard/set without throwing on per-record not*. Outbox flush and
   * patch/delete helpers need those maps (stateMismatch).
   */
  async setContactCards(
    args: Omit<SetArgs<Omit<JmapContactCard, "id">>, "accountId"> & { accountId: JmapId },
  ): Promise<SetResponse<JmapContactCard>> {
    const response = await this.client.call<SetResponse<JmapContactCard>>(
      "ContactCard/set",
      args,
      CONTACTS_USING,
    );
    this.client.setState(args.accountId, CONTACT_CARD_TYPE, response.newState);
    return response;
  }

  async queryContactCards(
    accountId: JmapId,
    filter?: JmapContactCardFilterCondition | null,
    options: { position?: number; limit?: number; calculateTotal?: boolean } = {},
  ): Promise<QueryResponse> {
    return this.client.call<QueryResponse>(
      "ContactCard/query",
      {
        accountId,
        ...(filter ? { filter } : {}),
        ...options,
      },
      CONTACTS_USING,
    );
  }

  /**
   * Batched `ContactCard/query` → `ContactCard/get` wired with `#ids`
   * ResultReference — the sequence pinned in JmapContactsClientContractTest.
   * When the query is larger than maxObjectsInGet, lists again through
   * {@link fetchAllByQuery}: explicit-id pages, and the state from before the
   * listing, so a card changed while the pages load is reported by the next
   * `ContactCard/changes` (#1871).
   */
  async getContactCardsByQuery(
    accountId: JmapId,
    filter?: JmapContactCardFilterCondition | null,
  ): Promise<GetResponse<JmapContactCard>> {
    const queryCallId = this.client.nextCallId();
    const getCallId = this.client.nextCallId();
    const queryArgs: Record<string, unknown> = { accountId };
    if (filter) queryArgs.filter = filter;
    const response = await this.client.request(
      [
        ["ContactCard/query", queryArgs, queryCallId],
        [
          "ContactCard/get",
          {
            accountId,
            "#ids": {
              resultOf: queryCallId,
              name: "ContactCard/query",
              path: "/ids",
            },
          },
          getCallId,
        ],
      ],
      CONTACTS_USING,
    );
    const queryInvocation = response.methodResponses.find(
      ([name, , id]) => id === queryCallId && name === "ContactCard/query",
    );
    const getInvocation = response.methodResponses.find(
      ([name, , id]) => id === getCallId && name === "ContactCard/get",
    );
    if (getInvocation) {
      const getResponse = getInvocation[1] as unknown as GetResponse<JmapContactCard>;
      this.client.setState(accountId, CONTACT_CARD_TYPE, getResponse.state);
      return getResponse;
    }
    const errorInvocation = response.methodResponses.find(
      ([name, , id]) => name === "error" && id === getCallId,
    );
    const queryIds = (queryInvocation?.[1] as QueryResponse | undefined)?.ids;
    if (
      errorInvocation &&
      (errorInvocation[1] as JmapMethodErrorArgs).type === "requestTooLarge" &&
      queryIds
    ) {
      // The ids above are unused on purpose: listing again records the state
      // from before the listing, so a card changed meanwhile is not skipped.
      return fetchAllByQuery<JmapContactCard>(this.client, {
        accountId,
        type: CONTACT_CARD_TYPE,
        using: CONTACTS_USING,
        ...(filter ? { filter: { ...filter } } : {}),
        maxIdsPerGet: CONTACT_CARD_GET_MAX_IDS_PER_REQUEST,
      });
    }
    const detail = errorInvocation ? JSON.stringify(errorInvocation[1]) : "no response";
    throw new Error(`ContactCard query+get failed: ${detail}`);
  }

  /**
   * Initial sync: AddressBook/get plus ContactCard/query, a kind=group
   * ContactCard/query (so the list can count contacts before they load) and
   * an empty ContactCard/get (state at query time), then photo-less
   * ContactCard/get in {@link CONTACT_CARD_PHOTOLESS_PAGE_SIZE} pages (one
   * HTTP request each). A get-all (`ids: null`) is rejected once the account has more
   * cards than maxObjectsInGet.
   */
  async getAddressBooksAndCards(
    accountId: JmapId,
    options?: {
      /** Ask for the lean projection ({@link CONTACT_CARD_PROPERTIES_LEAN}) in 500-card pages. */
      lean?: boolean;
      /** Awaited after the query batch, before the first card page. */
      onQuery?: (start: {
        books: GetResponse<JmapAddressBook>;
        queryIds: JmapId[];
        contactCardStateAtQuery: JmapState;
        /** Group card ids from a kind=group query; null when the server rejects the filter. */
        groupIds: JmapId[] | null;
      }) => void | Promise<void>;
      /** Awaited after each card page so the list can paint before the last page. */
      onPage?: (
        snapshot: {
          books: GetResponse<JmapAddressBook>;
          cards: GetResponse<JmapContactCard>;
          /**
           * Non-group cards the download has not fetched yet. Undefined when
           * the server rejects the kind filter, so groups cannot be told apart.
           */
          pendingContactCount?: number;
        } & ContactCardPage,
      ) => void | Promise<void>;
    },
  ): Promise<{
    books: GetResponse<JmapAddressBook>;
    cards: GetResponse<JmapContactCard>;
    /** ContactCard state from the same batch as the query — for sync tokens. */
    contactCardStateAtQuery: JmapState;
  }> {
    const booksCallId = this.client.nextCallId();
    const queryCallId = this.client.nextCallId();
    const groupsCallId = this.client.nextCallId();
    const cardStateCallId = this.client.nextCallId();
    const response = await this.client.request(
      [
        ["AddressBook/get", { accountId, ids: null }, booksCallId],
        ["ContactCard/query", { accountId }, queryCallId],
        [
          "ContactCard/query",
          { accountId, filter: { kind: "group" } satisfies JmapContactCardFilterCondition },
          groupsCallId,
        ],
        // Empty get: state at query time, before later page gets advance it.
        ["ContactCard/get", { accountId, ids: [] }, cardStateCallId],
      ],
      CONTACTS_USING,
    );
    const booksInvocation = response.methodResponses.find(
      ([name, , id]) => id === booksCallId && name === "AddressBook/get",
    );
    const queryInvocation = response.methodResponses.find(
      ([name, , id]) => id === queryCallId && name === "ContactCard/query",
    );
    const cardStateInvocation = response.methodResponses.find(
      ([name, , id]) => id === cardStateCallId && name === "ContactCard/get",
    );
    if (!booksInvocation || !queryInvocation || !cardStateInvocation) {
      const errorInvocation = response.methodResponses.find(([name]) => name === "error");
      const detail = errorInvocation ? JSON.stringify(errorInvocation[1]) : "no response";
      throw new Error(`Contacts initial sync failed: ${detail}`);
    }
    const books = booksInvocation[1] as unknown as GetResponse<JmapAddressBook>;
    this.client.setState(accountId, ADDRESS_BOOK_TYPE, books.state);
    const contactCardStateAtQuery = (
      cardStateInvocation[1] as unknown as GetResponse<JmapContactCard>
    ).state;
    this.client.setState(accountId, CONTACT_CARD_TYPE, contactCardStateAtQuery);
    const queryIds = (queryInvocation[1] as QueryResponse).ids ?? [];
    const groupsInvocation = response.methodResponses.find(
      ([name, , id]) => id === groupsCallId && name === "ContactCard/query",
    );
    const groupIds = groupsInvocation ? ((groupsInvocation[1] as QueryResponse).ids ?? []) : null;
    await options?.onQuery?.({ books, queryIds, contactCardStateAtQuery, groupIds });
    const cards = await this.#getContactCardsByIds(
      accountId,
      queryIds,
      options?.lean ? LEAN_CARD_PAGES : PHOTOLESS_CARD_PAGES,
      (partial, page) =>
        options?.onPage?.({
          books,
          cards: partial,
          ...page,
          pendingContactCount: countPendingContacts(page.remainingIds, groupIds),
        }),
    );
    return { books, cards, contactCardStateAtQuery };
  }

  #coreLimit(name: "maxObjectsInGet" | "maxCallsInRequest", fallback: number): number {
    const core = this.client.session.capabilities[CORE_CAPABILITY];
    if (!core || typeof core !== "object") return fallback;
    const value = Number((core as Record<string, unknown>)[name]);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }

  #maxObjectsInGet(): number {
    return this.#coreLimit("maxObjectsInGet", DEFAULT_MAX_OBJECTS_IN_GET);
  }

  async #getContactCardsByIds(
    accountId: JmapId,
    ids: JmapId[],
    paging: CardPaging,
    onPage?: (cards: GetResponse<JmapContactCard>, page: ContactCardPage) => void | Promise<void>,
  ): Promise<GetResponse<JmapContactCard>> {
    const { properties } = paging;
    const pageSize = Math.min(this.#maxObjectsInGet(), paging.pageSize);
    if (ids.length <= pageSize) {
      const page = await this.#getContactCardsPage(accountId, ids, properties);
      await onPage?.(page, { page, remainingIds: [] });
      return page;
    }
    const list: JmapContactCard[] = [];
    const notFound: JmapId[] = [];
    let state: JmapState = "";
    let responseAccountId = accountId;
    for (let index = 0; index < ids.length; index += pageSize) {
      const pageIds = ids.slice(index, index + pageSize);
      const page = await this.#getContactCardsPage(accountId, pageIds, properties);
      responseAccountId = page.accountId;
      state = page.state;
      list.push(...page.list);
      notFound.push(...(page.notFound ?? []));
      await onPage?.(
        {
          accountId: responseAccountId,
          state,
          list: list.slice(),
          notFound: notFound.slice(),
        },
        { page, remainingIds: ids.slice(index + pageSize) },
      );
    }
    return { accountId: responseAccountId, state, list, notFound };
  }

  async #getContactCardsPage(
    accountId: JmapId,
    ids: JmapId[],
    properties?: string[] | null,
  ): Promise<GetResponse<JmapContactCard>> {
    const response = await this.client.call<GetResponse<JmapContactCard>>(
      "ContactCard/get",
      {
        accountId,
        ids,
        ...(properties !== undefined ? { properties } : {}),
      },
      CONTACTS_USING,
    );
    this.client.recordGetState(accountId, CONTACT_CARD_TYPE, response.state, ids);
    return response;
  }
}
