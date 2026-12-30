import { describe, expect, it, vi } from "vitest";
import {
  createMailSignaturesStore,
  createMemoryMailSignatures,
  createMemoryMailSignaturesServer,
  mailSignatureOps,
  signatureInDraft,
  type MailSignature,
  type MailSignatures,
  type MailSignaturesOnDeviceCopy,
} from "@/lib/mail/mail-signatures";

const sig = (id: string, text = id, accountIds = ["me"]): MailSignature => ({
  id,
  name: id.toUpperCase(),
  text,
  accountIds,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function loaded(store: MailSignatures) {
  store.ensureLoaded();
  await vi.waitFor(() => expect(store.getSnapshot().loaded).toBe(true));
  // The read, a move from the device and a flush settle.
  for (let i = 0; i < 5; i++) await settle();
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

const texts = (signatures: readonly MailSignature[]) => signatures.map((s) => s.text);

describe("mailSignatureOps", () => {
  it("makes one change per signature, only what changed, positions as sortOrder", () => {
    const before = [sig("a"), sig("b"), sig("c")];
    const next = [sig("b"), { ...sig("a"), text: "new" }, sig("tmp")];
    expect(mailSignatureOps(before, next)).toEqual([
      { kind: "update", id: "b", patch: { sortOrder: 0 } },
      { kind: "update", id: "a", patch: { text: "new", sortOrder: 1 } },
      {
        kind: "create",
        id: "tmp",
        fields: { name: "TMP", text: "tmp", accountIds: ["me"], sortOrder: 2 },
      },
      { kind: "destroy", id: "c" },
    ]);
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
  it("moves the device's old signatures up when the account lacks them, then forgets them", async () => {
    const onDevice = device([sig("local", "Alex")]);
    const server = createMemoryMailSignaturesServer([sig("kept", "Desk")]);
    const store = createMailSignaturesStore(server.transport(), onDevice);

    await loaded(store);
    await vi.waitFor(() => expect(texts(server.rows())).toEqual(["Desk", "Alex"]));
    expect(onDevice.forget).toHaveBeenCalledOnce();
    // The server named it.
    expect(store.getSnapshot().signatures[1].id).toMatch(/^m/);
    expect(store.getSnapshot().pendingIds).toEqual([]);
  });

  it("does not move an old signature the account already has", async () => {
    const onDevice = device([sig("local", "Desk")]);
    const server = createMemoryMailSignaturesServer([sig("kept", "Desk")]);
    await loaded(createMailSignaturesStore(server.transport(), onDevice));
    expect(texts(server.rows())).toEqual(["Desk"]);
    expect(onDevice.forget).toHaveBeenCalledOnce();
  });

  it("edits offline at once, keeps the queue through a reload, and sends it once back online", async () => {
    const server = createMemoryMailSignaturesServer([sig("m-a", "A"), sig("m-b", "B")]);
    const cache = { copy: null as MailSignaturesOnDeviceCopy | null };
    const first = createMailSignaturesStore(server.transport(cache));
    const [a, b] = await loaded(first);

    server.online = false;
    await first.save([{ ...b, text: "B offline" }, sig("new", "Fresh")]);
    expect(texts(first.getSnapshot().signatures)).toEqual(["B offline", "Fresh"]);
    expect(first.getSnapshot().pendingIds).toEqual(["m-b", "new", a.id]);
    expect(texts(server.rows())).toEqual(["A", "B"]);

    // A reload while still offline: the device copy shows the edits, still waiting.
    const second = createMailSignaturesStore(server.transport(cache));
    expect(texts(await loaded(second))).toEqual(["B offline", "Fresh"]);
    expect(second.getSnapshot().pendingIds).toHaveLength(3);

    server.online = true;
    await expect(second.refresh()).resolves.toBe(true);
    expect(texts(server.rows())).toEqual(["B offline", "Fresh"]);
    expect(second.getSnapshot().pendingIds).toEqual([]);
    expect(cache.copy?.pending).toEqual([]);
  });

  it("gives a new signature the server's id, and a later change before the flush goes to it", async () => {
    const server = createMemoryMailSignaturesServer();
    const store = createMailSignaturesStore(server.transport());
    await loaded(store);
    server.online = false;
    await store.save([sig("device-1", "First")]);
    await store.save([{ ...sig("device-1", "First"), name: "Renamed" }]);
    expect(store.getSnapshot().pendingIds).toEqual(["device-1"]);

    server.online = true;
    await store.refresh();
    const [only] = store.getSnapshot().signatures;
    expect(only.id).toMatch(/^m/);
    expect(server.rows()).toEqual([
      { id: only.id, name: "Renamed", text: "First", accountIds: ["me"], sortOrder: 0 },
    ]);
  });

  it("makes one signature when a create is sent again after its answer was lost", async () => {
    const server = createMemoryMailSignaturesServer();
    const inner = server.transport();
    let loseAnswer = true;
    const store = createMailSignaturesStore({
      ...inner,
      write: async (change) => {
        const result = await inner.write(change);
        if (loseAnswer) {
          loseAnswer = false;
          throw new Error("connection dropped");
        }
        return result;
      },
    });
    await loaded(store);

    await store.save([sig("device-1", "First")]);
    expect(server.rows()).toHaveLength(1);
    expect(store.getSnapshot().pendingIds).toEqual(["device-1"]);

    // The queue sends the create again; the server knows its device id.
    await store.refresh();
    expect(server.rows()).toHaveLength(1);
    expect(store.getSnapshot().signatures.map((s) => s.id)).toEqual([server.rows()[0].id]);
    expect(store.getSnapshot().pendingIds).toEqual([]);
  });

  describe("after a create's answer was lost", () => {
    const lost = async () => {
      const server = createMemoryMailSignaturesServer();
      const inner = server.transport();
      let loseAnswer = true;
      const store = createMailSignaturesStore({
        ...inner,
        write: async (change) => {
          const result = await inner.write(change);
          if (loseAnswer) {
            loseAnswer = false;
            throw new Error("connection dropped");
          }
          return result;
        },
      });
      await loaded(store);
      await store.save([sig("device-1", "First")]);
      return { server, store };
    };

    it("keeps a later edit", async () => {
      const { server, store } = await lost();
      await store.save([{ ...sig("device-1", "First"), name: "Renamed" }]);
      await store.refresh();
      expect(server.rows()).toHaveLength(1);
      expect(server.rows()[0].name).toBe("Renamed");
      expect(store.getSnapshot().signatures.map((s) => s.name)).toEqual(["Renamed"]);
    });

    it("keeps a later delete", async () => {
      const { server, store } = await lost();
      await store.save([]);
      await store.refresh();
      expect(server.rows()).toEqual([]);
      expect(store.getSnapshot().signatures).toEqual([]);
    });

    const lostOffline = async () => {
      const server = createMemoryMailSignaturesServer();
      const cache = { copy: null as MailSignaturesOnDeviceCopy | null };
      const inner = server.transport(cache);
      const store = createMailSignaturesStore({
        ...inner,
        write: async (change) => {
          await inner.write(change);
          server.online = false;
          throw new Error("connection dropped");
        },
      });
      await loaded(store);
      await store.save([sig("device-1", "First")]);
      return { server, cache, store };
    };

    it("keeps a later edit through a reload", async () => {
      const { server, cache, store } = await lostOffline();
      await store.save([{ ...sig("device-1", "First"), name: "Renamed" }]);
      const second = createMailSignaturesStore(server.transport(cache));
      server.online = true;
      await second.refresh();
      expect(server.rows()).toHaveLength(1);
      expect(server.rows()[0].name).toBe("Renamed");
    });

    it("keeps a later delete through a reload", async () => {
      const { server, cache, store } = await lostOffline();
      await store.save([]);
      const second = createMailSignaturesStore(server.transport(cache));
      server.online = true;
      await second.refresh();
      expect(server.rows()).toEqual([]);
    });
  });

  it("names the server's id for a device id, so a view that held the device id can still reach it", async () => {
    const server = createMemoryMailSignaturesServer();
    const store = createMailSignaturesStore(server.transport());
    await loaded(store);
    server.online = false;
    await store.save([sig("device-1", "First")]);
    server.online = true;
    await store.refresh();
    const [only] = store.getSnapshot().signatures;
    expect(store.getSnapshot().renamed).toEqual({ "device-1": only.id });
  });

  it("keeps a save when writing the device copy fails", async () => {
    const server = createMemoryMailSignaturesServer([sig("m-a", "old")]);
    const cache = { copy: null as MailSignaturesOnDeviceCopy | null };
    const base = server.transport(cache);
    let broken = false;
    const store = createMailSignaturesStore({
      ...base,
      writeCached: async (copy) => {
        if (broken) throw new Error("quota");
        await base.writeCached?.(copy);
      },
    });
    const [a] = await loaded(store);
    broken = true;
    await store.save([{ ...a, text: "new" }]);
    await store.refresh();
    expect(texts(server.rows())).toEqual(["new"]);
  });

  it("sends an edit made during a request once when the device copy cannot be written", async () => {
    const server = createMemoryMailSignaturesServer([sig("m-a", "old")]);
    const base = server.transport();
    let broken = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const write = vi.fn(async (...args: Parameters<typeof base.write>) => {
      calls += 1;
      if (calls === 1) await gate;
      return base.write(...args);
    });
    const store = createMailSignaturesStore({
      ...base,
      write,
      writeCached: async () => {
        if (broken) throw new Error("quota");
      },
    });
    const [a] = await loaded(store);
    broken = true;
    const first = store.save([{ ...a, text: "edit" }]);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const second = store.save([{ ...a, text: "edit" }, sig("new", "Fresh")]);
    await settle();
    release();
    await Promise.all([first, second]);
    await store.refresh();
    expect(write.mock.calls.length).toBeLessThanOrEqual(3);
    expect(texts(server.rows())).toEqual(["edit", "Fresh"]);
  });

  it("drops a change to a signature another device deleted, quietly", async () => {
    const server = createMemoryMailSignaturesServer([sig("m-a", "A"), sig("m-b", "B")]);
    const store = createMailSignaturesStore(server.transport());
    const [a, b] = await loaded(store);
    server.online = false;
    await store.save([{ ...a, text: "A offline" }, b]);

    server.remove(a.id);
    server.online = true;
    await expect(store.refresh()).resolves.toBe(true);
    expect(texts(store.getSnapshot().signatures)).toEqual(["B"]);
    expect(store.getSnapshot().pendingIds).toEqual([]);
    expect(store.getSnapshot().failedIds).toEqual([]);
  });

  it("keeps both when two devices change different signatures", async () => {
    const server = createMemoryMailSignaturesServer([sig("m-a", "A"), sig("m-b", "B")]);
    const laptop = createMailSignaturesStore(server.transport());
    const phone = createMailSignaturesStore(server.transport());
    const [a, b] = await loaded(laptop);
    await loaded(phone);

    server.online = false;
    await laptop.save([{ ...a, text: "A laptop" }, b]);
    await phone.save([a, { ...b, text: "B phone" }]);
    server.online = true;
    await laptop.refresh();
    await phone.refresh();
    await laptop.refresh();

    expect(texts(server.rows())).toEqual(["A laptop", "B phone"]);
    expect(texts(laptop.getSnapshot().signatures)).toEqual(["A laptop", "B phone"]);
    expect(texts(phone.getSnapshot().signatures)).toEqual(["A laptop", "B phone"]);
  });

  it("marks a change the server refuses, keeps it on the device, and tries again when saved", async () => {
    const server = createMemoryMailSignaturesServer();
    const store = createMailSignaturesStore(server.transport());
    await loaded(store);
    server.refuse["device-1"] = "invalidProperties";
    await store.save([sig("device-1", "Too long")]);
    expect(store.getSnapshot().failedIds).toEqual(["device-1"]);
    expect(texts(store.getSnapshot().signatures)).toEqual(["Too long"]);

    delete server.refuse["device-1"];
    await store.save([{ ...sig("device-1", "Short") }]);
    expect(store.getSnapshot().failedIds).toEqual([]);
    expect(texts(server.rows())).toEqual(["Short"]);
  });

  it("offline at the first load, shows the device copy, else the old prefs list", async () => {
    const server = createMemoryMailSignaturesServer();
    server.online = false;
    const cache = {
      copy: { server: [{ ...sig("cached"), sortOrder: 0 }], pending: [], failed: [] },
    };
    expect(
      (await loaded(createMailSignaturesStore(server.transport(cache)))).map((s) => s.id),
    ).toEqual(["cached"]);
    const old = createMailSignaturesStore(server.transport(), device([sig("old")]));
    expect((await loaded(old)).map((s) => s.id)).toEqual(["old"]);
  });

  it("reads the list again on refresh", async () => {
    const server = createMemoryMailSignaturesServer([sig("m-a")]);
    const store = createMailSignaturesStore(server.transport());
    await loaded(store);
    server.remove("m-a");
    await store.refresh();
    expect(store.getSnapshot().signatures).toEqual([]);
  });

  it("a memory list saves new, changed, moved and removed signatures", async () => {
    const store = createMemoryMailSignatures([sig("m-a"), sig("m-b")]);
    const [, b] = await loaded(store);
    await store.save([{ ...b, text: "changed" }, sig("tmp", "new")]);
    expect(texts(store.getSnapshot().signatures)).toEqual(["changed", "new"]);
    expect(store.getSnapshot().signatures[1].id).not.toBe("tmp");
  });

  describe("a change made while the create is being sent", () => {
    function gated() {
      const server = createMemoryMailSignaturesServer();
      const base = server.transport();
      let release: () => void = () => {};
      let waiting = false;
      let gate: Promise<void> | null = null;
      const transport = {
        ...base,
        write: async (change: Parameters<typeof base.write>[0]) => {
          if (Object.keys(change.create).length > 0 && !gate) {
            waiting = true;
            gate = new Promise<void>((resolve) => (release = resolve));
            await gate;
          }
          return base.write(change);
        },
      };
      return { server, transport, release: () => release(), isWaiting: () => waiting };
    }

    it("renames the one signature, not a second copy", async () => {
      const { server, transport, release, isWaiting } = gated();
      const store = createMailSignaturesStore(transport);
      await loaded(store);
      const first = store.save([sig("new", "Fresh")]);
      await vi.waitFor(() => expect(isWaiting()).toBe(true));
      const second = store.save([{ ...sig("new", "Fresh"), name: "Renamed" }]);
      release();
      await Promise.all([first, second]);
      await vi.waitFor(() => expect(server.rows().map((r) => r.name)).toEqual(["Renamed"]));
      expect(store.getSnapshot().signatures.map((s) => s.name)).toEqual(["Renamed"]);
    });

    it("deletes the one signature: nothing comes back", async () => {
      const { server, transport, release, isWaiting } = gated();
      const store = createMailSignaturesStore(transport);
      await loaded(store);
      const first = store.save([sig("new", "Fresh")]);
      await vi.waitFor(() => expect(isWaiting()).toBe(true));
      const second = store.save([]);
      release();
      await Promise.all([first, second]);
      await vi.waitFor(() => expect(server.rows()).toEqual([]));
      expect(store.getSnapshot().signatures).toEqual([]);
    });
  });

  describe("two tabs of one user", () => {
    it("send a queued create once", async () => {
      const server = createMemoryMailSignaturesServer();
      const cache: { copy: MailSignaturesOnDeviceCopy | null } = { copy: null };
      const one = createMailSignaturesStore(server.transport(cache));
      await loaded(one);
      server.online = false;
      await one.save([sig("new", "Fresh")]);
      const two = createMailSignaturesStore(server.transport(cache));
      await loaded(two);
      expect(texts(two.getSnapshot().signatures)).toEqual(["Fresh"]);
      server.online = true;
      await Promise.all([one.refresh(), two.refresh()]);
      await settle();
      expect(texts(server.rows())).toEqual(["Fresh"]);
    });

    it("do not lose a change one queued when the other refreshes", async () => {
      const server = createMemoryMailSignaturesServer([sig("m-a")]);
      const cache: { copy: MailSignaturesOnDeviceCopy | null } = { copy: null };
      const one = createMailSignaturesStore(server.transport(cache));
      const two = createMailSignaturesStore(server.transport(cache));
      const [a] = await loaded(one);
      await loaded(two);
      server.online = false;
      await one.save([{ ...a, text: "Edited" }]);
      server.online = true;
      await two.refresh();
      const three = createMailSignaturesStore(server.transport(cache));
      await loaded(three);
      expect(texts(server.rows())).toEqual(["Edited"]);
      expect(texts(three.getSnapshot().signatures)).toEqual(["Edited"]);
    });
  });
});
