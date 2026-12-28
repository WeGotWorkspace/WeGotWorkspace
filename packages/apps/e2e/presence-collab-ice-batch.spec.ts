import fs from "node:fs";
import path from "node:path";
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type BrowserServer,
  type Page,
} from "./helpers/live-test";
import { api, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import { putDoc } from "./helpers/docs-matrix";
import {
  createInviteBody,
  createShareBody,
  createdShare,
  FILE_SHARE_JMAP_PATH,
  jmapResult,
  type FileShareInvite,
} from "./helpers/file-shares-jmap";
import { docsUrlForFile } from "./helpers/docs-live";
import { deleteTeam } from "./helpers/meet-relay-tree";
import { processTree, signal, stallTargets } from "./helpers/network-stall";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";

/**
 * ICE batching on the presence and collab meshes (#2981). Presence: four Team
 * members open Docs. Collab: a member and three invited guests open the
 * member's document (between Team members the document room rides the
 * presence link and sends no ICE of its own; guests have no presence link). Clients advertise `ice_batch` on both channels and
 * send one `{candidates}` post per window to peers that advertise it; a peer
 * without it (an older client) still gets one candidate per post.
 *
 * "new clients": every link opens; every ICE post between them is a batch.
 * Then a network stall (the browser's network service paused) and recovery,
 * then a vanished member (its browser closes without leaving) who comes back.
 * Every link must come back.
 *
 * "old/new mix": member 4 is an older client. By default it is emulated: its
 * join drops `ice_batch` from the caps it advertises, so the roster shows it
 * without the cap. With `WGW_ICE_BATCH_OLD_APP_URL` member 4 opens a real
 * older build served on that URL (same API). Every link opens, and every ICE
 * post the new clients send to member 4 holds one candidate.
 *
 * Measured 2026-12-21 (production preview build, local API without STUN, so
 * two host candidates per side; presence, 4 people, two rounds each):
 *
 *   phase                        main          this change
 *   open: signaling posts        36            24 (12 SDP + 12 ICE batches)
 *   40 s stall, 90 s after       55            28-31; links back 3.9 s -> 0.9 s
 *   vanished member, 90 s        18            6-12
 *
 * The batched count does not grow with the number of candidates; the spike
 * (about six candidates per side) measured 84 -> 24 for the open.
 *
 * Counting run (before/after, production preview build): set
 * `WGW_ICE_BATCH_OLD_APP_URL` to a main build and `WGW_ICE_BATCH_OLD_MEMBERS=4`
 * to open every member on it (before), or leave it unset (after). Each test
 * writes its post counts per phase to `WGW_ICE_BATCH_OUT` (JSON).
 * `WGW_ICE_BATCH_LOGS` keeps each member's `[rtc]` console log in that folder.
 * `WGW_ICE_BATCH_STALL_S` (default 40) is the stall; `WGW_ICE_BATCH_WATCH_S`
 * (default 0, counting runs 90) how long traffic is watched after a recovery.
 */

const PEOPLE = 4;
const STALL_MS = Number(process.env.WGW_ICE_BATCH_STALL_S ?? 40) * 1000;
const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const OLD_APP = process.env.WGW_ICE_BATCH_OLD_APP_URL;
const OLD_MEMBERS = Number(process.env.WGW_ICE_BATCH_OLD_MEMBERS ?? 1);
const OUT = process.env.WGW_ICE_BATCH_OUT ?? path.join("test-results", "ice-batch-2981.json");
const LOGS = process.env.WGW_ICE_BATCH_LOGS;
const LINK_MS = 120_000;
/** How long to watch traffic after a recovery; 0 outside counting runs. */
const WATCH_MS = Number(process.env.WGW_ICE_BATCH_WATCH_S ?? 0) * 1000;
const MEDIA_ARGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];

test.describe.configure({ mode: "serial", timeout: 8 * 60_000 });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

type Kind = "presence" | "collab";
/** One `POST /rooms/{room}/events` a member's browser sent. */
type Post = {
  at: number;
  user: string;
  kind: Kind | "other";
  type: string;
  to: string;
  /** Candidates in an ICE post; `batch` when it was a `{candidates}` object. */
  candidates: number;
  batch: boolean;
};
type Member = { user: string; context: BrowserContext; page: Page; old: boolean };

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

function roomKind(url: string): Kind | "other" {
  const room = decodeURIComponent(new URL(url).pathname.split("/rooms/")[1]?.split("/")[0] ?? "");
  if (room.startsWith("p_")) return "presence";
  if (room.startsWith("f_")) return "collab";
  return "other";
}

