import { expect, test, type BrowserContext, type Page, type Request } from "./helpers/live-test";
import { api, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import {
  admitFirstKnocker,
  installMeetDataChannelProbe,
  knockAsGuest,
  meetDcOpenCount,
  meetLobby,
  openGuest,
  waitForInCall,
} from "./helpers/meet-guest-chat";
import {
  connectedFingerprints,
  installCertFingerprintProbe,
  everyJoinFingerprint,
  trackJoinFingerprints,
} from "./helpers/rtc-cert-fingerprint";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";

/**
 * #2541: Team members in a call set it up over the presence link they already hold.
 *
 * Three members of one Team open a shared meeting channel and wait until their presence
 * data channels are up, then join the call. Every pair connects with no offer, answer or
 * ICE sent to PHP. A guest (no account, so no presence link) then joins the same call and
 * connects over PHP. A second call cuts the presence link as the offer leaves: the
 * offerer waits for the answer, resends over PHP, and the pair connects.
 *
 * #2544: a call in a second window of one user (a presence follower, which holds no
 * presence links itself) signals through the presence leader window's link.
 */

/**
 * Three fresh accounts in one Team and in no other Team, so each pair shares exactly one
 * presence room: "a presence channel to every other member" is then a count. The admin
 * account stays out: on a long-lived stack it sits in many Teams and its polls queue.
 */
const HOST = "e2e-link-host";
const MEMBER_A = "e2e-link-a";
const MEMBER_B = "e2e-link-b";
const TEAM = "e2e-link-call";
const RELAY_ASK_PHP_MS = 5_000;
const SIGNAL_TYPES = new Set(["offer", "answer", "ice"]);

type SignalPost = { to: string; type: string };

type Member = {
  user: string;
  context: BrowserContext;
  page: Page;
  posts: SignalPost[];
  /** `peer-link-signal-fallback` events (RTC debug log): the answer wait resent over PHP. */
  fallbacks: string[];
  /** `fp` of each join this page sent to the call room (#2546). */
  joinFps: string[];
  /** Times (ms) of this page's POSTs to the room's `/relay` endpoint (the TURN ask). */
  relayPosts: number[];
  peerId: string;
};

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });
test.describe.configure({ mode: "serial", timeout: 240_000 });

