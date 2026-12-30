import { useEffect, useSyncExternalStore } from "react";
import { useLivePull } from "@/lib/live/use-live-pull";
import { useJmapPushConnected } from "@/lib/api/wgw/use-jmap-state-change";
import { withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";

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
  /** False until the server answered once. */
  synced: boolean;
  /** Signatures changed on this device that the server does not have yet. */
  pendingIds: readonly string[];
  /** Signatures the server refused (a size limit): shown as saved here until changed again. */
  failedIds: readonly string[];
  /** Device id => server id of signatures created in this session, for views that still hold the device id. */
  renamed: Readonly<Record<string, string>>;
};

/**
 * Your signatures (#401), kept in your account: the same on every device and in every tab. Read
 * once per session, with a copy on the device. Offline-first: a change shows and is kept on the
 * device at once, waits in a queue (which survives a reload) and goes to the server per
 * signature once there is a connection. The last write wins per signature.
 */
export type MailSignatures = {
  getSnapshot: () => MailSignaturesState;
  subscribe: (listener: () => void) => () => void;
  /** Reads the list once per session; later calls do nothing. */
  ensureLoaded: () => void;
  /** Sends what waits and reads the list again (another tab or device saved, or back online). */
  refresh: () => Promise<boolean>;
  /** Saves the whole list in this order on the device, then sends the changes when it can. */
  save: (next: readonly MailSignature[]) => Promise<void>;
};

type SignatureFields = Omit<MailSignature, "id">;

/** One change to one signature, by id: a new one by its id on this device until the server names it. */
export type MailSignatureOp =
  | { kind: "create"; id: string; fields: SignatureFields & { sortOrder: number } }
  | { kind: "update"; id: string; patch: Partial<SignatureFields> & { sortOrder?: number } }
  | { kind: "destroy"; id: string };

/** One `MailSignature/set`: per-object changes, no `ifInState` (the last write wins per signature). */
export type MailSignaturesWrite = {
  create: Record<string, SignatureFields & { sortOrder: number }>;
  update: Record<string, Partial<SignatureFields> & { sortOrder?: number }>;
  destroy: string[];
};

/** What the server did with each change. */
export type MailSignaturesWriteResult = {
  /** Device id => the server's id. */
  created: Record<string, string>;
  /** Updates and destroys of signatures that are gone (another device deleted them). */
  notFound: string[];
  /** Refused for a reason (a size limit), by id. */
  refused: Record<string, string>;
};

/** A signature as the server has it, with its position. */
export type StoredMailSignature = MailSignature & { sortOrder: number };

/** What the device keeps: the server's list as last read, and the changes not sent yet. */
export type MailSignaturesOnDeviceCopy = {
  server: StoredMailSignature[];
  pending: MailSignatureOp[];
  failed: MailSignatureOp[];
  /** Changes to a create whose answer was lost, held until the next answer. */
  held?: MailSignatureOp[];
  /** Device ids of creates sent whose answer never came. */
  sentCreates?: string[];
};