/** Records the member's signaling posts and the peer ids it joined with. */
function watch(context: BrowserContext, user: string, posts: Post[], peers: Map<string, string>) {
  context.on("request", (request) => {
    if (
      request.method() !== "POST" ||
      !/\/rooms\/[^/]+\/events$/.test(new URL(request.url()).pathname)
    ) {
      return;
    }
    let body: { type?: string; to?: string; payload?: unknown } = {};
    try {
      body = JSON.parse(request.postData() ?? "{}") as typeof body;
    } catch {
      return;
    }
    const payload = body.payload as { candidates?: unknown[] } | undefined;
    const batch = Array.isArray(payload?.candidates);
    posts.push({
      at: Date.now(),
      user,
      kind: roomKind(request.url()),
      type: String(body.type ?? ""),
      to: String(body.to ?? ""),
      candidates: body.type === "ice" ? (batch ? payload!.candidates!.length : 1) : 0,
      batch,
    });
  });
  context.on("response", async (response) => {
    const request = response.request();
    if (
      request.method() !== "POST" ||
      !/\/rooms\/[^/]+\/participants$/.test(new URL(response.url()).pathname)
    ) {
      return;
    }
    const joined = (await response.json().catch(() => null)) as { peerId?: string } | null;
    if (joined?.peerId) peers.set(joined.peerId, user);
  });
}

/** Init script: an older client, by the caps it advertises at join. */
function advertiseWithoutIceBatch(): void {
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (init?.method === "POST" && /\/rooms\/[^/?]+\/participants$/.test(url.split("?")[0]!)) {
      const body = JSON.parse(String(init.body)) as { caps?: string[] };
      if (body.caps)
        body.caps = body.caps.filter((cap) => cap !== "ice_batch" && cap !== "ice-batch");
      return original(input, { ...init, body: JSON.stringify(body) });
    }
    return original(input, init);
  };
}

/** Init script: open data channels per label (`presence`, `collab`). */
function tapChannels(): void {
  const open: Record<string, Set<RTCDataChannel>> = {};
  const connections: Record<string, Set<RTCPeerConnection>> = {};
  (window as unknown as { __iceBatchOpen: typeof open }).__iceBatchOpen = open;
  (window as unknown as { __iceBatchPcs: typeof connections }).__iceBatchPcs = connections;
  const wire = (channel: RTCDataChannel, connection: RTCPeerConnection) => {
    (connections[channel.label] ??= new Set()).add(connection);
    const set = (open[channel.label] ??= new Set());
    if (channel.readyState === "open") set.add(channel);
    channel.addEventListener("open", () => set.add(channel));
    channel.addEventListener("close", () => set.delete(channel));
  };
  const Native = window.RTCPeerConnection;
  const createDataChannel = Native.prototype.createDataChannel;
  Native.prototype.createDataChannel = function (...args) {
    const channel = createDataChannel.apply(this, args);
    wire(channel, this);
    return channel;
  };
  const Tapped = function (this: unknown, ...args: ConstructorParameters<typeof Native>) {
    const connection = new Native(...args);
    connection.addEventListener("datachannel", (event) => wire(event.channel, connection));
    return connection;
  } as unknown as typeof RTCPeerConnection;
  Tapped.prototype = Native.prototype;
  Object.setPrototypeOf(Tapped, Native);
  window.RTCPeerConnection = Tapped;
}

async function openLinks(page: Page, kind: Kind): Promise<number> {
  return page
    .evaluate(
      (label) =>
        (window as unknown as { __iceBatchOpen?: Record<string, Set<unknown>> }).__iceBatchOpen?.[
          label
        ]?.size ?? 0,
      kind,
    )
    .catch(() => 0);
}

/** Connections that carry a `kind` channel and are `connected` right now. */
async function connectedLinks(page: Page, kind: Kind): Promise<number> {
  return page
    .evaluate((label) => {
      const pcs = (window as unknown as { __iceBatchPcs?: Record<string, Set<RTCPeerConnection>> })
        .__iceBatchPcs?.[label];
      return [...(pcs ?? [])].filter((pc) => pc.connectionState === "connected").length;
    }, kind)
    .catch(() => 0);
}

