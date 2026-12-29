/**
 * Browser-wide traffic governor for the suite's own API (shared hosting
 * traffic budget, #2291). It runs in the service worker, the one place every
 * tab's requests pass through, and only looks at same-origin `/api/v1/…`:
 *
 * - **Coalesce:** `settings/state`, `me` and `jmap/session` reads of one
 *   signed-in session share one request and one answer for a short while,
 *   however many apps and tabs ask at start-up.
 * - **Background:** polls (signaling, the push stream, `…/changes`,
 *   notification lists, or anything marked `X-WGW-Traffic: background`) draw
 *   from a token bucket. With an empty bucket the request waits (never longer
 *   than `maxWaitMs`), so the whole browser slows down to the budget.
 * - **Bulk:** first downloads and prefetch marked `X-WGW-Traffic: bulk` go one
 *   at a time at their own pace, never in a burst.
 * - **Shared brake:** a network failure, 429 or 503 holds background and bulk
 *   requests (2 s doubling to 60 s, or the server's `Retry-After`). A brake from
 *   a network failure says nothing about the server: it ends with the first good
 *   answer and never holds the signaling lane or a priority room poll back, so
 *   calls reconnect as soon as the network is back (#2937).
 * - **Signaling lane (#2419; collab and presence too):** while a room
 *   is joining or dialling a peer (a Meet call, a document, the presence mesh),
 *   room polls and the push doorbell read skip the background queue (see
 *   `SIGNALING_LANE`). Once peers are linked, WebRTC carries the work without
 *   the server, so a short burst here buys fast joins at little cost. The page
 *   opens the lane with a message; it closes by itself, is capped by its own
 *   small bucket, takes a background token when one is there but never puts
 *   that bucket in debt (debt held every later room poll back for seconds) and
 *   never covers other traffic.
 * - **Meet first in a call:** while a Meet call is on, the presence and collab
 *   rooms leave the lane's last tokens to the Meet room, and a Meet room poll
 *   the lane cannot serve takes the next background token ahead of the queued
 *   reads (same budget, no debt) until the queue head has waited
 *   `QUEUE_PATIENCE_MS`, instead of waiting behind them. People
 *   already in a call dial every newcomer in both the Meet and the presence
 *   room; sharing the lane emptied it, and the next Meet poll waited ~2–4 s.
 * - **Everything else** (foreground reads, writes) is never delayed and never
 *   uses the background bucket: a busy download must not starve the push
 *   doorbell, because a silent doorbell makes the apps poll on their own.
 *
 * The numbers come from the server (`X-WGW-Traffic-Budget`, one client build
 * serves every install channel). Until the first answer carrying the header the
 * strict shared-hosting defaults hold, and 0 turns pacing off.
 *
 * This is politeness toward the host's per-IP firewall, not a security
 * boundary: a page can only ever get *slower* by marking its own requests,
 * because unmarked requests are the fast path. The budget header is trusted
 * only from a same-origin answer and is clamped to 0–10000, so the worst a
 * forged one does is turn pacing off for this browser, which is the state
 * of any browser without the worker.
 */

export type GovernorClass =
  "coalesce" | "background" | "priority" | "bulk" | "foreground" | "write";

/**
 * A client marks work nobody waits for with this header: `bulk` for first
 * downloads and offline prefetch, `background` for polls the path rules miss.
 * `foreground` is the reverse for a GET the user waits for that a path rule would otherwise
 * queue (the inbox list on page load): it takes no token and never waits.
 * It is the only way a write-shaped request (a JMAP read is a POST) is
 * governed; unmarked writes always go straight through. Mark only work that
 * does not depend on its order against other writes: a marked request can
 * wait behind the budget while an unmarked one passes.
 */
export const TRAFFIC_CLASS_HEADER = "X-WGW-Traffic";