/** Where the list lives: the server, plus an optional copy on the device. */
export type MailSignaturesTransport = {
  /** Names the lock that tabs of one user share while they read or change the device copy. */
  lockName?: () => string;
  read: () => Promise<{ signatures: StoredMailSignature[]; state: string }>;
  /** Throws only when the request failed as a whole (offline); per-signature results otherwise. */
  write: (change: MailSignaturesWrite) => Promise<MailSignaturesWriteResult>;
  readCached?: () => Promise<MailSignaturesOnDeviceCopy | null>;
  writeCached?: (copy: MailSignaturesOnDeviceCopy) => Promise<void>;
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

const positionOf = (signature: MailSignature, index: number) =>
  typeof (signature as Partial<StoredMailSignature>).sortOrder === "number"
    ? (signature as StoredMailSignature).sortOrder
    : index;

/**
 * The changes that turn `before` into `next`, one per signature. A signature whose position is
 * not its place in `next` gets that place as `sortOrder`, so the order settles on 0, 1, 2…
 */
export function mailSignatureOps(
  before: readonly MailSignature[],
  next: readonly MailSignature[],
): MailSignatureOp[] {
  const known = new Map(before.map((signature, index) => [signature.id, { signature, index }]));
  const ops: MailSignatureOp[] = [];
  next.forEach((signature, sortOrder) => {
    const { id, name, text, accountIds } = signature;
    const old = known.get(id);
    if (!old) {
      ops.push({
        kind: "create",
        id,
        fields: { name, text, accountIds: [...accountIds], sortOrder },
      });
      return;
    }
    const patch: Extract<MailSignatureOp, { kind: "update" }>["patch"] = {};
    if (old.signature.name !== name) patch.name = name;
    if (old.signature.text !== text) patch.text = text;
    if (!sameIds(old.signature.accountIds, accountIds)) patch.accountIds = [...accountIds];
    if (positionOf(old.signature, old.index) !== sortOrder) patch.sortOrder = sortOrder;
    if (Object.keys(patch).length > 0) ops.push({ kind: "update", id, patch });
  });
  const kept = new Set(next.map((signature) => signature.id));
  for (const signature of before) {
    if (!kept.has(signature.id)) ops.push({ kind: "destroy", id: signature.id });
  }
  return ops;
}

/** Folds a new change into the one already waiting for that signature. Null: nothing is left. */
function mergeOp(
  waiting: MailSignatureOp | undefined,
  op: MailSignatureOp,
): MailSignatureOp | null {
  if (!waiting) return op;
  if (waiting.kind === "create") {
    if (op.kind === "destroy") return null;
    if (op.kind === "update") return { ...waiting, fields: { ...waiting.fields, ...op.patch } };
    return op;
  }
  if (waiting.kind === "update" && op.kind === "update") {
    return { ...waiting, patch: { ...waiting.patch, ...op.patch } };
  }
  return op;
}

/** The server's list with the changes not sent yet, in order. */
function rebase(
  server: readonly StoredMailSignature[],
  ops: readonly MailSignatureOp[],
): StoredMailSignature[] {
  const rows = new Map(server.map((signature) => [signature.id, { ...signature }]));
  for (const op of ops) {
    if (op.kind === "create") rows.set(op.id, { id: op.id, ...op.fields });
    else if (op.kind === "destroy") rows.delete(op.id);
    else {
      const row = rows.get(op.id);
      if (row) rows.set(op.id, { ...row, ...op.patch });
    }
  }
  // Stable: equal positions keep the server's order.
  return [...rows.values()]
    .map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.sortOrder - b.row.sortOrder || a.index - b.index)
    .map(({ row }) => row);
}

function writeOf(ops: readonly MailSignatureOp[]): MailSignaturesWrite {
  const write: MailSignaturesWrite = { create: {}, update: {}, destroy: [] };
  for (const op of ops) {
    if (op.kind === "create") write.create[op.id] = op.fields;
    else if (op.kind === "update") write.update[op.id] = op.patch;
    else write.destroy.push(op.id);
  }
  return write;
}

const withId = (op: MailSignatureOp, ids: Record<string, string>): MailSignatureOp =>
  ids[op.id] ? { ...op, id: ids[op.id] } : op;

/** One turn at a time per lock name inside this page; the Web Lock covers the other tabs. */
const chains = new Map<string, Promise<void>>();

/**
 * The list as a small store, offline-first. It shows the device copy first and reads the server
 * once per session (again on a push or when the connection is back). A save changes the list on
 * the device at once and queues one change per signature; the queue is kept with the device copy
 * and sent whenever the server can be reached. A change to a signature another device deleted is
 * dropped; one the server refuses for a reason stays on the device, marked, until changed again.
 * The first read also queues the signatures this device kept in its prefs that the account lacks.
 */
