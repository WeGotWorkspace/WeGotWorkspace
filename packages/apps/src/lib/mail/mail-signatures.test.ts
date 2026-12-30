import { describe, expect, it, vi } from "vitest";
import {
  createMailSignaturesStore,
  createMemoryMailSignatures,
  mailSignaturesWrite,
  signatureInDraft,
  type MailSignature,
  type MailSignatures,
  type MailSignaturesTransport,
} from "@/lib/mail/mail-signatures";

const sig = (id: string, text = id, accountIds = ["me"]): MailSignature => ({
  id,
  name: id.toUpperCase(),
  text,
  accountIds,
});

async function loaded(store: MailSignatures) {
  store.ensureLoaded();
  await vi.waitFor(() => expect(store.getSnapshot().loaded).toBe(true));
  // The read and a move from the device settle.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return store.getSnapshot().signatures;
}

function device(signatures: MailSignature[]) {
  let kept = signatures;
  return {
    read: () => kept,
    forget: vi.fn(() => {
      kept = [];
    }),
  };
}

describe("mailSignaturesWrite", () => {
  it("sends only what changed, positions as sortOrder", () => {
    const before = [sig("a"), sig("b"), sig("c")];
    const next = [sig("b"), { ...sig("a"), text: "new" }, sig("tmp")];
    expect(mailSignaturesWrite(before, next, "s1")).toEqual({
      ifInState: "s1",
      create: { tmp: { name: "TMP", text: "tmp", accountIds: ["me"], sortOrder: 2 } },
      update: { b: { sortOrder: 0 }, a: { text: "new", sortOrder: 1 } },
      destroy: ["c"],
    });
  });
});

describe("signatureInDraft", () => {
  it("finds the mailbox's signature in a stored draft's text, the longest first", () => {
    const signatures = [
      sig("short", "Alex"),
      sig("full", "Alex Morgan\nNorthwind"),
      sig("team", "Desk", ["support"]),
    ];
    expect(signatureInDraft(signatures, "me", "Hi,\n\n--\nAlex Morgan\n Northwind")).toBe("full");
    expect(signatureInDraft(signatures, "me", "Thanks, Alex")).toBe("short");
    expect(signatureInDraft(signatures, "me", "Desk")).toBeUndefined();
  });
});

describe("mail signatures store", () => {
  it("moves the device's signatures up when the account has none, then forgets them", async () => {
    const onDevice = device([sig("local", "Alex")]);
    const store = createMemoryMailSignatures([], onDevice);

    await vi.waitFor(async () =>
      expect((await loaded(store)).map((s) => s.text)).toEqual(["Alex"]),
    );
    expect(onDevice.forget).toHaveBeenCalledOnce();
    // The server gave it its own id.
    expect(store.getSnapshot().signatures[0].id).not.toBe("local");
  });

  it("moves a device signature the account lacks, and forgets only what is there", async () => {
    const onDevice = device([sig("local-a", "A"), sig("local-b", "B")]);
    const store = createMemoryMailSignatures([sig("server", "A")], onDevice);

    await vi.waitFor(async () =>
      expect((await loaded(store)).map((s) => s.text)).toEqual(["A", "B"]),
    );
    expect(onDevice.forget).toHaveBeenCalledOnce();
  });

  it("does not write before the server list is known", async () => {
    const write = vi.fn(async () => ({ created: {}, state: "2" }));
    const store = createMailSignaturesStore({
      read: async () => {
        throw new Error("offline");
      },
      write,
      readCached: async () => [sig("cached")],
    });
    await loaded(store);
    expect(store.getSnapshot().synced).toBe(false);
    await expect(store.save([{ ...sig("cached"), text: "edited" }])).rejects.toThrow("offline");
    expect(write).not.toHaveBeenCalled();
  });

  it("reads the list again on refresh", async () => {
    let rows = [sig("a")];
    const store = createMailSignaturesStore({
      read: async () => ({ signatures: rows, state: "1" }),
      write: async () => ({ created: {}, state: "2" }),
    });
    await loaded(store);
    rows = [sig("a"), sig("b")];
    expect(await store.refresh()).toBe(true);
    expect(store.getSnapshot().signatures.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("keeps the device's copy when the upload fails, for the next load", async () => {
    const onDevice = device([sig("local")]);
    const transport: MailSignaturesTransport = {
      read: async () => ({ signatures: [], state: "1" }),
      write: async () => {
        throw new Error("offline");
      },
    };
    await loaded(createMailSignaturesStore(transport, onDevice));
    expect(onDevice.forget).not.toHaveBeenCalled();
  });

  it("offline, shows the device copy and the old prefs list", async () => {
    const transport: MailSignaturesTransport = {
      read: async () => {
        throw new Error("offline");
      },
      write: async () => ({ created: {}, state: "1" }),
      readCached: async () => [sig("cached")],
    };
    expect((await loaded(createMailSignaturesStore(transport))).map((s) => s.id)).toEqual([
      "cached",
    ]);
  });

  it("saves new, changed and removed signatures in order, and rolls back when refused", async () => {
    const store = createMemoryMailSignatures([sig("m-a"), sig("m-b")]);
    const [a, b] = await loaded(store);

    await store.save([{ ...b, text: "changed" }, sig("tmp", "new")]);
    const after = store.getSnapshot().signatures;
    expect(after.map((s) => s.text)).toEqual(["changed", "new"]);
    expect(after[1].id).not.toBe("tmp");
    expect(after.some((s) => s.id === a.id)).toBe(false);

    const refusing = createMailSignaturesStore({
      read: async () => ({ signatures: [sig("x")], state: "1" }),
      write: async () => {
        throw new Error("refused");
      },
    });
    await loaded(refusing);
    await expect(refusing.save([])).rejects.toThrow("refused");
    expect(refusing.getSnapshot().signatures.map((s) => s.id)).toEqual(["x"]);
  });
});
