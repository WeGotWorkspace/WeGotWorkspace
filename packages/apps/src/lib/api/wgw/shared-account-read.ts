import { settleAccountOrigin } from "@/lib/api/wgw/external-account";
import { withCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import { crossTabTopic } from "@/lib/offline/core/cross-tab-topic";
import { readPushHealthy } from "@/lib/offline/core/push-health";
import {
  meFromUserSettings,
  readUserSettings,
  settingsStateFromUserSettings,
} from "@/lib/api/wgw/user-settings-jmap";
import { loadProjectsAccountRead } from "@/lib/api/wgw/projects-jmap";

/** The answer of one GET: `json` only when the server said OK. */
export type AccountRead =
  { ok: true; status: number; json: Record<string, unknown> } | { ok: false; status: number };

/**
 * Safety net, not the freshness rule. A write, a sign-out or a sign-in as
 * another user drops the shared value at once. This only bounds how long a
 * change made elsewhere (an admin turning an app off for this account) can go
 * unseen by a browser that never wrote anything itself. `UserSettings` uses it
 * only while push is down: a healthy stream rings when they change (#3221).
 */
export const ACCOUNT_READ_MAX_AGE_MS = 60_000;

const STORAGE_PREFIX = "wgw.account-read.v1.";
const CHANNEL_PREFIX = "wgw.account-read.";

/** `state`: the push state the answer was read for (`readForState`), null for a plain read. */
type Stored = { identity: string; at: number; state: string | null; json: Record<string, unknown> };

type Message =
  | {
      type: "set";
      identity: string;
      at: number;
      state: string | null;
      json: Record<string, unknown>;
    }
  | { type: "clear" };

function isMessage(value: unknown): value is Message {
  const type = (value as Message | null)?.type;
  return type === "set" || type === "clear";
}

export type SharedAccountReadOptions = {
  /** Names the stored copy and the cross-tab channel, e.g. `user-settings`. */
  name: string;
  /**
   * One network read. Runs at most once per browser while the shared value is fresh. `previous`
   * is the answer this browser kept for the same account, however old, so a read that can ask
   * only for what changed (`Project/changes`) starts from it; null when there is none.
   */
  load: (previous: Record<string, unknown> | null) => Promise<AccountRead>;
  /**
   * Whose answer this is (the signed-in username). `null` when unknown: the
   * read is then only shared while in flight, never kept.
   */
  identity: () => string | null;
  /**
   * The push state a kept answer reflects, when the answer names it (`Project/get` does).
   * Lets the first read of a start serve the first push state instead of a second read.
   */
  stateOf?: (json: Record<string, unknown>) => string | null;
  /** How long a plain read may serve the kept answer; a function is asked at every read. */
  maxAgeMs?: number | (() => number);
  now?: () => number;
};

export type SharedAccountRead = {
  /** The shared answer: from memory, another tab's copy, or one network read. */
  read: () => Promise<AccountRead>;
  /**
   * The answer for a push state: the kept answer when it was read for that same
   * state (another tab or this one already reacted to the push), otherwise one
   * network read, kept under that state. For push-driven reloads, so five tabs
   * that hear the same push read once.
   */
  readForState: (state: string) => Promise<AccountRead>;
  /** Read again from the server (the account changed in a way the client cannot see). */
  readFresh: () => Promise<AccountRead>;
  /**
   * {@link readForState} for a push ring: listeners hear the answer when it differs from the
   * value this tab held before (each tab hears the ring itself, so nothing is sent to others).
   */
  refreshForState: (state: string) => Promise<AccountRead>;
  /** A write returned the new value: every open tab uses it from now on. `state`: its push state. */
  set: (json: Record<string, unknown>, state?: string | null) => void;
  /** Drop the shared value in every tab; the next read asks the server. */
  invalidate: () => void;
  /** Hear a value another tab (or this one) just set, or a push ring brought. */
  subscribe: (listener: (json: Record<string, unknown>) => void) => () => void;
  /** Forget everything held in memory and storage. For unit tests only. */
  resetForTests: () => void;
};

function storage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * One request per browser for an account-level read every app needs
 * (`UserSettings`, Projects): a request already in flight is joined, a Web
 * Lock stops a second tab from asking at the same moment, and the answer is
 * kept (memory + localStorage, keyed by who is signed in) until a write sets
 * it, something invalidates it, or it ages out.
 */
export function createSharedAccountRead(options: SharedAccountReadOptions): SharedAccountRead {
  const maxAge = (): number => {
    const value = options.maxAgeMs ?? ACCOUNT_READ_MAX_AGE_MS;
    return typeof value === "function" ? value() : value;
  };
  const now = (): number => (options.now ? options.now() : Date.now());
  const storageKey = `${STORAGE_PREFIX}${options.name}`;
  const topic = crossTabTopic<Message>(`${CHANNEL_PREFIX}${options.name}`, isMessage);
  const listeners = new Set<(json: Record<string, unknown>) => void>();

  let memory: Stored | null = null;
  let inflight: {
    identity: string | null;
    state: string | null;
    promise: Promise<AccountRead>;
  } | null = null;
  /** Bumped by every set/invalidate so a read that started earlier cannot overwrite it. */
  let generation = 0;
  let subscribed = false;

  /**
   * Usable for this read: same account, and either read for the asked push
   * state (the state proves it current) or, for a plain read, young enough.
   */
  const fresh = (
    entry: Stored | null | undefined,
    identity: string | null,
    state: string | null = null,
  ): entry is Stored => {
    if (!entry || identity === null || entry.identity !== identity) return false;
    if (state !== null) return entry.state === state || options.stateOf?.(entry.json) === state;
    return now() - entry.at < maxAge();
  };

  const readStored = (): Stored | null => {
    try {
      const raw = storage()?.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<Stored> | null;
      if (
        parsed &&
        typeof parsed.identity === "string" &&
        typeof parsed.at === "number" &&
        parsed.json &&
        typeof parsed.json === "object"
      ) {
        return {
          ...parsed,
          state: typeof parsed.state === "string" ? parsed.state : null,
        } as Stored;
      }
    } catch {
      // Unreadable copy: ask the server.
    }
    return null;
  };

  const writeStored = (entry: Stored | null) => {
    try {
      if (entry) storage()?.setItem(storageKey, JSON.stringify(entry));
      else storage()?.removeItem(storageKey);
    } catch {
      // Storage full or blocked: this tab still shares through memory.
    }
  };

  const adopt = (message: Message) => {
    generation += 1;
    // Persist first: a read that finished here a moment ago has already written
    // its older body to storage, and a reload must not serve that.
    if (message.type === "clear") {
      memory = null;
      writeStored(null);
      return;
    }
    memory = {
      identity: message.identity,
      at: message.at,
      state: message.state ?? null,
      json: message.json,
    };
    writeStored(memory);
    for (const listener of listeners) listener(message.json);
  };

  const ensureSubscribed = () => {
    if (subscribed) return;
    subscribed = true;
    // Other tabs' writes arrive here; this tab applies its own directly.
    topic.subscribe(adopt);
  };

  const store = (identity: string, json: Record<string, unknown>, state: string | null) => {
    const entry: Stored = { identity, at: now(), state, json };
    memory = entry;
    writeStored(entry);
    return entry;
  };

  const network = async (identity: string | null, state: string | null): Promise<AccountRead> => {
    const startedAt = generation;
    const load = async (): Promise<AccountRead> => {
      // A tab that waited for the lock finds the holder's answer here.
      let previous: Record<string, unknown> | null = null;
      if (identity !== null) {
        const stored = readStored();
        // Kept before the freshness check narrows it: an old copy is still a baseline.
        previous = stored?.identity === identity ? stored.json : null;
        if (fresh(stored, identity, state)) {
          memory = stored;
          return { ok: true, status: 200, json: stored.json };
        }
      }
      const result = await options.load(previous);
      if (result.ok && identity !== null && startedAt === generation) {
        store(identity, result.json, state);
      }
      return result;
    };
    return identity === null ? load() : withCrossTabLock(`wgw-account-read-${options.name}`, load);
  };

  const start = (identity: string | null, state: string | null = null): Promise<AccountRead> => {
    if (inflight && inflight.identity === identity && inflight.state === state) {
      return inflight.promise;
    }
    const promise = network(identity, state);
    const entry = { identity, state, promise };
    inflight = entry;
    const clear = () => {
      if (inflight === entry) inflight = null;
    };
    promise.then(clear, clear);
    return promise;
  };

  const invalidate = () => {
    ensureSubscribed();
    adopt({ type: "clear" });
    topic.publish({ type: "clear" }, { otherTabsOnly: true });
  };

  const readForState = (state: string): Promise<AccountRead> => {
    ensureSubscribed();
    const identity = options.identity();
    if (fresh(memory, identity, state)) {
      return Promise.resolve({ ok: true, status: 200, json: memory.json });
    }
    return start(identity, state);
  };

  return {
    read() {
      ensureSubscribed();
      const identity = options.identity();
      if (fresh(memory, identity))
        return Promise.resolve({ ok: true, status: 200, json: memory.json });
      return start(identity);
    },
    readForState,
    readFresh() {
      invalidate();
      inflight = null;
      return start(options.identity());
    },
    async refreshForState(state) {
      ensureSubscribed();
      const before = memory?.json ?? readStored()?.json ?? null;
      const result = await readForState(state);
      if (result.ok && JSON.stringify(result.json) !== JSON.stringify(before)) {
        for (const listener of listeners) listener(result.json);
      }
      return result;
    },
    set(json, state = null) {
      ensureSubscribed();
      const identity = options.identity();
      if (identity === null) return;
      const entry = store(identity, json, state);
      const message: Message = { type: "set", identity, at: entry.at, state, json };
      adopt(message);
      topic.publish(message, { otherTabsOnly: true });
    },
    invalidate,
    subscribe(listener) {
      ensureSubscribed();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    resetForTests() {
      memory = null;
      inflight = null;
      generation += 1;
      writeStored(null);
    },
  };
}

/** A read of another one's answer in a different shape (`settings`, `me`); it holds nothing itself. */
export type AccountReadView = Omit<SharedAccountRead, "set">;

function viewOf(
  base: SharedAccountRead,
  project: (json: Record<string, unknown>) => Record<string, unknown>,
): AccountReadView {
  const map = (result: AccountRead): AccountRead =>
    result.ok ? { ...result, json: project(result.json) } : result;
  return {
    read: () => base.read().then(map),
    readForState: (state) => base.readForState(state).then(map),
    readFresh: () => base.readFresh().then(map),
    refreshForState: (state) => base.refreshForState(state).then(map),
    invalidate: () => base.invalidate(),
    subscribe: (listener) => base.subscribe((json) => listener(project(json))),
    resetForTests: () => base.resetForTests(),
  };
}

export type AccountReads = {
  /**
   * The JMAP `UserSettings` singleton plus its `state` (#3221): one read for the profile,
   * Teams, roles and account flags. A `UserSettings` push ring reads it again
   * (`UserSettingsSync`); while push is healthy nothing else does.
   */
  userSettings: SharedAccountRead;
  /** `userSettings` in the shape of the former `GET /settings/state`. */
  settings: AccountReadView;
  /** `userSettings` in the shape of the former `GET /me`. */
  me: AccountReadView;
  /**
   * The active Projects of the caller's Teams over JMAP (#3226): `{ state, list }`, with `state`
   * the `Project` push state. A kept answer is brought up to date with `Project/changes`.
   */
  projects: SharedAccountRead;
  /**
   * `GET /calendars/scheduling/invitees`: the people the caller can invite or share with.
   * Kept for seconds only (`INVITEES_READ_MAX_AGE_MS`): apps that open together read it once.
   */
  invitees: SharedAccountRead;
  /** Every read asks the server again (sign-out, or a change the client cannot see). */
  invalidateAll: () => void;
  resetForTests: () => void;
};

/** Long enough for apps opened together to share one read; short enough that a new colleague shows up at once. */
export const INVITEES_READ_MAX_AGE_MS = 10_000;

/** The account-level reads every app needs (settings, me, Projects, invitees), each shared per browser. */
export function createAccountReads(deps: {
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  readJson: (res: Response) => Promise<unknown>;
  identity: () => string | null;
  /**
   * The push stream is healthy (#2296): a `UserSettings` ring then says when the settings
   * changed, so the kept answer does not age out. Without it they age out after
   * `ACCOUNT_READ_MAX_AGE_MS`, as before push.
   */
  pushHealthy?: () => boolean;
}): AccountReads {
  const pushHealthy = deps.pushHealthy ?? readPushHealthy;
  const load = (path: string) => async (): Promise<AccountRead> => {
    const res = await deps.fetch(path);
    if (!res.ok) return { ok: false, status: res.status };
    const json = await deps.readJson(res);
    return {
      ok: true,
      status: res.status,
      json: json && typeof json === "object" ? (json as Record<string, unknown>) : {},
    };
  };
  const postJmap = (body: object) =>
    deps.fetch("/jmap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  // Every answer carries the account's origin (Epic #2840): the device-copy rules read it.
  const userSettings = createSharedAccountRead({
    name: "user-settings",
    load: () => settleAccountOrigin(readUserSettings(postJmap, deps.readJson, deps.identity())),
    identity: deps.identity,
    stateOf: (json) => (typeof json.state === "string" ? json.state : null),
    maxAgeMs: () => (pushHealthy() ? Number.POSITIVE_INFINITY : ACCOUNT_READ_MAX_AGE_MS),
  });
  const settings = viewOf(userSettings, settingsStateFromUserSettings);
  const me = viewOf(userSettings, meFromUserSettings);
  const projects = createSharedAccountRead({
    name: "projects",
    load: (previous) =>
      loadProjectsAccountRead(
        { fetch: deps.fetch, readJson: deps.readJson, accountId: deps.identity },
        previous,
      ),
    identity: deps.identity,
    stateOf: (json) => (typeof json.state === "string" ? json.state : null),
  });
  const invitees = createSharedAccountRead({
    name: "scheduling-invitees",
    load: load("/calendars/scheduling/invitees"),
    identity: deps.identity,
    maxAgeMs: INVITEES_READ_MAX_AGE_MS,
  });
  return {
    userSettings,
    settings,
    me,
    projects,
    invitees,
    invalidateAll: () => {
      userSettings.invalidate();
      projects.invalidate();
      invitees.invalidate();
    },
    resetForTests: () => {
      userSettings.resetForTests();
      projects.resetForTests();
      invitees.resetForTests();
    },
  };
}