export function createMailSignaturesStore(
  transport: MailSignaturesTransport,
  onDevice?: MailSignaturesOnDevice,
): MailSignatures {
  let server: StoredMailSignature[] = [];
  let pending: MailSignatureOp[] = [];
  let failed: MailSignatureOp[] = [];
  /** What a request in flight carries: later changes never merge into it. */
  let inflight: MailSignatureOp[] = [];
  /** Device ids of creates sent whose answer never came: the server may already have the row. */
  const sentCreates = new Set<string>();
  /** Changes to such a create: held until the next answer, then replayed under the server id. */
  let held: MailSignatureOp[] = [];
  /** Changes made in this tab that the device copy does not have yet. */
  let local: MailSignatureOp[] = [];
  /** The last write of the device copy failed: memory is the truth until one succeeds. */
  let storeFailed = false;
  let state: MailSignaturesState = {
    signatures: [],
    loaded: false,
    synced: false,
    pendingIds: [],
    failedIds: [],
    renamed: {},
  };
  let renamed: Record<string, string> = {};
  let started = false;
  let flushing: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const privateLock = `mail:signatures:tab-${Math.random().toString(36).slice(2)}`;

  const publish = (loaded = true, synced = state.synced) => {
    state = {
      signatures: rebase(server, [...failed, ...inflight, ...pending, ...held]),
      loaded,
      synced,
      pendingIds: [...new Set([...inflight, ...pending, ...held].map((op) => op.id))],
      failedIds: failed.map((op) => op.id),
      renamed,
    };
    for (const listener of listeners) listener();
  };

  const queue = (ops: readonly MailSignatureOp[], record = true) => {
    for (const op of ops) {
      if (record) local.push(op);
      const sentCreate = pending.find(
        (item) => item.id === op.id && item.kind === "create" && sentCreates.has(item.id),
      );
      if (sentCreate && op.kind !== "create") {
        const old = held.find((item) => item.id === op.id);
        held = held.filter((item) => item.id !== op.id);
        const merged = mergeOp(old, op);
        if (merged) held.push(merged);
        continue;
      }
      // A refused change that is changed again goes back to the queue with the new change.
      const waiting =
        pending.find((item) => item.id === op.id) ?? failed.find((item) => item.id === op.id);
      pending = pending.filter((item) => item.id !== op.id);
      failed = failed.filter((item) => item.id !== op.id);
      const merged = mergeOp(waiting, op);
      if (merged) pending.push(merged);
    }
  };

  /**
   * Every read-modify-write of the device copy, and every flush, runs one at a time across the
   * tabs of this user (and across the stores of this page).
   */
  const locked = <T>(task: () => Promise<T>): Promise<T> => {
    const name = transport.lockName?.() ?? privateLock;
    const turn: Promise<void> = chains.get(name) ?? Promise.resolve();
    const run = turn.then(() => withCrossTabLock(name, task));
    const tail: Promise<void> = run.then(
      () => {},
      () => {},
    );
    chains.set(name, tail);
    void tail.then(() => {
      if (chains.get(name) === tail) chains.delete(name);
    });
    return run;
  };

  /** In the lock: takes the device copy (other tabs may have changed it), then this tab's changes. */
  const adopt = async () => {
    let disk: MailSignaturesOnDeviceCopy | null | undefined;
    try {
      disk = transport.readCached ? await transport.readCached() : undefined;
    } catch {
      disk = undefined;
    }
    if (disk !== undefined && !storeFailed) {
      if (disk && !state.synced) server = disk.server;
      pending = disk ? [...disk.pending] : [];
      failed = disk ? [...disk.failed] : [];
      held = disk?.held ? [...disk.held] : [];
      sentCreates.clear();
      for (const id of disk?.sentCreates ?? []) sentCreates.add(id);
    }
    const mine = local;
    local = [];
    queue(mine, false);
  };
  const store = async () => {
    try {
      await transport.writeCached?.({
        server,
        pending,
        failed,
        held,
        sentCreates: [...sentCreates],
      });
      storeFailed = false;
    } catch {
      // Not on the device yet: `adopt` keeps memory over the device copy until a write succeeds.
      storeFailed = true;
    }
  };
  /** Keeps this tab's changes in the device copy without dropping another tab's. */
  const persist = () =>
    locked(async () => {
      await adopt();
      await store();
      publish(state.loaded);
    }).catch(() => {});

  const reread = async () => {
    const read = await transport.read();
    server = read.signatures;
    // A refused change whose signature is gone has nothing left to show.
    failed = failed.filter((op) => op.kind === "create" || server.some((row) => row.id === op.id));
    publish(true, true);
    await persist();
  };

  /** Sends what waits, one request. Throws when offline. In the lock. */
  const flushOnce = async () => {
    const sent = pending;
    pending = [];
    inflight = sent;
    let result: MailSignaturesWriteResult;
    try {
      result = await transport.write(writeOf(sent));
    } catch (error) {
      inflight = [];
      pending = sent;
      for (const op of sent) if (op.kind === "create") sentCreates.add(op.id);
      const mine = local;
      local = [];
      queue(mine, false);
      publish();
      await store();
      throw error;
    }
    inflight = [];
    const dropped = new Set(result.notFound);
    const refusedIds = new Set(Object.keys(result.refused));
    failed = [
      ...failed.filter((op) => !refusedIds.has(op.id)),
      ...sent.filter((op) => refusedIds.has(op.id) && !dropped.has(op.id)),
    ];
    // New signatures now carry the server's id in the list on screen too.
    renamed = { ...renamed, ...result.created };
    for (const [deviceId, id] of Object.entries(result.created)) {
      server = [...server.filter((row) => row.id !== id)];
      const op = sent.find((item) => item.id === deviceId);
      if (op?.kind === "create") server.push({ id, ...op.fields });
    }
    for (const op of sent) {
      if (op.kind === "update" && !dropped.has(op.id) && !refusedIds.has(op.id)) {
        server = server.map((row) => (row.id === op.id ? { ...row, ...op.patch } : row));
      } else if (op.kind === "destroy") {
        server = server.filter((row) => row.id !== op.id);
      }
    }
    // What arrived while the request ran goes next, under the server's ids.
    for (const op of sent) sentCreates.delete(op.id);
    const later = [...held, ...local].map((op) => withId(op, result.created));
    held = [];
    local = [];
    pending = [];
    queue(later, false);
    publish();
    await store();
  };

  const flush = (): Promise<void> => {
    if (!flushing) {
      const run = locked(async () => {
        await adopt();
        // Each round takes every waiting change off the queue; edits made meanwhile go next.
        while (pending.length > 0) await flushOnce();
        await store();
        publish(state.loaded);
      });
      // Cleared after the assignment: a run with nothing to send ends before it is assigned.
      const tracked = run.finally(() => {
        if (flushing === tracked) flushing = null;
      });
      flushing = tracked;
    }
    return flushing;
  };

  /** Sends what waits, then reads the list again; false when the server could not be reached. */
  const sync = async () => {
    try {
      await flush();
      await reread();
      return true;
    } catch {
      return false;
    }
  };

  // Signatures in the old prefs that the account lacks are queued like any new signature.
  const moveFromDevice = async () => {
    const old = onDevice?.read() ?? [];
    if (old.length === 0) return;
    const shown = state.signatures;
    const missing = old.filter(
      (signature) =>
        !shown.some(
          (kept) => kept.text === signature.text && sameIds(kept.accountIds, signature.accountIds),
        ),
    );
    const room = Math.max(0, 50 - shown.length);
    queue(
      missing.slice(0, room).map((signature, index) => ({
        kind: "create" as const,
        id: `device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${index}`,
        fields: {
          name: signature.name.slice(0, 100),
          text: signature.text.slice(0, 10000),
          accountIds: [...signature.accountIds],
          sortOrder: shown.length + index,
        },
      })),
    );
    publish();
    await persist();
    onDevice?.forget();
  };

  let loading: Promise<void> = Promise.resolve();
  const ensureLoaded = () => {
    if (started) return;
    started = true;
    loading = (async () => {
      const cached = await transport.readCached?.().catch(() => null);
      if (cached && !state.synced) {
        // Changes made on this device meanwhile go after the ones it kept.
        await locked(async () => {
          await adopt();
          await store();
        }).catch(() => {});
        publish(true, false);
      }
      try {
        await reread();
      } catch {
        // Offline or a failed read: the device copy (or the old prefs list) stays; asked again later.
        if (!state.loaded) {
          if (!cached) {
            server = (onDevice?.read() ?? []).map((signature, index) => ({
              ...signature,
              sortOrder: index,
            }));
          }
          publish(true, false);
        }
        started = false;
        return;
      }
      await moveFromDevice();
      await sync();
    })();
  };

  const refresh = async () => {
    if (!started) {
      ensureLoaded();
      await loading;
      return true;
    }
    return sync();
  };

  const save = async (next: readonly MailSignature[]) => {
    const ops = mailSignatureOps(state.signatures, next);
    // Saved again unchanged: a refused change is tried again.
    const retried = failed.filter((op) => next.some((signature) => signature.id === op.id));
    if (ops.length === 0 && retried.length === 0) return;
    queue([...retried, ...ops]);
    publish(state.loaded);
    const saved = persist();
    if (state.synced) await sync();
    else await saved;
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

/** A server in memory: stories, tests and a build without an API. `online` false fails every call. */
export function createMemoryMailSignaturesServer(initial: readonly MailSignature[] = []) {
  let rows: StoredMailSignature[] = initial.map((signature, index) => ({
    ...signature,
    sortOrder: index,
  }));
  let version = 1;
  let next = 1;
  /** Device id => id, as the server keeps `clientId`: a create sent again makes no new row. */
  const made = new Map<string, string>();
  const server = {
    online: true,
    /** The ids a /set gets refused, by id, with the reason. */
    refuse: {} as Record<string, string>,
    rows: () => [...rows].sort((a, b) => a.sortOrder - b.sortOrder),
    remove: (id: string) => {
      rows = rows.filter((row) => row.id !== id);
      version++;
    },
    transport: (cache?: { copy: MailSignaturesOnDeviceCopy | null }): MailSignaturesTransport => ({
      read: async () => {
        if (!server.online) throw new Error("offline");
        return { signatures: server.rows(), state: String(version) };
      },
      write: async (change) => {
        if (!server.online) throw new Error("offline");
        const result: MailSignaturesWriteResult = { created: {}, notFound: [], refused: {} };
        for (const [deviceId, fields] of Object.entries(change.create)) {
          if (server.refuse[deviceId]) {
            result.refused[deviceId] = server.refuse[deviceId];
            continue;
          }
          const known = made.get(deviceId);
          if (known) {
            result.created[deviceId] = known;
            continue;
          }
          const id = `m${next++}`;
          made.set(deviceId, id);
          result.created[deviceId] = id;
          rows.push({ id, ...fields });
        }
        for (const [id, patch] of Object.entries(change.update)) {
          if (server.refuse[id]) result.refused[id] = server.refuse[id];
          else if (!rows.some((row) => row.id === id)) result.notFound.push(id);
          else rows = rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
        }
        for (const id of change.destroy) {
          if (!rows.some((row) => row.id === id)) result.notFound.push(id);
          rows = rows.filter((row) => row.id !== id);
        }
        version++;
        return result;
      },
      ...(cache
        ? {
            readCached: async () => cache.copy,
            writeCached: async (copy: MailSignaturesOnDeviceCopy) => {
              cache.copy = structuredClone(copy);
            },
          }
        : {}),
    }),
  };
  return server;
}

/** A list kept in memory: stories, tests and a build without an API. */
export function createMemoryMailSignatures(
  initial: readonly MailSignature[] = [],
  onDevice?: MailSignaturesOnDevice,
): MailSignatures {
  return createMailSignaturesStore(createMemoryMailSignaturesServer(initial).transport(), onDevice);
}

const EMPTY: MailSignaturesState = {
  signatures: [],
  loaded: false,
  synced: false,
  pendingIds: [],
  failedIds: [],
  renamed: {},
};
const NO_SUBSCRIPTION = () => () => {};

/** The list, read once per session when first used. Without a store: empty. */
export function useMailSignatures(store: MailSignatures | undefined): MailSignaturesState {
  useEffect(() => store?.ensureLoaded(), [store]);
  // Another tab or device saved: read the list again.
  useLivePull("MailSignatures", () => store?.refresh() ?? true, { enabled: store !== undefined });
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
