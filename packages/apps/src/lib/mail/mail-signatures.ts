import { useEffect, useSyncExternalStore } from "react";
import { useJmapPushConnected, useJmapStateChange } from "@/lib/api/wgw/use-jmap-state-change";

/** A signature you wrote, and the mailboxes compose may offer it for. */
export type MailSignature = {
  id: string;
  name: string;
  /** Plain text. */
  text: string;
  /** Mail account ids it applies to; empty applies to none. */
  accountIds: string[];
};

export type MailSignaturesState = {
  /** In order: the first that applies to a mailbox is the one compose starts with. */
  signatures: readonly MailSignature[];
  /** False until the list was read (from the device or the server) once. */
  loaded: boolean;
  /** False until the server answered once: changes wait for it. */
  synced: boolean;
};

/**
 * Your signatures (#401), kept in your account: the same on every device and in every tab. Read
 * once per session, with a copy on the device for offline. Changing them needs a connection;
 * a change shows at once and rolls back when the server refuses.
 */
export type MailSignatures = {
  getSnapshot: () => MailSignaturesState;
  subscribe: (listener: () => void) => () => void;
  /** Reads the list once per session; later calls do nothing. */
  ensureLoaded: () => void;
  /** Reads the list again (another tab or device saved, or the connection came back). */
  refresh: () => Promise<boolean>;
  /** Saves the whole list in this order: new, changed, moved and removed signatures. */
  save: (next: readonly MailSignature[]) => Promise<void>;
};

/** One write: new signatures by a temporary id, changes by id, in `sortOrder`. */
export type MailSignaturesWrite = {
  /** The state the change was made on; the server refuses it when the list moved since. */
  ifInState: string | null;
  create: Record<string, Omit<MailSignature, "id"> & { sortOrder: number }>;
  update: Record<string, Partial<Omit<MailSignature, "id">> & { sortOrder?: number }>;
  destroy: string[];
};

/** Where the list lives: the server, plus an optional copy on the device for offline. */
export type MailSignaturesTransport = {
  read: () => Promise<{ signatures: MailSignature[]; state: string }>;
  /** Answers the server's ids for the new ones and the new state. */
  write: (
    change: MailSignaturesWrite,
  ) => Promise<{ created: Record<string, string>; state: string }>;
  readCached?: () => Promise<MailSignature[] | null>;
  writeCached?: (signatures: readonly MailSignature[]) => Promise<void>;
};

/** Signatures this device kept before they lived in the account; moved up once, then forgotten. */
export type MailSignaturesOnDevice = {
  read: () => MailSignature[];
  forget: () => void;
};

/** The signatures compose may offer for an account, in your order. */
export function signaturesFor(
  signatures: readonly MailSignature[],
  accountId: string,
): MailSignature[] {
  return signatures.filter((signature) => signature.accountIds.includes(accountId));
}

/** The signature compose starts with for an account: the first that applies, or none. */
export function defaultSignatureFor(
  signatures: readonly MailSignature[],
  accountId: string,
): MailSignature | null {
  return signaturesFor(signatures, accountId)[0] ?? null;
}

/**
 * The signature a stored draft carries: the longest of the mailbox's signatures whose text is in
 * the draft's text, so a draft opened again (on any device) can still swap it. Undefined: none.
 */