/**
 * Marker for a room poll a dial is waiting on (#2804): a doorbell ring for a
 * newcomer, or a link offer from a peer not on the roster yet. It skips the
 * background queue but still pays from the background budget, so the host's
 * per-IP count stays inside it. A worker that predates the marker queues it.
 */
export const TRAFFIC_PRIORITY = "priority";

const COALESCE_PATHS = [/\/settings\/state$/, /\/me$/, /\/jmap\/session$/];

const BACKGROUND_PATHS = [/\/rooms\/[^/]+\/events$/, /\/jmap\/events\//, /\/changes$/];

/** A room's mailbox poll: a Meet room, a collab file room (`f_…`) or a presence room (`p_…`). */
const ROOM_POLL = /\/rooms\/[^/]+\/events$/;
const DOORBELL_READ = /\/jmap\/events\//;
/** A presence (`p_…`) or collab file (`f_…`) room poll: every other room poll is a Meet room's. */
const PRESENCE_OR_COLLAB_POLL = /\/rooms\/(?:p_|f_)[^/]*\/events$/;

function isMeetRoomPoll(path: string): boolean {
  return ROOM_POLL.test(path) && !PRESENCE_OR_COLLAB_POLL.test(path);
}

/**
 * Message a page posts to the worker to open, keep or close the signaling lane. The
 * value predates collab on the lane; it stays so a page and an older worker still agree.
 */
export const WGW_SIGNALING_LANE_MESSAGE = "wgw-meet-lane";

/**
 * `join`: a Meet join starts (opens the window, re-arms the guest burst).
 * `negotiating`: any room is dialling a peer or a ring arrived (extends the window).
 * `call`: this browser is in a Meet room (the doorbell read may skip the queue, the room polls may not).
 * `left`: the call ended (closes everything).
 */
export type LaneSignal = "join" | "negotiating" | "call" | "left";

export function isLaneSignal(value: unknown): value is LaneSignal {
  return value === "join" || value === "negotiating" || value === "call" || value === "left";
}

/**
 * The signaling lane. Worst case per browser and opening: `burst` plus
 * `perMinute` over `maxOpenMs` = 10 + 20 × 0.75 = 25 lane polls. A lane poll
 * takes a background token when the bucket has one and never pushes it into
 * debt, so the governed total in any minute stays under the budget plus the
 * lane (30 + 20 on shared hosting, under its 60 per IP), plus a guest's
 * `guestBonus` per `join`. The window reopens while the page keeps signalling
 * `negotiating`, so the bucket, not `maxOpenMs`, is the cap.
 */
export const SIGNALING_LANE = {
  /**
   * The lane stays open this long after the last `join` / `negotiating` signal. A page
   * signals every 2 s while a dial is fresh (`LANE_DIAL_MS`), so a short window closes
   * the lane soon after a dial links, fails or goes stale (#2460).
   */
  windowMs: 5_000,
  /** … but never longer than this after it opened, however often the page signals. */
  maxOpenMs: 45_000,
  /** The doorbell read may skip the queue this long after the last `call` signal (the page re-sends). */
  callTtlMs: 45_000,
  /** Lane polls that may go at once. */
  burst: 10,
  /** Sustained lane polls per minute. */
  perMinute: 20,
  /** Extra polls an unauthenticated guest gets once per join (they have no push stream). */
  guestBonus: 10,
  /** Lane tokens the presence and collab rooms leave to the Meet room while a call is on. */
  meetReserve: 3,
} as const;

/** `null` for anything that is not the suite's own API: the governor never touches it. */
export function classifyRequest(
  method: string,
  url: URL,
  apiPrefix = "/api/v1",
  marker: string | null = null,
): GovernorClass | null {
  if (!url.pathname.startsWith(`${apiPrefix}/`)) return null;
  const mark = marker?.trim().toLowerCase();
  if (mark === "bulk" || mark === "background") return mark;
  // Only a room poll may jump the queue, and only as a read.
  if (mark === TRAFFIC_PRIORITY && method.toUpperCase() === "GET" && ROOM_POLL.test(url.pathname)) {
    return "priority";
  }
  // A read somebody is waiting for (the inbox on page load) opts out of the poll rules by path.
  if (mark === "foreground" && method.toUpperCase() === "GET") return "foreground";
  const verb = method.toUpperCase();
  if (verb !== "GET" && verb !== "HEAD") return "write";
  if (verb === "HEAD") return "foreground";
  const path = url.pathname;
  if (COALESCE_PATHS.some((pattern) => pattern.test(path))) return "coalesce";
  // Only the inbox poll: `calendars/scheduling/notifications` is a list the user waits for.
  if (path === `${apiPrefix}/notifications`) return "background";
  if (BACKGROUND_PATHS.some((pattern) => pattern.test(path))) return "background";
  return "foreground";
}

/** The classes the worker answers itself; the rest go on natively. */
export function isGovernedClass(kind: GovernorClass): boolean {
  return kind === "coalesce" || kind === "background" || kind === "priority" || kind === "bulk";
}

export type GovernorOptions = {
  /** Sustained background requests per minute for the whole browser. 0 = unpaced. */
  backgroundPerMinute: number;
  /** Background requests that may go at once after a quiet spell. */
  burst: number;
  /** How long a coalesced answer is reused. */
  coalesceTtlMs: number;
  /** Sustained bulk requests per minute (first downloads, offline prefetch). 0 = unpaced. */
  bulkPerMinute: number;
  /** A background request never waits longer than this for a token or the brake. */
  maxWaitMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  fetch: (request: Request) => Promise<Response>;
};

/** Strict shared-hosting numbers: they hold until the server announces others. */
export const DEFAULT_GOVERNOR_OPTIONS: Omit<GovernorOptions, "now" | "sleep" | "fetch"> = {
  backgroundPerMinute: 30,
  burst: 10,
  bulkPerMinute: 20,
  coalesceTtlMs: 15_000,
  maxWaitMs: 30_000,
};

/** Response header with the server's budget (`App\\Support\\TrafficBudget`). */
export const TRAFFIC_BUDGET_HEADER = "X-WGW-Traffic-Budget";

export type TrafficBudget = { background: number; bulk: number; burst: number };

/** The server clamps to the same range; the client does not trust that. */
const BUDGET_MAX = 10_000;

/**
 * `background=30; bulk=20; burst=10` → numbers, each clamped to 0–10000.
 * `null` when the header is missing or malformed (the budget then stays as it was).
 */
export function parseTrafficBudget(header: string | null): TrafficBudget | null {
  if (!header) return null;
  const values: Record<string, number> = {};
  for (const part of header.split(";")) {
    const [key, raw] = part.split("=").map((item) => item.trim());
    if (!key || raw === undefined || !/^\d{1,9}$/.test(raw)) continue;
    values[key] = Math.min(BUDGET_MAX, Number(raw));
  }
  const { background, bulk, burst } = values;
  if (background === undefined || bulk === undefined || burst === undefined) return null;
  return { background, bulk, burst };
}

const BRAKE_FIRST_MS = 2_000;
const BRAKE_MAX_MS = 60_000;
/** `Retry-After` beyond this is capped (spec: 5 minutes). */
const RETRY_AFTER_MAX_MS = 5 * 60_000;
/** Answers kept for reuse at most; a signed-in browser has a handful of keys. */
const COALESCE_MAX_ENTRIES = 32;

type Cached = { at: number; response: Promise<Response> };

/** How long the head of the queue waits before a Meet poll in a call stops going ahead of it. */
const QUEUE_PATIENCE_MS = 3_000;

export class RequestGovernor {
  private tokens: number;
  private refilledAt: number;
  private brakeUntil = 0;
  private brakeMs = 0;
  /** Whether the brake came from the server (429/503) rather than from a network failure. */
  private serverBrake = false;
  private readonly coalesced = new Map<string, Cached>();
  private queue: Promise<void> = Promise.resolve();
  private bulkQueue: Promise<void> = Promise.resolve();
  private bulkNextAt = 0;
  private laneOpenedAt = 0;
  private laneNegotiatingUntil = 0;
  private laneCallUntil = 0;
  /** A Meet call is on (`join` / `call`, re-sent while it runs): only then does the Meet room come first. */
  private meetCallUntil = 0;
  /** Meet room polls waiting outside the queue for the next token. */
  private waitingAhead = 0;
  /** When the request at the head of the queue started waiting, while it waits. */
  private headStartedAt: number | null = null;
  private laneTokens: number = SIGNALING_LANE.burst;
  private laneRefilledAt: number;
  private laneGuestBonus = 0;

  constructor(private readonly options: GovernorOptions) {
    this.tokens = options.burst;
    this.refilledAt = options.now();
    this.laneRefilledAt = this.refilledAt;
  }

  /** The page's word that a room is dialling, or that a Meet call is joining, in progress or over. */
  signalLane(signal: LaneSignal): void {
    const now = this.options.now();
    if (signal === "left") {
      this.laneNegotiatingUntil = 0;
      this.laneCallUntil = 0;
      this.meetCallUntil = 0;
      return;
    }
    if (signal === "call") {
      this.laneCallUntil = now + SIGNALING_LANE.callTtlMs;
      this.meetCallUntil = this.laneCallUntil;
      return;
    }
    if (signal === "join") this.meetCallUntil = now + SIGNALING_LANE.callTtlMs;
    if (signal === "join" || now >= this.laneNegotiatingUntil) {
      this.laneOpenedAt = now;
      if (signal === "join") this.laneGuestBonus = SIGNALING_LANE.guestBonus;
    }
    this.laneCallUntil = Math.max(this.laneCallUntil, now + SIGNALING_LANE.callTtlMs);
    this.laneNegotiatingUntil = Math.min(
      now + SIGNALING_LANE.windowMs,
      this.laneOpenedAt + SIGNALING_LANE.maxOpenMs,
    );
  }

  /** True while the lane's room-poll window is open. */
  laneOpen(): boolean {
    return this.options.now() < this.laneNegotiatingUntil;
  }

  /**
   * A background request that may skip the queue: a room poll inside the
   * negotiation window (while the lane bucket has a token), or the doorbell
   * read while a call is on. Never during a server brake and never for other paths.
   */
  private takeLane(request: Request): boolean {
    if (request.method.toUpperCase() !== "GET") return false;
    const now = this.options.now();
    if (this.serverBraked(now)) return false;
    const path = new URL(request.url).pathname;
    if (DOORBELL_READ.test(path)) {
      if (now >= this.laneNegotiatingUntil && now >= this.laneCallUntil) return false;
      this.chargeIfFree();
      return true;
    }
    if (!ROOM_POLL.test(path) || now >= this.laneNegotiatingUntil) return false;
    const guest = !request.headers.get("Authorization");
    // A guest has no push stream: its first polls after a join are not charged.
    if (guest && this.laneGuestBonus > 0) {
      this.laneGuestBonus -= 1;
      return true;
    }
    this.refillLane(now);
    const reserve =
      now < this.meetCallUntil && !isMeetRoomPoll(path) ? SIGNALING_LANE.meetReserve : 0;
    if (this.laneTokens < 1 + reserve) return false;
    this.laneTokens -= 1;
    this.chargeIfFree();
    return true;
  }

  /**
   * A priority room poll goes at once and pays one background token, into debt if
   * need be, so it is always counted. Not during a brake, and not once the debt
   * is a whole burst deep: then it queues like any poll and the count stays exact.
   */
  private takePriority(): boolean {
    if (this.options.backgroundPerMinute <= 0) return true;
    if (this.serverBraked(this.options.now())) return false;
    this.refill();
    if (this.tokens - 1 < -this.options.burst) return false;
    this.tokens -= 1;
    return true;
  }

  /**
   * Takes a background token for a lane request when one is there, never into
   * debt: debt made the polls right after a join wait for seconds (#2419).
   */
  private chargeIfFree(): void {
    this.refill();
    if (this.tokens >= 1) this.tokens -= 1;
  }

  private refillLane(now: number): void {
    this.laneTokens = Math.min(
      SIGNALING_LANE.burst,
      this.laneTokens +
        (Math.max(0, now - this.laneRefilledAt) * SIGNALING_LANE.perMinute) / 60_000,
    );
    this.laneRefilledAt = now;
  }

  /** Applies the server's budget. 0 per minute turns pacing off for that class. */
  configure(budget: TrafficBudget): void {
    this.refill();
    this.options.backgroundPerMinute = budget.background;
    this.options.bulkPerMinute = budget.bulk;
    // A bucket that holds less than one token would never release a request.
    this.options.burst = Math.max(1, budget.burst);
    this.tokens = Math.min(this.tokens, this.options.burst);
  }

  /** The shared brake holds background and bulk work now (a 429, 503 or network failure). */
  isBraked(): boolean {
    return this.brakeUntil > this.options.now();
  }

  /**
   * A request the worker lets through untouched (a foreground read, a write).
   * It never waits and takes no token. A write drops every shared answer, so a
   * read after it sees the change.
   */
  observe(kind: "foreground" | "write"): void {
    if (kind === "write") this.coalesced.clear();
  }

  async handle(request: Request, kind: GovernorClass): Promise<Response> {
    if (kind === "coalesce") return this.coalesce(request);
    if (kind === "priority") {
      // An open lane serves the poll without debt; the priority token is for a closed lane.
      if (this.takeLane(request)) return this.send(request);
      if (!this.takePriority()) await this.waitForTurn(request.signal, this.options.now());
      return this.send(request);
    }
    if (kind === "background" && this.options.backgroundPerMinute > 0) {
      if (this.takeLane(request)) return this.send(request);
      if (this.meetCallPoll(request)) await this.waitAhead(request.signal, this.options.now());
      else await this.waitForTurn(request.signal, this.options.now());
    } else if (kind === "bulk" && this.options.bulkPerMinute > 0) {
      await this.waitForBulkTurn(request.signal);
    } else if (kind === "foreground" || kind === "write") {
      this.observe(kind);
    }
    return this.send(request);
  }

  /**
   * A Meet room poll while this browser is in a call: it takes the next token ahead of the queue.
   * This holds for the whole call, not only while a dial is in progress: people already in the call
   * answer each newcomer from their steady poll, and a limit to the negotiation window brought the
   * held Meet polls back in the join measurement (#3066). It is bounded by `QUEUE_PATIENCE_MS`: a
   * queued read that has waited that long gets the next token, so a Meet room polling fast with
   * the lane closed cannot hold the rest until `maxWaitMs`.
   */
  private meetCallPoll(request: Request): boolean {
    if (request.method.toUpperCase() !== "GET") return false;
    if (this.options.now() >= this.meetCallUntil) return false;
    return isMeetRoomPoll(new URL(request.url).pathname);
  }

  /** Bulk requests go one after another at their own pace, never in a burst, and honour the brake. */
  private waitForBulkTurn(signal: AbortSignal): Promise<void> {
    const turn = this.bulkQueue.then(async () => {
      for (;;) {
        throwIfAborted(signal);
        // A rate of 0 means pacing is off: leave at once, without moving `bulkNextAt`.
        if (this.options.bulkPerMinute <= 0) return;
        const wait = Math.max(this.bulkNextAt, this.brakeUntil) - this.options.now();
        if (wait <= 0) break;
        await this.sleepUnlessAborted(wait, signal);
      }
      this.bulkNextAt = this.options.now() + Math.ceil(60_000 / this.options.bulkPerMinute);
    });
    this.bulkQueue = turn.catch(() => undefined);
    return turn;
  }

  /**
   * One request and one answer per session and URL for `coalesceTtlMs`. The key
   * holds a hash of the `Authorization` header, so a second user of the same
   * browser never gets the first one's answer; a request without it (cookie or
   * no session) is never shared.
   */
  private async coalesce(request: Request): Promise<Response> {
    const authorization = request.headers.get("Authorization");
    const forced = request.cache === "reload" || request.cache === "no-store";
    if (!authorization || forced) {
      this.observe("foreground");
      return this.send(request);
    }
    const key = `${request.url}\n${await digest(authorization)}`;
    const now = this.options.now();
    this.prune(now);
    const hit = this.coalesced.get(key);
    if (hit) return (await hit.response).clone();
    // The answer outlives its first caller: a page that aborts its read must not
    // fail the others waiting on it, so the shared request carries no signal.
    // Only headers the Request constructor accepts: `Cookie` and `Referer` are
    // forbidden names there and would throw. The cookie jar still applies
    // through `credentials`.
    const headers = new Headers();
    for (const name of ["Authorization", "Accept"]) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    const shared = new Request(request.url, {
      method: "GET",
      headers,
      credentials: request.credentials,
      mode: request.mode === "navigate" ? "same-origin" : request.mode,
      redirect: request.redirect,
    });
    this.observe("foreground");
    const response = this.send(shared).then((answer) => {
      // Only a good answer is shared; anything else is retried by the next caller.
      if (!answer.ok) this.coalesced.delete(key);
      return answer;
    });
    this.coalesced.set(key, { at: now, response });
    response.catch(() => this.coalesced.delete(key));
    return (await response).clone();
  }

  private prune(now: number): void {
    for (const [key, entry] of this.coalesced) {
      if (now - entry.at >= this.options.coalesceTtlMs) this.coalesced.delete(key);
    }
    while (this.coalesced.size >= COALESCE_MAX_ENTRIES) {
      const oldest = this.coalesced.keys().next().value;
      if (oldest === undefined) break;
      this.coalesced.delete(oldest);
    }
  }

  /**
   * Background requests take turns, first come first served: one token each,
   * after any brake. A request that has waited `maxWaitMs` goes anyway, so
   * a long brake never freezes polls: every request goes out once its own
   * `maxWaitMs` is up, counted from `started` (when it arrived, not when it
   * reaches the front), so polls queued together go out together.
   * A request whose caller aborts leaves without spending a token.
   */
  private waitForTurn(signal: AbortSignal, started: number): Promise<void> {
    const turn = this.queue.then(() => this.takeTurn(signal, started, false));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /**
   * `waitForTurn` for a Meet room poll in a call: same token, brake and
   * `maxWaitMs` rules, but outside the queue, and queued requests leave it the
   * next token while it waits.
   */
  private async waitAhead(signal: AbortSignal, started: number): Promise<void> {
    this.waitingAhead += 1;
    try {
      await this.takeTurn(signal, started, true);
    } finally {
      this.waitingAhead -= 1;
    }
  }

  /** The wait loop of `waitForTurn` and `waitAhead`; queued requests give way to a poll waiting ahead. */
  private async takeTurn(signal: AbortSignal, started: number, ahead: boolean): Promise<void> {
    try {
      if (!(await this.waitForToken(signal, started, ahead))) return;
    } finally {
      if (!ahead) this.headStartedAt = null;
    }
    throwIfAborted(signal);
    this.charge();
  }

  /** Waits for a token; false when pacing is off and nothing is to be spent. */
  private async waitForToken(
    signal: AbortSignal,
    started: number,
    ahead: boolean,
  ): Promise<boolean> {
    for (;;) {
      throwIfAborted(signal);
      // A rate of 0 means pacing is off: leave at once, without spending a token.
      if (this.options.backgroundPerMinute <= 0) return false;
      const now = this.options.now();
      if (!ahead) this.headStartedAt = started;
      const remaining = this.options.maxWaitMs - (now - started);
      if (remaining <= 0) break;
      const braked = this.brakeUntil - now;
      if (braked > 0) {
        await this.sleepUnlessAborted(Math.min(braked, remaining), signal);
        continue;
      }
      this.refill();
      const overdue = this.headStartedAt !== null && now - this.headStartedAt >= QUEUE_PATIENCE_MS;
      if (this.tokens >= 1 && (ahead ? !overdue : this.waitingAhead === 0 || overdue)) return true;
      await this.sleepUnlessAborted(Math.min(this.msToNextToken(), remaining), signal);
    }
    return true;
  }

  private msToNextToken(): number {
    const perMs = this.options.backgroundPerMinute / 60_000;
    return Math.max(1, Math.ceil((1 - this.tokens) / perMs));
  }

  /** Sleeps, but ends early (and throws) when the caller aborts, so a cancelled request frees the queue. */
  private async sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
    let onAbort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      await Promise.race([this.options.sleep(ms), aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private refill(): void {
    const now = this.options.now();
    const perMs = this.options.backgroundPerMinute / 60_000;
    this.tokens = Math.min(
      this.options.burst,
      this.tokens + Math.max(0, now - this.refilledAt) * perMs,
    );
    this.refilledAt = now;
  }

  /** Spends a token. The bucket may go into debt (down to one burst) when a request's max wait runs out. */
  private charge(): void {
    this.refill();
    this.tokens = Math.max(-this.options.burst, this.tokens - 1);
  }

  private async send(request: Request): Promise<Response> {
    try {
      const response = await this.options.fetch(request);
      // Only an answer from this origin may change the budget.
      if (response.type !== "opaque" && response.type !== "cors") {
        const budget = parseTrafficBudget(response.headers.get(TRAFFIC_BUDGET_HEADER));
        if (budget) this.configure(budget);
      }
      if (response.status === 429 || response.status === 503) {
        this.brake(this.retryAfterMs(response), true);
      } else {
        this.brakeMs = 0;
        // The network is back: a brake it caused has nothing left to protect.
        if (!this.serverBrake) this.brakeUntil = 0;
      }
      return response;
    } catch (error) {
      // A caller that gave up is not a sign of a struggling server.
      const aborted = request.signal.aborted || (error as Error)?.name === "AbortError";
      if (!aborted) this.brake(null, false);
      throw error;
    }
  }

  private brake(serverMs: number | null, fromServer: boolean): void {
    const now = this.options.now();
    // A network failure during a server brake leaves it a server brake.
    this.serverBrake = fromServer || (this.serverBrake && this.brakeUntil > now);
    this.brakeMs = this.brakeMs === 0 ? BRAKE_FIRST_MS : Math.min(BRAKE_MAX_MS, this.brakeMs * 2);
    const wait = serverMs ?? this.brakeMs;
    this.brakeUntil = Math.max(this.brakeUntil, now + wait);
  }

  private serverBraked(now: number): boolean {
    return this.serverBrake && this.brakeUntil > now;
  }

  private retryAfterMs(response: Response): number | null {
    const header = response.headers.get("Retry-After")?.trim();
    if (!header) return null;
    if (/^\d+$/.test(header)) return Math.min(RETRY_AFTER_MAX_MS, Number(header) * 1000);
    const date = Date.parse(header);
    return Number.isFinite(date)
      ? Math.min(RETRY_AFTER_MAX_MS, Math.max(0, date - this.options.now()))
      : null;
  }
}

function abortError(): DOMException {
  return new DOMException("The request was aborted", "AbortError");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

async function digest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
