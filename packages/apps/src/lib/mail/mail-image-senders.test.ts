import { describe, expect, it, vi } from "vitest";
import {
  createMailImageSendersStore,
  mailSenderAllowed,
  type MailImageSendersTransport,
} from "@/lib/mail/mail-image-senders";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function transport(overrides: Partial<MailImageSendersTransport> = {}): MailImageSendersTransport {
  return {
    list: vi.fn(async () => [{ id: "1", address: "news@shop.example" }]),
    add: vi.fn(async (address: string) => ({ id: "9", address })),
    remove: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("createMailImageSendersStore", () => {
  it("reads the list once per session, however often it is asked", async () => {
    const t = transport();
    const store = createMailImageSendersStore(t);
    store.ensureLoaded();
    store.ensureLoaded();
    await flush();
    store.ensureLoaded();
    expect(t.list).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toEqual({
      senders: [{ id: "1", address: "news@shop.example" }],
      loaded: true,
    });
  });

  it("shows the device copy first and keeps it when the server cannot be reached", async () => {
    const t = transport({
      list: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
      readCached: async () => [{ id: "1", address: "cached@shop.example" }],
    });
    const store = createMailImageSendersStore(t);
    store.ensureLoaded();
    await flush();
    expect(mailSenderAllowed(store.getSnapshot(), "Cached@Shop.example")).toBe(true);
  });

  it("adds at once (lower-case), then keeps the server's row and stores a copy", async () => {
    const writeCached = vi.fn(async () => {});
    const t = transport({ list: async () => [], writeCached });
    const store = createMailImageSendersStore(t);
    const adding = store.add(" Promo@Shop.Example ");
    expect(mailSenderAllowed(store.getSnapshot(), "promo@shop.example")).toBe(true);
    await adding;
    expect(t.add).toHaveBeenCalledWith("promo@shop.example");
    expect(store.getSnapshot().senders).toEqual([{ id: "9", address: "promo@shop.example" }]);
    expect(writeCached).toHaveBeenLastCalledWith([{ id: "9", address: "promo@shop.example" }]);
  });

  it("rolls an add back when the server refuses it", async () => {
    const store = createMailImageSendersStore(
      transport({
        add: async () => {
          throw new Error("422");
        },
      }),
    );
    await expect(store.add("x@y.example")).rejects.toThrow("422");
    expect(store.getSnapshot().senders).toEqual([]);
  });

  it("removes at once and puts the row back when the server refuses", async () => {
    const remove = vi.fn(async () => {
      throw new Error("500");
    });
    const store = createMailImageSendersStore(transport({ remove }));
    store.ensureLoaded();
    await flush();
    const removing = store.remove("1");
    expect(store.getSnapshot().senders).toEqual([]);
    await expect(removing).rejects.toThrow("500");
    expect(remove).toHaveBeenCalledWith("1");
    expect(store.getSnapshot().senders).toEqual([{ id: "1", address: "news@shop.example" }]);
  });
});
