import { describe, expect, it } from "vitest";
import {
  CONTACT_CARD_LEAN_PAGE_SIZE,
  CONTACT_CARD_PHOTOLESS_PAGE_SIZE,
  CONTACT_CARD_PROPERTIES_LEAN,
  CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA,
  JmapContactsClient,
} from "../contacts/JmapContactsClient.js";
import { CONTACTS_CAPABILITY, CORE_CAPABILITY, type JmapInvocation } from "../core/types.js";
import { JmapClient } from "../core/JmapClient.js";

const ACCOUNT = "bob";
const SESSION_URL = "https://mock.example/jmap/session";
const API_URL = "https://mock.example/jmap/api";

function sessionJson(core: Record<string, unknown> = {}) {
  return {
    capabilities: {
      [CORE_CAPABILITY]: core,
      [CONTACTS_CAPABILITY]: {},
    },
    accounts: {
      [ACCOUNT]: {
        name: ACCOUNT,
        isPersonal: true,
        isReadOnly: false,
        accountCapabilities: { [CONTACTS_CAPABILITY]: {} },
      },
    },
    primaryAccounts: { [CONTACTS_CAPABILITY]: ACCOUNT },
    username: ACCOUNT,
    apiUrl: API_URL,
    downloadUrl: `${API_URL}/download/{accountId}/{blobId}/{name}?type={type}`,
    uploadUrl: `${API_URL}/upload/{accountId}`,
    eventSourceUrl: `${API_URL}/eventsource`,
    state: "s1",
  };
}

function methodResponse(name: string, args: Record<string, unknown>, id: string): JmapInvocation {
  return [name, args, id];
}

async function makeClient(
  handler: (calls: JmapInvocation[]) => JmapInvocation[],
  core: Record<string, unknown> = {},
) {
  const recorded: JmapInvocation[][] = [];
  const fetchImpl = async (input: string, init?: RequestInit) => {
    if (input === SESSION_URL) {
      return new Response(JSON.stringify(sessionJson(core)), { status: 200 });
    }
    const body = JSON.parse(String(init?.body)) as {
      using: string[];
      methodCalls: JmapInvocation[];
    };
    recorded.push(body.methodCalls);
    expect(body.using).toEqual([CORE_CAPABILITY, CONTACTS_CAPABILITY]);
    return new Response(
      JSON.stringify({ methodResponses: handler(body.methodCalls), sessionState: "s1" }),
      { status: 200 },
    );
  };
  const client = new JmapClient({ sessionUrl: SESSION_URL, fetch: fetchImpl });
  await client.connect();
  return { client, contacts: new JmapContactsClient(client), recorded };
}