async function linksUp(
  members: readonly Member[],
  kind: Kind,
  what: string,
  want = members.length - 1,
): Promise<void> {
  // A link is up when its data channel is open and its connection connected.
  const up = async (page: Page) =>
    Math.min(await openLinks(page, kind), await connectedLinks(page, kind));
  for (const member of members) {
    await expect
      .poll(() => up(member.page), {
        timeout: LINK_MS,
        message: `${member.user} ${kind} links ${what}`,
      })
      .toBeGreaterThanOrEqual(want);
  }
}

/**
 * Ms until every member has fewer than all its links connected, or null if not
 * within `limitMs`. A data channel can stay `open` through a stall while its
 * connection is already `disconnected`, so this reads the connections.
 */
async function linksDropped(
  members: readonly Member[],
  kind: Kind,
  limitMs: number,
): Promise<number | null> {
  const start = Date.now();
  while (Date.now() - start < limitMs) {
    const open = await Promise.all(members.map((member) => connectedLinks(member.page, kind)));
    if (open.every((count) => count < members.length - 1)) return Date.now() - start;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return null;
}

async function iceUsers(stamp: string, count: number): Promise<string[]> {
  const users: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const username = `e2e-iceb-${stamp}-${i}`;
    const res = await api(OWNER, "POST", "/admin/users", {
      username,
      password: passwordFor(username),
      displayName: `Ice ${i}`,
      email: `${username}@example.test`,
    });
    if (res.status !== 201 && res.status !== 200 && res.status !== 204) {
      throw new Error(`create ${username}: ${res.status}`);
    }
    users.push(username);
  }
  return users;
}

/** One person: a member (signs in with a password) or a guest (holds a token). */
type Person = { user: string; token?: string };

/**
 * `presence`: a fresh Team of four members (admin stays out of it); everyone
 * opens Docs home. `collab`: one member with no Team shares a personal
 * document and invites three guests by email; guests have no presence links,
 * so every collab pair links on its own. Everyone opens the document.
 */