test("a Team call connects over presence links and a guest in it over PHP", async ({ browser }) => {
  const run = Date.now().toString(36);
  const users = [HOST, MEMBER_A, MEMBER_B];
  await createTeam();
  const channel = await createMeetingChannel(`Peer signal ${run}`, [MEMBER_A, MEMBER_B]);
  const contexts: BrowserContext[] = [];

  try {
    const pages = [];
    for (const user of users) pages.push(await openMember(browser, user, channel, contexts));
    // Every member holds a presence link to both others before anyone joins.
    for (const page of pages) {
      await expect
        .poll(() => presenceOpenCount(page.page), { timeout: 60_000 })
        .toBeGreaterThanOrEqual(2);
    }

    const members: Member[] = [];
    for (const page of pages) members.push(await joinCall(page, channel.room));
    for (const member of members) {
      await expect
        .poll(() => meetDcOpenCount(member.page), {
          message: `${member.user} has a call channel to both others`,
          timeout: 45_000,
        })
        .toBeGreaterThanOrEqual(2);
    }
    const memberIds = new Set(members.map((member) => member.peerId));
    for (const member of members) {
      const toMembers = member.posts.filter((post) => memberIds.has(post.to));
      expect(toMembers, `${member.user}: offer/answer/ICE sent to PHP for members`).toEqual([]);
    }
    // Every pair is up. A wait re-armed by the later renegotiation must not ask for TURN
    // once it ends on a connected pair (#2818).
    const connectedAt = Date.now();
    await members[0]!.page.waitForTimeout(RELAY_ASK_PHP_MS + 2_000);
    for (const member of members) {
      const late = member.relayPosts.filter((at) => at >= connectedAt);
      expect(late, `${member.user}: no relay ask after the pairs connected`).toEqual([]);
    }
    console.log(
      `[meet-peer-signal] three members connected; PHP signal posts: ${members
        .map((member) => `${member.user}=${member.posts.length}`)
        .join(" ")}`,
    );

    const guest = await openGuest(browser);
    contexts.push(guest.context);
    await installCertFingerprintProbe(guest.context);
    const guestPosts = trackSignalPosts(guest.page, channel.room);
    const guestFps = trackJoinFingerprints(guest.page, channel.room);
    await knockAsGuest(guest.page, channel.room, "Guest");
    const knockedAt = Date.now();
    await expect(meetLobby(members[0]!.page)).toBeVisible({ timeout: 60_000 });
    console.log(`[meet-peer-signal] lobby shown after ${Date.now() - knockedAt} ms`);
    await admitFirstKnocker(members[0]!.page);
    await waitForInCall(guest.page);
    await expect
      .poll(() => meetDcOpenCount(guest.page), {
        message: "the guest has a call channel to every member",
        timeout: 60_000,
      })
      .toBeGreaterThanOrEqual(3);
    const toGuest = members.flatMap((member) =>
      member.posts.filter((post) => !memberIds.has(post.to)),
    );
    expect(guestPosts.length + toGuest.length, "the guest pairs signal over PHP").toBeGreaterThan(
      0,
    );
    for (const member of members) {
      const toMembers = member.posts.filter((post) => memberIds.has(post.to));
      expect(toMembers, `${member.user}: still nothing to PHP for members`).toEqual([]);
    }
    console.log(
      `[meet-peer-signal] guest connected; guest PHP signal posts ${guestPosts.length}, members to guest ${toGuest.length}`,
    );

    // #2546: each browser presents the certificate its join named, on every connection.
    const everyone = [
      ...members.map((member) => ({ who: member.user, page: member.page, fps: member.joinFps })),
      { who: "guest", page: guest.page, fps: guestFps },
    ];
    const joined = new Set(everyone.map((entry) => entry.fps.at(-1)));
    for (const entry of everyone) {
      const fp = entry.fps.at(-1);
      expect(fp, `${entry.who}: the join carries a sha-256 fp`).toMatch(
        /^sha-256 [0-9A-F]{2}(:[0-9A-F]{2}){31}$/,
      );
      const links = await connectedFingerprints(entry.page);
      // Every connected peer connection, in any room, uses a certificate one of its joins named.
      const announced = everyJoinFingerprint(entry.page);
      for (const link of links) {
        expect(announced.has(link.local ?? ""), `${entry.who}: no unannounced certificate`).toBe(
          true,
        );
      }
      const callLinks = links.filter((link) => link.local === fp);
      expect(new Set(entry.fps).size, `${entry.who}: one certificate per room`).toBe(1);
      expect(
        callLinks.length,
        `${entry.who}: call links use the join certificate`,
      ).toBeGreaterThanOrEqual(3);
      for (const link of callLinks) {
        expect(joined.has(link.remote ?? ""), `${entry.who}: the far end is a joined fp`).toBe(
          true,
        );
      }
    }
  } finally {
    for (const context of contexts) await context.close();
  }
});

test("a presence link closed mid-dial falls back to PHP and the pair connects", async ({
  browser,
}) => {
  const run = Date.now().toString(36);
  const users = [HOST, MEMBER_A];
  await createTeam();
  const channel = await createMeetingChannel(`Peer signal cut ${run}`, [MEMBER_A]);
  const contexts: BrowserContext[] = [];

  try {
    const pages = [];
    for (const user of users) pages.push(await openMember(browser, user, channel, contexts));
    for (const page of pages) {
      await expect
        .poll(() => presenceOpenCount(page.page), { timeout: 60_000 })
        .toBeGreaterThanOrEqual(1);
      // Whichever side offers loses its presence link as the offer goes out.
      await page.page.evaluate(() => {
        (window as unknown as PeerSignalWindow).__peerSignalTap.cutOnOffer = true;
      });
    }

    const members: Member[] = [];
    for (const page of pages) members.push(await joinCall(page, channel.room));
    for (const member of members) {
      await expect
        .poll(() => meetDcOpenCount(member.page), {
          message: `${member.user} connects after the fallback`,
          timeout: 45_000,
        })
        .toBeGreaterThanOrEqual(1);
    }
    const cuts = await Promise.all(members.map((member) => linkCuts(member.page)));
    expect(
      cuts.reduce((sum, count) => sum + count, 0),
      "a link was cut as the offer left",
    ).toBeGreaterThan(0);
    const offers = members.flatMap((member) => member.posts.filter((p) => p.type === "offer"));
    const answers = members.flatMap((member) => member.posts.filter((p) => p.type === "answer"));
    const fallbacks = members.flatMap((member) => member.fallbacks);
    expect(fallbacks.length, "the answer wait resent the offer over PHP").toBeGreaterThan(0);
    expect(offers.length, "the offer went again over PHP").toBeGreaterThan(0);
    expect(answers.length, "the answer to a PHP offer goes over PHP").toBeGreaterThan(0);
    console.log(
      `[meet-peer-signal] cut ${cuts.join("/")}; fallbacks ${fallbacks.length}; PHP offers ${offers.length}, answers ${answers.length}`,
    );
  } finally {
    for (const context of contexts) await context.close();
  }
});