describe("JmapContactsClient contract batches", () => {
  it("initial sync queries card ids then gets those ids", async () => {
    const { contacts, recorded } = await makeClient((calls) =>
      calls.map(([name, , id]) => {
        if (name === "ContactCard/query") {
          return methodResponse(name, { accountId: ACCOUNT, ids: ["card-1"] }, id);
        }
        return methodResponse(
          name,
          { accountId: ACCOUNT, state: "0:", list: [{ id: "card-1" }], notFound: [] },
          id,
        );
      }),
    );

    const got = await contacts.getAddressBooksAndCards(ACCOUNT);

    expect(got.cards.list).toEqual([{ id: "card-1" }]);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.map(([name]) => name)).toEqual([
      "AddressBook/get",
      "ContactCard/query",
      "ContactCard/query",
      "ContactCard/get",
    ]);
    expect(recorded[0]?.[0]?.[1]).toEqual({ accountId: ACCOUNT, ids: null });
    expect(recorded[0]?.[1]?.[1]).toEqual({ accountId: ACCOUNT });
    expect(recorded[0]?.[2]?.[1]).toEqual({ accountId: ACCOUNT, filter: { kind: "group" } });
    expect(recorded[0]?.[3]?.[1]).toEqual({ accountId: ACCOUNT, ids: [] });
    expect(recorded[1]?.[0]).toEqual([
      "ContactCard/get",
      { accountId: ACCOUNT, ids: ["card-1"], properties: CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA },
      expect.any(String),
    ]);
  });

  it("pages ContactCard/get when the query exceeds maxObjectsInGet", async () => {
    const ids = ["card-1", "card-2", "card-3"];
    const { contacts, recorded } = await makeClient(
      (calls) => {
        return calls.map(([name, args, id]) => {
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids }, id);
          }
          const pageIds = (args.ids as string[]) ?? [];
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: "1:",
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        });
      },
      { maxObjectsInGet: 2, maxCallsInRequest: 8 },
    );

    const got = await contacts.getAddressBooksAndCards(ACCOUNT);

    expect(got.cards.list.map((card) => card.id)).toEqual(ids);
    const getBatches = recorded.slice(1);
    expect(getBatches.map((batch) => batch.map(([name, args]) => [name, args.ids]))).toEqual([
      [["ContactCard/get", ["card-1", "card-2"]]],
      [["ContactCard/get", ["card-3"]]],
    ]);
  });

  it("asks for photo-less pages of 200 cards, one per HTTP request, even when maxObjectsInGet is 500", async () => {
    const ids = Array.from(
      { length: CONTACT_CARD_PHOTOLESS_PAGE_SIZE + 3 },
      (_, index) => `card-${index}`,
    );
    const { contacts, recorded } = await makeClient(
      (calls) => {
        return calls.map(([name, args, id]) => {
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids }, id);
          }
          const pageIds = (args.ids as string[]) ?? [];
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: "1:",
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        });
      },
      { maxObjectsInGet: 500, maxCallsInRequest: 32 },
    );

    const pages: number[] = [];
    const got = await contacts.getAddressBooksAndCards(ACCOUNT, {
      onPage: (snapshot) => {
        pages.push(snapshot.cards.list.length);
      },
    });
    expect(got.cards.list).toHaveLength(ids.length);
    expect(CONTACT_CARD_PHOTOLESS_PAGE_SIZE).toBe(200);
    expect(pages).toEqual([CONTACT_CARD_PHOTOLESS_PAGE_SIZE, ids.length]);
    const getBatches = recorded.slice(1);
    expect(getBatches).toHaveLength(2);
    expect(getBatches[0]).toHaveLength(1);
    expect((getBatches[0]?.[0]?.[1].ids as string[]).length).toBe(CONTACT_CARD_PHOTOLESS_PAGE_SIZE);
    expect((getBatches[1]?.[0]?.[1].ids as string[]).length).toBe(3);
    for (const batch of getBatches) {
      expect(batch[0]?.[1].properties).toEqual(CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA);
    }
    expect(CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA).not.toContain("media");
  });

  it("reports the contacts still to come with every page, leaving groups out", async () => {
    const pageSize = CONTACT_CARD_PHOTOLESS_PAGE_SIZE;
    const ids = Array.from({ length: pageSize + 3 }, (_, index) => `card-${index}`);
    // One group in the first page, two in the second.
    const groupIds = ["card-1", `card-${pageSize}`, `card-${pageSize + 2}`];
    const { contacts, recorded } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) => {
          if (name === "ContactCard/query") {
            const filter = args.filter as { kind?: string } | undefined;
            return methodResponse(
              name,
              { accountId: ACCOUNT, ids: filter?.kind === "group" ? groupIds : ids },
              id,
            );
          }
          const pageIds = (args.ids as string[] | null) ?? [];
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: "1:",
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        }),
      { maxObjectsInGet: 500, maxCallsInRequest: 32 },
    );

    const pending: (number | undefined)[] = [];
    await contacts.getAddressBooksAndCards(ACCOUNT, {
      onPage: (snapshot) => {
        pending.push(snapshot.pendingContactCount);
      },
    });

    // After page 1: three cards are left, two of them groups.
    expect(pending).toEqual([1, 0]);
    expect(recorded[0]?.map(([name, args]) => [name, args.filter])).toEqual([
      ["AddressBook/get", undefined],
      ["ContactCard/query", undefined],
      ["ContactCard/query", { kind: "group" }],
      ["ContactCard/get", undefined],
    ]);
  });

  it("leaves the contacts still to come unknown when the server rejects the kind filter", async () => {
    const ids = ["card-1", "card-2", "card-3"];
    const { contacts } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) => {
          if (name === "ContactCard/query" && args.filter) {
            return methodResponse("error", { type: "unsupportedFilter" }, id);
          }
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids }, id);
          }
          const pageIds = (args.ids as string[] | null) ?? [];
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: "1:",
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        }),
      { maxObjectsInGet: 2, maxCallsInRequest: 8 },
    );

    const pending: (number | undefined)[] = [];
    const got = await contacts.getAddressBooksAndCards(ACCOUNT, {
      onPage: (snapshot) => {
        pending.push(snapshot.pendingContactCount);
      },
    });

    expect(got.cards.list.map((card) => card.id)).toEqual(ids);
    expect(pending).toEqual([undefined, undefined]);
  });

  it("reports ContactCard state from the query batch, not later pages", async () => {
    const ids = ["card-1", "card-2", "card-3"];
    const { contacts } = await makeClient(
      (calls) => {
        return calls.map(([name, args, id]) => {
          if (name === "AddressBook/get") {
            return methodResponse(
              name,
              { accountId: ACCOUNT, state: "books-1", list: [], notFound: [] },
              id,
            );
          }
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids }, id);
          }
          const pageIds = (args.ids as string[]) ?? [];
          if (pageIds.length === 0) {
            return methodResponse(
              name,
              { accountId: ACCOUNT, state: "cards-at-query", list: [], notFound: [] },
              id,
            );
          }
          const state = pageIds.includes("card-3") ? "cards-page-2" : "cards-page-1";
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state,
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        });
      },
      { maxObjectsInGet: 2, maxCallsInRequest: 8 },
    );

    const pageStates: string[] = [];
    const got = await contacts.getAddressBooksAndCards(ACCOUNT, {
      onPage: (snapshot) => {
        pageStates.push(snapshot.cards.state);
      },
    });

    expect(got.contactCardStateAtQuery).toBe("cards-at-query");
    expect(pageStates).toEqual(["cards-page-1", "cards-page-2"]);
    expect(got.cards.state).toBe("cards-page-2");
    expect(got.books.state).toBe("books-1");
  });

  it("hands each page and the ids still to fetch to awaited callbacks, query first", async () => {
    const ids = ["card-1", "card-2", "card-3"];
    const events: string[] = [];
    const { contacts } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) => {
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids }, id);
          }
          const pageIds = (args.ids as string[] | null) ?? [];
          if (name === "ContactCard/get" && pageIds.length > 0) events.push(`get ${pageIds}`);
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: "1:",
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        }),
      { maxObjectsInGet: 2, maxCallsInRequest: 8 },
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

    await contacts.getAddressBooksAndCards(ACCOUNT, {
      onQuery: async ({ queryIds }) => {
        await settle();
        events.push(`query ${queryIds}`);
      },
      onPage: async ({ page, remainingIds }) => {
        await settle();
        events.push(`saved ${page.list.map((card) => card.id)} left ${remainingIds}`);
      },
    });
    await contacts.getContactCardPages(ACCOUNT, ["card-9"], ({ page, remainingIds }) => {
      events.push(`resume ${page.list.map((card) => card.id)} left ${remainingIds.length}`);
    });

    expect(events).toEqual([
      "query card-1,card-2,card-3",
      "get card-1,card-2",
      "saved card-1,card-2 left card-3",
      "get card-3",
      "saved card-3 left ",
      "get card-9",
      "resume card-9 left 0",
    ]);
  });

  it("a resumed download asks for the same photo-less pages", async () => {
    const { contacts, recorded } = await makeClient((calls) =>
      calls.map(([name, args, id]) =>
        methodResponse(
          name,
          {
            accountId: ACCOUNT,
            state: "1:",
            list: ((args.ids as string[]) ?? []).map((cardId) => ({ id: cardId })),
            notFound: [],
          },
          id,
        ),
      ),
    );
    const ids = Array.from({ length: 250 }, (_, index) => `card-${index}`);

    await contacts.getContactCardPages(ACCOUNT, ids, () => undefined);

    expect(recorded.map(([[name, args]]) => [name, (args.ids as string[]).length])).toEqual([
      ["ContactCard/get", 200],
      ["ContactCard/get", 50],
    ]);
    for (const [[, args]] of recorded) {
      expect(args.properties).toEqual(CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA);
    }
  });

  it("a lean download asks for the lean projection in pages of the server maximum", async () => {
    const { contacts, recorded } = await makeClient((calls) =>
      calls.map(([name, args, id]) =>
        methodResponse(
          name,
          {
            accountId: ACCOUNT,
            state: "1:",
            list: ((args.ids as string[]) ?? []).map((cardId) => ({ id: cardId })),
            notFound: [],
          },
          id,
        ),
      ),
    );
    const ids = Array.from({ length: 700 }, (_, index) => `card-${index}`);

    await contacts.getContactCardPages(ACCOUNT, ids, () => undefined, { lean: true });

    expect(CONTACT_CARD_LEAN_PAGE_SIZE).toBe(500);
    expect(recorded.map(([[name, args]]) => [name, (args.ids as string[]).length])).toEqual([
      ["ContactCard/get", 500],
      ["ContactCard/get", 200],
    ]);
    for (const [[, args]] of recorded) {
      expect(args.properties).toEqual(CONTACT_CARD_PROPERTIES_LEAN);
    }
  });

  it("lean pages stay within a smaller maxObjectsInGet (the client trims to the server)", async () => {
    const sizes: number[] = [];
    const { contacts } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) => {
          sizes.push(((args.ids as string[]) ?? []).length);
          return methodResponse(
            name,
            { accountId: ACCOUNT, state: "1:", list: [], notFound: [] },
            id,
          );
        }),
      { maxObjectsInGet: 300, maxCallsInRequest: 8 },
    );
    const ids = Array.from({ length: 650 }, (_, index) => `card-${index}`);

    await contacts.getContactCardPages(ACCOUNT, ids, () => undefined, { lean: true });

    expect(sizes).toEqual([300, 300, 50]);
  });

  it("the lean projection carries what the list, invitee search and Birthdays read, and no detail", () => {
    for (const needed of [
      "name",
      "emails",
      "organizations",
      "uid",
      "kind",
      "members",
      "state",
      "anniversaries",
    ]) {
      expect(CONTACT_CARD_PROPERTIES_LEAN).toContain(needed);
    }
    for (const detail of ["phones", "addresses", "notes", "media", "vCardProps"]) {
      expect(CONTACT_CARD_PROPERTIES_LEAN).not.toContain(detail);
    }
    // Everything lean is part of the whole-card projection: a detail page can only add to it.
    for (const property of CONTACT_CARD_PROPERTIES_LEAN) {
      expect(CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA).toContain(property);
    }
  });

  it("the detail pass asks for every property but media, one paced page of 200 at a time", async () => {
    const events: string[] = [];
    const { contacts, recorded } = await makeClient((calls) =>
      calls.map(([name, args, id]) => {
        const pageIds = (args.ids as string[]) ?? [];
        events.push(`get ${pageIds.length}`);
        return methodResponse(
          name,
          {
            accountId: ACCOUNT,
            state: "1:",
            list: pageIds.map((cardId) => ({ id: cardId })),
            notFound: [],
          },
          id,
        );
      }),
    );
    const ids = Array.from({ length: 250 }, (_, index) => `card-${index}`);

    await contacts.getContactCardDetailPages(
      ACCOUNT,
      ids,
      ({ remainingIds }) => {
        events.push(`saved, ${remainingIds.length} left`);
      },
      async () => {
        events.push("slot");
      },
    );

    expect(events).toEqual([
      "slot",
      "get 200",
      "saved, 50 left",
      "slot",
      "get 50",
      "saved, 0 left",
    ]);
    for (const [[, args]] of recorded) {
      expect(args.properties).toEqual(CONTACT_CARD_PROPERTIES_WITHOUT_MEDIA);
    }
  });

  it("the photo pass asks only for media and state, one paced page of 200 at a time", async () => {
    const events: string[] = [];
    const { contacts, recorded } = await makeClient((calls) =>
      calls.map(([name, args, id]) => {
        const pageIds = (args.ids as string[]) ?? [];
        events.push(`get ${pageIds.length}`);
        return methodResponse(
          name,
          {
            accountId: ACCOUNT,
            state: "1:",
            list: pageIds.map((cardId) => ({ id: cardId, state: `${cardId}-s` })),
            notFound: [],
          },
          id,
        );
      }),
    );
    const ids = Array.from({ length: 450 }, (_, index) => `card-${index}`);

    await contacts.getContactCardMediaPages(
      ACCOUNT,
      ids,
      ({ remainingIds }) => {
        events.push(`saved, ${remainingIds.length} left`);
      },
      async () => {
        events.push("slot");
      },
    );

    expect(events).toEqual([
      "slot",
      "get 200",
      "saved, 250 left",
      "slot",
      "get 200",
      "saved, 50 left",
      "slot",
      "get 50",
      "saved, 0 left",
    ]);
    for (const [[name, args]] of recorded) {
      expect(name).toBe("ContactCard/get");
      expect(args.properties).toEqual(["media", "state"]);
    }
  });

  it("the photo pass keeps its pages within a smaller maxObjectsInGet", async () => {
    const sizes: number[] = [];
    const { contacts } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) => {
          const pageIds = (args.ids as string[]) ?? [];
          sizes.push(pageIds.length);
          return methodResponse(
            name,
            { accountId: ACCOUNT, state: "1:", list: [], notFound: [] },
            id,
          );
        }),
      { maxObjectsInGet: 150, maxCallsInRequest: 8 },
    );
    const ids = Array.from({ length: 320 }, (_, index) => `card-${index}`);

    await contacts.getContactCardMediaPages(ACCOUNT, ids, () => undefined);

    expect(sizes).toEqual([150, 150, 20]);
  });

  it("query+get uses the #ids ResultReference", async () => {
    const { contacts, recorded } = await makeClient((calls) => {
      const queryId = calls[0]?.[2] ?? "c1";
      return [
        methodResponse("ContactCard/query", { accountId: ACCOUNT, ids: ["card-1"] }, queryId),
        methodResponse(
          "ContactCard/get",
          { accountId: ACCOUNT, state: "1:", list: [{ id: "card-1" }], notFound: [] },
          calls[1]?.[2] ?? "c2",
        ),
      ];
    });

    const got = await contacts.getContactCardsByQuery(ACCOUNT);
    expect(got.list[0]?.id).toBe("card-1");
    expect(recorded[0]?.[0]).toEqual([
      "ContactCard/query",
      { accountId: ACCOUNT },
      expect.any(String),
    ]);
    expect(recorded[0]?.[1]?.[1]).toEqual({
      accountId: ACCOUNT,
      "#ids": {
        resultOf: recorded[0]?.[0]?.[2],
        name: "ContactCard/query",
        path: "/ids",
      },
    });
  });

  it("retries query+get with explicit id pages after requestTooLarge", async () => {
    const ids = ["card-1", "card-2", "card-3"];
    const { contacts, recorded } = await makeClient(
      (calls) => {
        return calls.map(([name, args, id]) => {
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids }, id);
          }
          if (name === "ContactCard/get" && "#ids" in args) {
            return methodResponse(
              "error",
              { type: "requestTooLarge", description: "request explicit ids." },
              id,
            );
          }
          const pageIds = (args.ids as string[]) ?? [];
          return methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: "1:",
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
        });
      },
      { maxObjectsInGet: 2 },
    );

    const got = await contacts.getContactCardsByQuery(ACCOUNT);
    expect(got.list.map((card) => card.id)).toEqual(ids);
    // The re-list takes the state first (empty get), then fetches the ids in pages.
    expect(recorded[1]?.map(([name, args]) => [name, args.ids])).toEqual([
      ["ContactCard/get", []],
      ["ContactCard/query", undefined],
    ]);
    expect(recorded.slice(2).map((batch) => batch.map(([, args]) => args.ids))).toEqual([
      [["card-1", "card-2"]],
      [["card-3"]],
    ]);
  });

  it("records the state from before a re-list above maxObjectsInGet (#1871)", async () => {
    // Another device edits card-1 after its page was fetched: the server
    // state moves on while the later pages are still being read.
    let state = 10;
    const ids = ["card-1", "card-2", "card-3"];
    const { client, contacts } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) => {
          if (name === "ContactCard/query") {
            return methodResponse(name, { accountId: ACCOUNT, ids, queryState: "q1" }, id);
          }
          if ("#ids" in args) {
            return methodResponse("error", { type: "requestTooLarge" }, id);
          }
          const pageIds = (args.ids as string[]) ?? [];
          const response = methodResponse(
            name,
            {
              accountId: ACCOUNT,
              state: `${state}:`,
              list: pageIds.map((cardId) => ({ id: cardId })),
              notFound: [],
            },
            id,
          );
          if (pageIds.includes("card-1")) state += 1;
          return response;
        }),
      { maxObjectsInGet: 2 },
    );

    const got = await contacts.getContactCardsByQuery(ACCOUNT, { inAddressBook: "default" });

    expect(got.list.map((card) => card.id)).toEqual(ids);
    // The state before the listing, so the next ContactCard/changes still reports card-1.
    expect(got.state).toBe("10:");
    expect(client.getState(ACCOUNT, "ContactCard")).toBe("10:");
  });

  it("per-book list only sends the inAddressBook filter", async () => {
    const { contacts, recorded } = await makeClient((calls) => [
      methodResponse("ContactCard/query", { accountId: ACCOUNT, ids: [] }, calls[0]?.[2] ?? "c1"),
      methodResponse(
        "ContactCard/get",
        { accountId: ACCOUNT, state: "1:", list: [], notFound: [] },
        calls[1]?.[2] ?? "c2",
      ),
    ]);

    await contacts.getContactCardsByQuery(ACCOUNT, { inAddressBook: "default" });
    expect(recorded[0]?.[0]?.[1]).toEqual({
      accountId: ACCOUNT,
      filter: { inAddressBook: "default" },
    });
  });

  it("set/changes use ContactCard methods without extra filters", async () => {
    const { contacts, recorded } = await makeClient((calls) => {
      const [name, , id] = calls[0] ?? ["", {}, "c0"];
      if (name === "ContactCard/set") {
        return [
          methodResponse(
            name,
            {
              accountId: ACCOUNT,
              created: { k0: { id: "card-1" } },
              updated: {},
              destroyed: [],
              newState: "1:",
            },
            id,
          ),
        ];
      }
      return [
        methodResponse(
          name,
          { accountId: ACCOUNT, created: ["card-1"], updated: [], destroyed: [], newState: "1:" },
          id,
        ),
      ];
    });

    await contacts.setContactCards({
      accountId: ACCOUNT,
      create: { k0: { name: { full: "Jane" } } },
    });
    await contacts.contactCardChanges(ACCOUNT, "0:");
    await contacts.setContactCards({
      accountId: ACCOUNT,
      update: { "card-1": { name: { full: "Renamed" } } },
    });
    await contacts.setContactCards({ accountId: ACCOUNT, destroy: ["card-1"] });

    const names = recorded.map((batch) => batch[0]?.[0]);
    expect(names).toEqual([
      "ContactCard/set",
      "ContactCard/changes",
      "ContactCard/set",
      "ContactCard/set",
    ]);
    expect(recorded[1]?.[0]?.[1]).toEqual({ accountId: ACCOUNT, sinceState: "0:" });
    expect(recorded[3]?.[0]?.[1]).toEqual({ accountId: ACCOUNT, destroy: ["card-1"] });
  });
});