async function setUp(kind: Kind, stamp: string): Promise<{ url: string; people: Person[] }> {
  if (kind === "presence") {
    const users = await iceUsers(stamp, PEOPLE);
    const group = `e2e-iceb-${stamp}`;
    const created = await api(OWNER, "POST", "/admin/groups", { slug: group, displayName: group });
    if (created.status >= 300) throw new Error(`group ${created.status}`);
    groups.push(group);
    for (const user of users) {
      const added = await api(OWNER, "PUT", `/admin/groups/${group}/members/${user}`);
      if (added.status >= 300) throw new Error(`add ${user}: ${added.status}`);
    }
    return { url: "/docs", people: users.map((user) => ({ user })) };
  }
  const [owner] = await iceUsers(stamp, 1);
  const apiPath = `/users/${owner}/ice-batch.md`;
  await putDoc(owner!, apiPath, "# Ice batch\n\nShared.\n");
  const share = await api(
    owner!,
    "POST",
    FILE_SHARE_JMAP_PATH,
    createShareBody(owner!, { path: apiPath, kind: "member", defaultAccess: "view" }),
  );
  if (share.status >= 300) throw new Error(`share ${share.status} ${JSON.stringify(share.json)}`);
  const shareId = createdShare(share.json).id;
  const people: Person[] = [{ user: owner! }];
  for (let i = 1; i < PEOPLE; i += 1) {
    const invited = await api(
      owner!,
      "POST",
      FILE_SHARE_JMAP_PATH,
      createInviteBody(owner!, shareId, `iceb-${stamp}-${i}@outside.example`, "edit"),
    );
    const created = jmapResult(invited.json).created as Record<string, FileShareInvite> | null;
    const link = created?.i?.inviteLink;
    const token = /#token=([a-f0-9]{64})/.exec(link ?? "")?.[1];
    if (!token) throw new Error(`invite ${invited.status} ${JSON.stringify(invited.json)}`);
    const accepted = await fetch(`${API}/api/v1/auth/guest-invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, displayName: `Guest ${i}` }),
    });
    const body = (await accepted.json()) as { username?: string; access_token?: string };
    if (!accepted.ok || !body.username || !body.access_token) {
      throw new Error(`accept ${accepted.status} ${JSON.stringify(body)}`);
    }
    people.push({ user: body.username, token: body.access_token });
  }
  return { url: docsUrlForFile(apiPath), people };
}

/** A guest's browser: its token, no refresh cookie (the spec ends before it expires). */
async function openWithToken(
  browser: Browser,
  token: string,
  baseURL: string,
): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  await context.addInitScript((access) => {
    localStorage.setItem("wgw.api.access_token", access);
    localStorage.setItem("wgw.api.session_kind", "member");
  }, token);
  return context;
}

async function openMember(
  browser: Browser,
  person: Person,
  url: string,
  old: "no" | "emulated" | "build",
  posts: Post[],
  peers: Map<string, string>,
): Promise<Member> {
  const baseURL = old === "build" ? OLD_APP! : APP;
  const context = person.token
    ? await openWithToken(browser, person.token, baseURL)
    : await openUser(browser, person.user, { baseURL });
  await context.addInitScript(tapChannels);
  if (old === "emulated") await context.addInitScript(advertiseWithoutIceBatch);
  watch(context, person.user, posts, peers);
  if (LOGS) {
    await setRtcTestOverrides(context, { debug: true, forceRelay: false });
    await context.addInitScript(tapIceForLogs);
  }
  const page = await context.newPage();
  keepRtcLog(page, person.user);
  await page.goto(url);
  return { user: person.user, context, page, old: old !== "no" };
}

/** Init script, logs only: what each connection applies (`[rtc][tap]`). */
function tapIceForLogs(): void {
  const proto = window.RTCPeerConnection.prototype;
  const ids = new WeakMap<RTCPeerConnection, number>();
  let next = 0;
  const id = (pc: RTCPeerConnection) => {
    if (!ids.has(pc)) ids.set(pc, (next += 1));
    return ids.get(pc);
  };
  const ufrag = (sdp?: string) => /a=ice-ufrag:(\S+)/.exec(sdp ?? "")?.[1];
  const add = proto.addIceCandidate;
  proto.addIceCandidate = function (this: RTCPeerConnection, ...args: unknown[]) {
    const c = args[0] as RTCIceCandidateInit | undefined;
    const p = (add as (...a: unknown[]) => Promise<void>).apply(this, args);
    void p.then(
      () => console.info("[rtc][tap] add", id(this), c?.usernameFragment, c?.candidate),
      (e: unknown) => console.info("[rtc][tap] add-fail", id(this), c?.candidate, String(e)),
    );
    return p;
  } as typeof proto.addIceCandidate;
  for (const name of ["setLocalDescription", "setRemoteDescription"] as const) {
    const original = proto[name];
    proto[name] = function (this: RTCPeerConnection, ...args: unknown[]) {
      const p = (original as (...a: unknown[]) => Promise<void>).apply(this, args);
      void p.then(() => {
        const d = name === "setLocalDescription" ? this.localDescription : this.remoteDescription;
        console.info("[rtc][tap]", name, id(this), d?.type, ufrag(d?.sdp));
      });
      return p;
    } as (typeof proto)[typeof name];
  }
}

/** With `WGW_ICE_BATCH_LOGS`, each member's `[rtc]` console log goes to a file there. */
function keepRtcLog(page: Page, user: string): void {
  if (!LOGS) return;
  fs.mkdirSync(LOGS, { recursive: true });
  const file = path.join(LOGS, `${user}.log`);
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("[rtc]")) fs.appendFileSync(file, `${Date.now()} ${text}\n`);
  });
}

function summary(posts: readonly Post[], kind: Kind, from: number, to = Date.now()) {
  const inPhase = posts.filter((post) => post.at >= from && post.at < to && post.kind === kind);
  const ice = inPhase.filter((post) => post.type === "ice");
  return {
    posts: inPhase.length,
    icePosts: ice.length,
    iceCandidates: ice.reduce((sum, post) => sum + post.candidates, 0),
    iceBatches: ice.filter((post) => post.batch).length,
  };
}

function record(name: string, value: unknown): void {
  const all = fs.existsSync(OUT) ? (JSON.parse(fs.readFileSync(OUT, "utf8")) as object) : {};
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ ...all, [name]: value }, null, 2));
}

async function withBrowser(run: (browser: Browser, server: BrowserServer) => Promise<void>) {
  const server = await chromium.launchServer({ args: MEDIA_ARGS });
  const browser = await chromium.connect(server.wsEndpoint());
  try {
    await run(browser, server);
  } finally {
    signal(processTree(server.process().pid ?? 0), "SIGCONT");
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

for (const kind of ["presence", "collab"] as const) {
  test(`${kind}: new clients batch ICE; links survive a stall and a vanished member`, async () => {
    const allOld = OLD_APP !== undefined && OLD_MEMBERS >= PEOPLE;
    const old = allOld ? "build" : "no";
    const phases: Record<string, unknown> = { allOld };
    const posts: Post[] = [];
    const peers = new Map<string, string>();
    const members: Member[] = [];
    await withBrowser(async (browser, server) => {
      try {
        const stamp = Date.now().toString(36);
        const { url, people } = await setUp(kind, stamp);

        let t = Date.now();
        for (const person of people) {
          members.push(await openMember(browser, person, url, old, posts, peers));
        }
        await linksUp(members, kind, "after open");
        phases.linkedAfterMs = Date.now() - t;
        // Trickle still on its way lands in this phase, not the next.
        await members[0]!.page.waitForTimeout(3_000);
        phases.open = summary(posts, kind, t);
        if (!allOld) {
          const ice = posts.filter((post) => post.type === "ice" && post.kind === kind);
          expect(ice.length, "ICE went over HTTP").toBeGreaterThan(0);
          expect(
            ice.filter((post) => !post.batch).map((post) => post.user),
            "every ICE post between new clients is a batch",
          ).toEqual([]);
        }

        // Everyone's network stalls (one browser), then comes back.
        const pids = stallTargets(server.process().pid ?? 0);
        const stalled = Date.now();
        signal(pids, "SIGSTOP");
        // The links must really go down during the stall, or "they came back"
        // proves nothing. The pages keep running, so they can still be read.
        phases.droppedAfterMs = await linksDropped(members, kind, STALL_MS);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, stalled + STALL_MS - Date.now())),
        );
        signal(pids, "SIGCONT");
        if (STALL_MS >= 30_000) {
          expect(phases.droppedAfterMs, `${kind} links dropped during the stall`).not.toBeNull();
        }
        t = Date.now();
        await linksUp(members, kind, "after the stall");
        phases.backAfterStallMs = Date.now() - t;
        await members[0]!.page.waitForTimeout(Math.max(0, t + WATCH_MS - Date.now()));
        phases.recover = summary(posts, kind, t);

        // Member 4's browser goes away without leaving, then the member comes back.
        t = Date.now();
        const gone = members.pop()!;
        await gone.context.close();
        await members[0]!.page.waitForTimeout(Math.max(15_000, WATCH_MS));
        await linksUp(members, kind, "after a member vanished");
        phases.vanished = summary(posts, kind, t);
        t = Date.now();
        members.push(await openMember(browser, people[PEOPLE - 1]!, url, old, posts, peers));
        await linksUp(members, kind, "after the member came back");
        phases.backAfterReturnMs = Date.now() - t;
      } finally {
        record(`${kind}-${allOld ? "old" : "new"}-clients`, phases);
        for (const member of members) await member.context.close().catch(() => {});
      }
    });
  });

  test(`${kind}: old/new mix, a member without ice-batch gets one candidate per post`, async () => {
    test.skip(OLD_APP !== undefined && OLD_MEMBERS >= PEOPLE, "counting run: every member is old");
    const posts: Post[] = [];
    const peers = new Map<string, string>();
    const members: Member[] = [];
    await withBrowser(async (browser) => {
      try {
        const stamp = Date.now().toString(36);
        const { url, people } = await setUp(kind, stamp);
        const oldUser = people[PEOPLE - 1]!.user;
        const t = Date.now();
        for (const person of people) {
          const old = person.user !== oldUser ? "no" : OLD_APP ? "build" : "emulated";
          members.push(await openMember(browser, person, url, old, posts, peers));
        }
        await linksUp(members, kind, "in a mixed room");
        await members[0]!.page.waitForTimeout(3_000);

        const ice = posts.filter((post) => post.type === "ice" && post.kind === kind);
        const toOld = ice.filter((post) => peers.get(post.to) === oldUser);
        const fromOld = ice.filter((post) => post.user === oldUser);
        const betweenNew = ice.filter(
          (post) => post.user !== oldUser && peers.get(post.to) !== oldUser,
        );
        record(`${kind}-mix`, {
          oldApp: Boolean(OLD_APP),
          open: summary(posts, kind, t),
          toOld: toOld.length,
          toOldBatches: toOld.filter((post) => post.batch).length,
          fromOld: fromOld.length,
          fromOldBatches: fromOld.filter((post) => post.batch).length,
        });
        expect(toOld.length, "ICE toward the old client went over HTTP").toBeGreaterThan(0);
        expect(
          toOld.filter((post) => post.batch).map((post) => post.user),
          "new clients trickle toward the old one",
        ).toEqual([]);
        expect(
          betweenNew.filter((post) => !post.batch).map((post) => post.user),
          "new clients still batch among themselves",
        ).toEqual([]);
      } finally {
        for (const member of members) await member.context.close().catch(() => {});
      }
    });
  });
}