test("follower tab: a call in a second window signals over the leader's presence link", async ({
  browser,
}) => {
  const run = Date.now().toString(36);
  await createTeam();
  const channel = await createMeetingChannel(`Peer signal follower ${run}`, [MEMBER_A]);
  const contexts: BrowserContext[] = [];

  try {
    const host = await openMember(browser, HOST, channel, contexts);
    // Member A: the first window leads presence; the second one, in the same browser, follows.
    const leader = await openMember(browser, MEMBER_A, channel, contexts);
    await leader.context.addInitScript(tapSignalRelay);
    for (const page of [host, leader]) {
      await expect
        .poll(() => presenceOpenCount(page.page), { timeout: 60_000 })
        .toBeGreaterThanOrEqual(1);
    }
    const follower = await openWindow(leader, channel.room);
    await follower.page.waitForTimeout(3_000);
    expect(await presenceOpenCount(follower.page), "the second window dials no presence").toBe(0);

    const members = [await joinCall(host, channel.room), await joinCall(follower, channel.room)];
    for (const member of members) {
      await expect
        .poll(() => meetDcOpenCount(member.page), {
          message: `${member.user} has a call channel to the other`,
          timeout: 45_000,
        })
        .toBeGreaterThanOrEqual(1);
    }
    const ids = new Set(members.map((member) => member.peerId));
    for (const member of members) {
      const posts = member.posts.filter((post) => ids.has(post.to));
      expect(posts, `${member.user}: offer/answer/ICE sent to PHP`).toEqual([]);
      expect(member.fallbacks, `${member.user}: no fallback to PHP`).toEqual([]);
    }
    const relayed = await relayCounts(follower.page);
    expect(relayed.out, "the follower sent its frames through the leader").toBeGreaterThan(0);
    expect(relayed.in, "the leader forwarded the host's frames to the follower").toBeGreaterThan(0);
    console.log(
      `[meet-peer-signal] follower tab connected; PHP signal posts host=${members[0]!.posts.length} follower=${members[1]!.posts.length}; relayed out ${relayed.out}, in ${relayed.in}`,
    );

    // Leader handoff: the leader window closes. The call in the follower window stays up.
    await leader.page.close();
    await follower.page.waitForTimeout(8_000);
    for (const member of members) {
      expect(await meetDcOpenCount(member.page), `${member.user} keeps the call channel`).toBe(1);
    }
    console.log("[meet-peer-signal] leader window closed; the call channel stayed open");
  } finally {
    for (const context of contexts) await context.close();
  }
});

type RelayWindow = Window & { __signalRelayTap: { in: number; out: number } };

/** Counts `rtc-signal` relay traffic on the cross-window presence channel. */
function tapSignalRelay(): void {
  const tap = { in: 0, out: 0 };
  (window as unknown as RelayWindow).__signalRelayTap = tap;
  const bus = new BroadcastChannel("wgw.principal.tab");
  bus.onmessage = (event: MessageEvent) => {
    const type = (event.data as { type?: string } | null)?.type;
    if (type === "signal-in") tap.in += 1;
  };
  const post = BroadcastChannel.prototype.postMessage;
  BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, data: unknown) {
    if ((data as { type?: string } | null)?.type === "signal-out") tap.out += 1;
    return post.call(this, data);
  };
}