describe("JmapContactsClient.contactCardChangesFrom", () => {
  it("asks every distinct state in one request and answers each on its own", async () => {
    const { contacts, recorded } = await makeClient((calls) =>
      calls.map(([name, args, id]) =>
        args.sinceState === "gone"
          ? methodResponse("error", { type: "cannotCalculateChanges" }, id)
          : methodResponse(
              name,
              {
                accountId: ACCOUNT,
                oldState: args.sinceState,
                newState: "s9",
                hasMoreChanges: false,
                created: [],
                updated: [`from-${String(args.sinceState)}`],
                destroyed: [],
              },
              id,
            ),
      ),
    );

    const answers = await contacts.contactCardChangesFrom(ACCOUNT, ["s1", "s2", "s1", "gone"]);

    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.map(([, args]) => args.sinceState)).toEqual(["s1", "s2", "gone"]);
    expect(answers.get("s1")).toMatchObject({ updated: ["from-s1"] });
    expect(answers.get("s2")).toMatchObject({ updated: ["from-s2"] });
    expect(answers.get("gone")).toBeInstanceOf(Error);
    expect((answers.get("gone") as { errorType?: string }).errorType).toBe(
      "cannotCalculateChanges",
    );
  });

  it("splits the states into requests of at most maxCallsInRequest", async () => {
    const { contacts, recorded } = await makeClient(
      (calls) =>
        calls.map(([name, args, id]) =>
          methodResponse(
            name,
            {
              accountId: ACCOUNT,
              oldState: args.sinceState,
              newState: "s9",
              hasMoreChanges: false,
              created: [],
              updated: [],
              destroyed: [],
            },
            id,
          ),
        ),
      { maxObjectsInGet: 500, maxCallsInRequest: 4 },
    );
    const states = Array.from({ length: 9 }, (_, i) => `s${i}`);

    const answers = await contacts.contactCardChangesFrom(ACCOUNT, states);

    expect(recorded.map((batch) => batch.length)).toEqual([4, 4, 1]);
    expect([...answers.keys()]).toEqual(states);
  });

  it("sends nothing for no states", async () => {
    const { contacts, recorded } = await makeClient(() => []);
    expect((await contacts.contactCardChangesFrom(ACCOUNT, [])).size).toBe(0);
    expect(recorded).toHaveLength(0);
  });
});