export function signatureInDraft(
  signatures: readonly MailSignature[],
  accountId: string,
  text: string,
): string | undefined {
  const flat = (value: string) => value.replace(/\s+/g, " ").trim();
  const body = flat(text);
  return signaturesFor(signatures, accountId)
    .filter((signature) => flat(signature.text) !== "" && body.includes(flat(signature.text)))
    .sort((a, b) => flat(b.text).length - flat(a.text).length)[0]?.id;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** What turns `before` into `next`: only what changed, positions as `sortOrder`. */
export function mailSignaturesWrite(
  before: readonly MailSignature[],
  next: readonly MailSignature[],
  ifInState: string | null,
): MailSignaturesWrite {
  const known = new Map(before.map((signature, index) => [signature.id, { signature, index }]));
  const write: MailSignaturesWrite = { ifInState, create: {}, update: {}, destroy: [] };
  next.forEach((signature, sortOrder) => {
    const { id, name, text, accountIds } = signature;
    const old = known.get(id);
    if (!old) {
      write.create[id] = { name, text, accountIds, sortOrder };
      return;
    }
    const patch: MailSignaturesWrite["update"][string] = {};
    if (old.signature.name !== name) patch.name = name;
    if (old.signature.text !== text) patch.text = text;
    if (!sameIds(old.signature.accountIds, accountIds)) patch.accountIds = accountIds;
    if (old.index !== sortOrder) patch.sortOrder = sortOrder;
    if (Object.keys(patch).length > 0) write.update[id] = patch;
  });
  const kept = new Set(next.map((signature) => signature.id));
  write.destroy = before.filter((signature) => !kept.has(signature.id)).map(({ id }) => id);
  return write;
}

const isEmptyWrite = (write: MailSignaturesWrite) =>
  Object.keys(write.create).length === 0 &&
  Object.keys(write.update).length === 0 &&
  write.destroy.length === 0;

/**
 * The list as a small store: read once (device copy first, then the server), again on a push.
 * The first read also moves signatures this device kept in its prefs up to the account, the ones
 * it lacks; each is forgotten on the device once it is there.
 */
export function createMailSignaturesStore(
  transport: MailSignaturesTransport,
  onDevice?: MailSignaturesOnDevice,
): MailSignatures {
  let state: MailSignaturesState = { signatures: [], loaded: false, synced: false };
  // The list as the server has it, and its JMAP state: what the next write starts from.
  let server: { signatures: readonly MailSignature[]; state: string | null } = {
    signatures: [],
    state: null,
  };
  let started = false;
  const listeners = new Set<() => void>();

  const set = (signatures: readonly MailSignature[], loaded = true, synced = state.synced) => {
    state = { signatures, loaded, synced };
    for (const listener of listeners) listener();
  };
  const fromServer = (signatures: readonly MailSignature[], serverState: string) => {
    server = { signatures, state: serverState };
    set(signatures, true, true);
    void transport.writeCached?.(signatures).catch(() => {});
  };
  const reread = async () => {
    const read = await transport.read();
    fromServer(read.signatures, read.state);
  };

  // What the server accepts: a name up to 100, a text up to 10000, 50 signatures in all.
  const moveFromDevice = async () => {
    const local = onDevice?.read() ?? [];
    if (local.length === 0) return;
    const onServer = (signature: MailSignature) =>
      server.signatures.some(
        (kept) => kept.text === signature.text && sameIds(kept.accountIds, signature.accountIds),
      );
    const missing = local.filter((signature) => !onServer(signature));
    const room = Math.max(0, 50 - server.signatures.length);
    const moving = missing.slice(0, room).map((signature, index) => ({
      ...signature,
      id: `device-${index}`,
      name: signature.name.slice(0, 100),
      text: signature.text.slice(0, 10000),
    }));
    if (moving.length > 0) {
      await transport.write(
        mailSignaturesWrite(server.signatures, [...server.signatures, ...moving], server.state),
      );
      await reread();
    }
    // Only what is now in the account is forgotten; the rest is tried again next load.
    if (moving.length === missing.length) onDevice?.forget();
  };

  const ensureLoaded = () => {
    if (started) return;
    started = true;
    void (async () => {
      const cached = await transport.readCached?.().catch(() => null);
      if (cached && !state.loaded) set(cached);
      try {
        await reread();
      } catch {
        // Offline or a failed read: the device copy (or an empty list) stays; asked again next load.
        if (!state.loaded) set(onDevice?.read() ?? []);
        started = false;
        return;
      }
      // A move that fails is tried again on the next load; the device copy stays until then.
      await moveFromDevice().catch(() => {});
    })();
  };

  const refresh = async () => {
    if (!started) {
      ensureLoaded();
      return true;
    }
    try {
      await reread();
      return true;
    } catch {
      return false;
    }
  };

  const save = async (next: readonly MailSignature[]) => {
    // Nothing to diff against before the server answered: read it first, or refuse.
    if (server.state === null) await reread();
    const write = mailSignaturesWrite(server.signatures, next, server.state);
    if (isEmptyWrite(write)) return;
    set([...next]);
    try {
      const { created } = await transport.write(write);
      // New signatures take the server's ids; a reread gives the state and what the server kept.
      set(next.map((signature) => ({ ...signature, id: created[signature.id] ?? signature.id })));
      await reread();
    } catch (error) {
      // Refused, or another device saved first: show the server's list again.
      set(server.signatures);
      await reread().catch(() => {});
      throw error;
    }
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensureLoaded,
    refresh,
    save,
  };
}

/** A list kept in memory: stories, tests and a build without an API. */
export function createMemoryMailSignatures(
  initial: readonly MailSignature[] = [],
  onDevice?: MailSignaturesOnDevice,
): MailSignatures {
  let rows: MailSignature[] = [...initial];
  let version = 1;
  let next = 1;
  return createMailSignaturesStore(
    {
      read: async () => ({ signatures: rows, state: String(version) }),
      write: async (change) => {
        if (change.ifInState !== null && change.ifInState !== String(version)) {
          throw new Error("stateMismatch");
        }
        const created: Record<string, string> = {};
        const ordered = rows.map((row, index) => ({ row, sortOrder: index }));
        for (const [temporary, properties] of Object.entries(change.create)) {
          const { sortOrder, ...signature } = properties;
          created[temporary] = `m${next++}`;
          ordered.push({ row: { id: created[temporary], ...signature }, sortOrder });
        }
        const kept = ordered
          .filter(({ row }) => !change.destroy.includes(row.id))
          .map(({ row, sortOrder }) => {
            const { sortOrder: moved, ...patch } = change.update[row.id] ?? {};
            return { row: { ...row, ...patch }, sortOrder: moved ?? sortOrder };
          });
        rows = kept.sort((a, b) => a.sortOrder - b.sortOrder).map(({ row }) => row);
        version++;
        return { created, state: String(version) };
      },
    },
    onDevice,
  );
}

const EMPTY: MailSignaturesState = { signatures: [], loaded: false, synced: false };
const MAIL_SIGNATURE_TYPES = ["MailSignature"];
const NO_SUBSCRIPTION = () => () => {};

/** The list, read once per session when first used. Without a store: empty. */
export function useMailSignatures(store: MailSignatures | undefined): MailSignaturesState {
  useEffect(() => store?.ensureLoaded(), [store]);
  // Another tab or device saved: read the list again.
  useJmapStateChange(MAIL_SIGNATURE_TYPES, async () => (await store?.refresh()) ?? true);
  const connected = useJmapPushConnected();
  useEffect(() => {
    if (connected) void store?.refresh();
  }, [connected, store]);
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? (() => EMPTY),
    store?.getSnapshot ?? (() => EMPTY),
  );
}