async function relayCounts(page: Page): Promise<{ in: number; out: number }> {
  return page.evaluate(() => {
    const tap = (window as unknown as RelayWindow).__signalRelayTap;
    return { in: tap?.in ?? 0, out: tap?.out ?? 0 };
  });
}

/** A second window of the same signed-in browser, on the Meet app. */
async function openWindow(member: OpenedMember, room: string): Promise<OpenedMember> {
  const page = await member.context.newPage();
  const posts = trackSignalPosts(page, room);
  const joinFps = trackJoinFingerprints(page, room);
  const relayPosts = trackRelayPosts(page, room);
  const fallbacks: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("[peer-link-signal-fallback]")) fallbacks.push(message.text());
  });
  await page.goto("/meet");
  return { ...member, page, posts, fallbacks, joinFps, relayPosts };
}

type PeerSignalWindow = Window & {
  __peerSignalTap: { open: Set<RTCDataChannel>; cutOnOffer: boolean; cuts: number };
};

type OpenedMember = Omit<Member, "peerId">;

async function openMember(
  browser: Parameters<typeof openUser>[0],
  user: string,
  channel: { id: string; room: string },
  contexts: BrowserContext[],
): Promise<OpenedMember> {
  const context = await openUser(browser, user);
  contexts.push(context);
  await context.grantPermissions(["camera", "microphone"]);
  await setRtcTestOverrides(context, { debug: true, forceRelay: false });
  await installMeetDataChannelProbe(context);
  await installCertFingerprintProbe(context);
  await context.addInitScript(tapPresenceChannels);
  const page = await context.newPage();
  const posts = trackSignalPosts(page, channel.room);
  const joinFps = trackJoinFingerprints(page, channel.room);
  const relayPosts = trackRelayPosts(page, channel.room);
  const fallbacks: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("[peer-link-signal-fallback]")) fallbacks.push(message.text());
  });
  await page.goto("/meet");
  return { user, context, page, posts, fallbacks, joinFps, relayPosts };
}

/** Join the call from the open Meet app (no reload, so the presence links stay up). */
async function joinCall(member: OpenedMember, room: string): Promise<Member> {
  const joined = member.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes(`/api/v1/rooms/${room}/participants`) &&
      response.ok(),
  );
  // An in-page route change: `/meet/meetings/{code}` auto-joins, and no reload drops the links.
  await member.page.evaluate((path) => {
    window.history.pushState({}, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, `/meet/meetings/${room}`);
  const response = await joined;
  const body = (await response.json()) as { peerId?: string };
  const sent = JSON.parse(response.request().postData() ?? "{}") as { peerId?: string };
  // The client picks its peer id; the server echoes it on some paths only.
  const peerId = body.peerId ?? sent.peerId;
  await waitForInCall(member.page);
  if (!peerId) throw new Error(`${member.user}: no peer id in the join`);
  return { ...member, peerId };
}

/** Offer, answer and ICE this page posts to the call room. The array fills as they go. */
function trackSignalPosts(page: Page, room: string): SignalPost[] {
  const posts: SignalPost[] = [];
  page.on("request", (request: Request) => {
    if (request.method() !== "POST") return;
    if (!request.url().includes(`/api/v1/rooms/${room}/events`)) return;
    try {
      const body = JSON.parse(request.postData() ?? "{}") as { to?: string; type?: string };
      if (body.type && SIGNAL_TYPES.has(body.type)) {
        posts.push({ to: body.to ?? "", type: body.type });
      }
    } catch {
      // Not JSON: not a signal.
    }
  });
  return posts;
}

/** Times of this page's POSTs to the call room's relay (TURN credentials) endpoint. */
function trackRelayPosts(page: Page, room: string): number[] {
  const times: number[] = [];
  page.on("request", (request: Request) => {
    if (request.method() !== "POST") return;
    if (request.url().includes(`/rooms/${room}/relay`)) times.push(Date.now());
  });
  return times;
}

/**
 * Tracks open `presence` data channels. With `cutOnOffer`, a presence send that
 * carries an `rtc-signal` offer closes that channel instead (the link dies mid-dial).
 */
function tapPresenceChannels(): void {
  const tap = { open: new Set<RTCDataChannel>(), cutOnOffer: false, cuts: 0 };
  (window as unknown as PeerSignalWindow).__peerSignalTap = tap;
  const decoder = new TextDecoder();
  const wire = (channel: RTCDataChannel) => {
    if (channel.label !== "presence") return;
    const markOpen = () => tap.open.add(channel);
    if (channel.readyState === "open") markOpen();
    channel.addEventListener("open", markOpen);
    channel.addEventListener("close", () => tap.open.delete(channel));
  };
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: unknown) {
    if (tap.cutOnOffer && this.label === "presence") {
      const text =
        typeof data === "string"
          ? data
          : ArrayBuffer.isView(data) || data instanceof ArrayBuffer
            ? decoder.decode(data as ArrayBuffer)
            : "";
      if (text.includes('"kind":"rtc-signal"') && text.includes('"type":"offer"')) {
        tap.cuts += 1;
        this.close();
        return;
      }
    }
    return (send as (this: RTCDataChannel, data: unknown) => void).call(this, data);
  } as RTCDataChannel["send"];
  const Native = window.RTCPeerConnection;
  const createDataChannel = Native.prototype.createDataChannel;
  Native.prototype.createDataChannel = function (...args) {
    const channel = createDataChannel.apply(this, args);
    wire(channel);
    return channel;
  };
  const Tapped = function (this: unknown, ...args: ConstructorParameters<typeof Native>) {
    const connection = new Native(...args);
    connection.addEventListener("datachannel", (event) => wire(event.channel));
    return connection;
  } as unknown as typeof RTCPeerConnection;
  Tapped.prototype = Native.prototype;
  Object.setPrototypeOf(Tapped, Native);
  window.RTCPeerConnection = Tapped;
}

async function presenceOpenCount(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as PeerSignalWindow).__peerSignalTap?.open.size ?? 0,
  );
}

async function linkCuts(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as PeerSignalWindow).__peerSignalTap?.cuts ?? 0);
}

/** The three fresh accounts and the one Team they share (idempotent). */
async function createTeam(): Promise<void> {
  const members = [HOST, MEMBER_A, MEMBER_B];
  for (const user of members) {
    await ensureCreated(
      await api(OWNER, "POST", "/admin/users", {
        username: user,
        password: passwordFor(user),
        displayName: `E2E ${user}`,
        email: `${user}@example.test`,
      }),
    );
  }
  await ensureCreated(await api(OWNER, "POST", "/admin/groups", { slug: TEAM, displayName: TEAM }));
  for (const member of members) {
    await ensureCreated(await api(OWNER, "PUT", `/admin/groups/${TEAM}/members/${member}`));
  }
  // The admin who made the Team is not in the call (204, or 404 when not a member).
  await api(OWNER, "DELETE", `/admin/groups/${TEAM}/members/${OWNER}`);
}

/** A meeting channel of the host, shared with `members`; its room is the guest room code. */
async function createMeetingChannel(
  name: string,
  members: string[],
): Promise<{ id: string; room: string }> {
  const created = await api(HOST, "POST", "/chat/channels", {
    name,
    kind: "meeting",
    guestRoomCode: newRoomCode(),
  });
  if (created.status !== 201) {
    throw new Error(`Create channel ${created.status}: ${JSON.stringify(created.json)}`);
  }
  const channel = created.json as { id: string; guestRoomCode?: string | null };
  const shareWith = Object.fromEntries(members.map((user) => [user, { mayWriteAll: true }]));
  const shared = await api(HOST, "PATCH", `/chat/channels/${encodeURIComponent(channel.id)}`, {
    shareWith,
  });
  if (shared.status !== 200) {
    throw new Error(`Share channel ${shared.status}: ${JSON.stringify(shared.json)}`);
  }
  return { id: channel.id, room: channel.guestRoomCode ?? channel.id };
}

/** 200/201, or 400 "already …" for something a previous run created. */
async function ensureCreated(res: { status: number; json: unknown }): Promise<void> {
  if (res.status === 200 || res.status === 201 || res.status === 204) return;
  const error = (res.json as { error?: string } | null)?.error ?? "";
  if (res.status === 400 && /already/i.test(error)) return;
  throw new Error(`Setup ${res.status}: ${JSON.stringify(res.json)}`);
}

function newRoomCode(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const block = () =>
    Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  return `${block()}-${block()}-${block()}`;
}
