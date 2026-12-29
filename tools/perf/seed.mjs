#!/usr/bin/env node
/**
 * Perf seed (#3276): the same deterministic dataset on every run, on top of `wgw:dev-install`.
 *
 * - Dev seeders: `wgw:seed-dev calendars notes` and `wgw:contacts:seed-dev --profile=large`.
 * - Calendar: PERF_EVENTS JMAP events over three calendars (30% within ±14 days of today).
 * - Notes: PERF_NOTES JMAP notes (every 25th one is long).
 * - Tasks: three lists with PERF_TASKS tasks (60/30/10%).
 * - Drive: `My Drive/Perf Big Folder` with PERF_DRIVE_FILES files.
 * - Docs: `Quarterly plan.md`, a ~2,500-word document with headings, lists and tables.
 * - Sheets: `Sales 2026.ycsv`, 400 rows × 10 columns with two formula columns.
 * - Chat: 150 messages from admin and member in the Team channel.
 * - Meet: one meeting room (`perf-meet-page`) for the meeting page.
 * - Mail (only with PERF_IMAP_HOST): admin's Mail connected to the test Dovecot's alice mailbox,
 *   after `seed-dev-big-mailbox.php` filled it.
 *
 * Writes the ids the pages need to `<out>/seed.json`. Not idempotent: run it once on a fresh
 * dev install (`run.sh` skips it when the marker in the API storage folder exists).
 * Usage: node tools/perf/seed.mjs <out-dir>
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const apiDir = path.join(repoRoot, "packages/api");
const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const PASSWORD = "storybook-dev";
const OWNER = "admin";
const TEAMMATE = "member";
const N = (name, fallback) => Number(process.env[name] ?? fallback);
const EVENTS = N("PERF_EVENTS", 3000);
const NOTES = N("PERF_NOTES", 2000);
const TASKS = N("PERF_TASKS", 3000);
const DRIVE_FILES = N("PERF_DRIVE_FILES", 600);
const CHAT = N("PERF_CHAT", 150);
// Room codes are three groups of four from [a-hj-np-z2-9] (CalendarMeetLinkHref::ROOM_CODE_PATTERN).
export const MEETING_ROOM = "perf-meet-page";
export const DOC_PATH = `users/${OWNER}/Quarterly plan.md`;
export const SHEET_PATH = `users/${OWNER}/Sales 2026.ycsv`;
export const DRIVE_FOLDER = "My Drive/Perf Big Folder";

const artisan = (...args) => execFileSync("php", ["artisan", ...args], { cwd: apiDir, stdio: "inherit" });
const resetBudget = () =>
  execFileSync("php", ["artisan", "wgw:e2e-reset-api-budget", OWNER, TEAMMATE], { cwd: apiDir, stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Deterministic PRNG (mulberry32), so every run seeds the same content.
function prng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = prng(20261228);
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const WORDS =
  "budget review client launch sprint design copy invoice roadmap hiring onboarding sync retro offsite workshop draft contract campaign metrics dashboard migration release backlog feedback planning research interview prototype deadline handover audit".split(
    " ",
  );
const sentence = (n) =>
  Array.from({ length: n }, () => pick(WORDS)).join(" ").replace(/^./, (c) => c.toUpperCase()) + ".";
const paragraph = (s) => Array.from({ length: s }, () => sentence(8 + Math.floor(rnd() * 10))).join(" ");
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const tokens = new Map();
async function token(user) {
  if (tokens.has(user)) return tokens.get(user);
  const res = await fetch(`${API}/api/v1/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: user, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in ${user}: ${res.status} ${await res.text()}`);
  const value = (await res.json()).access_token;
  tokens.set(user, value);
  return value;
}

async function api(user, method, route, body) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const res = await fetch(`${API}/api/v1${route}`, {
      method,
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${await token(user)}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 429) {
      resetBudget();
      await sleep(1000);
      continue;
    }
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
  throw new Error(`${method} ${route}: still rate-limited`);
}

async function jmap(using, calls) {
  const res = await api(OWNER, "POST", "/jmap", { using: ["urn:ietf:params:jmap:core", ...using], methodCalls: calls });
  if (res.status !== 200) throw new Error(`jmap ${res.status} ${JSON.stringify(res.json).slice(0, 400)}`);
  for (const [name, body] of res.json.methodResponses) {
    if (name === "error" || (body.notCreated && Object.keys(body.notCreated).length)) {
      throw new Error(JSON.stringify(body).slice(0, 400));
    }
  }
  return res.json.methodResponses;
}

const davUrl = (p) => `${API}/files/${p.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/")}`;
async function dav(method, p, body, type) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const res = await fetch(davUrl(p), {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${OWNER}:${PASSWORD}`).toString("base64")}`,
        ...(type ? { "Content-Type": type } : {}),
      },
      body,
    });
    if (res.status === 429) {
      resetBudget();
      await sleep(1000);
      continue;
    }
    if (!res.ok && !(method === "MKCOL" && res.status === 405)) {
      throw new Error(`${method} ${p}: ${res.status} ${await res.text()}`);
    }
    return;
  }
  throw new Error(`${method} ${p}: still rate-limited`);
}

async function inBatches(items, size, fn) {
  for (let i = 0; i < items.length; i += size) {
    await fn(items.slice(i, i + size), i);
    if ((i / size) % 10 === 9) resetBudget();
  }
}

async function parallel(items, width, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
        if (i % 200 === 199) resetBudget();
      }
    }),
  );
}

async function seedCalendar() {
  const cals = ["default", "home", "work"];
  const now = new Date();
  const events = Array.from({ length: EVENTS }, (_, i) => {
    const spread = i % 10 < 3 ? 14 : 180;
    const day = new Date(now.getTime() + Math.round((rnd() * 2 - 1) * spread) * 86_400_000);
    const ev = {
      "@type": "Event",
      calendarIds: { [cals[i % 3]]: true },
      title: `Perf ${pick(WORDS)} ${pick(WORDS)} #${i}`,
      description: paragraph(2),
      start: `${ymd(day)}T${pad(7 + Math.floor(rnd() * 11))}:${pick(["00", "15", "30", "45"])}:00`,
      timeZone: "Europe/Amsterdam",
      duration: pick(["PT30M", "PT1H", "PT1H30M", "PT2H"]),
    };
    if (i % 50 === 0) ev.recurrenceRules = [{ "@type": "RecurrenceRule", frequency: "weekly", count: 26 }];
    return ev;
  });
  await inBatches(events, 200, async (batch, offset) => {
    const create = Object.fromEntries(batch.map((e, j) => [`e${offset + j}`, e]));
    await jmap(["urn:ietf:params:jmap:calendars"], [["CalendarEvent/set", { accountId: OWNER, create }, "s"]]);
  });
}

async function seedNotes() {
  const books = ["notes-general", "notes-dev-work", "notes-dev-ideas"];
  const notes = Array.from({ length: NOTES }, (_, i) => ({
    title: `Perf note ${pick(WORDS)} ${i}`,
    body: Array.from({ length: i % 25 === 0 ? 40 : 3 }, () => paragraph(4)).join("\n\n"),
    notebookId: books[i % 3],
  }));
  await inBatches(notes, 200, async (batch, offset) => {
    const create = Object.fromEntries(batch.map((n, j) => [`n${offset + j}`, n]));
    await jmap(["urn:wgw:jmap:notes"], [["Note/set", { accountId: OWNER, create }, "s"]]);
  });
}

async function seedTasks() {
  for (const [name, share] of [["Perf Inbox", 0.6], ["Perf Project", 0.3], ["Perf Ops", 0.1]]) {
    const out = await jmap(["urn:ietf:params:jmap:tasks"], [["TaskList/set", { accountId: OWNER, create: { l: { name } } }, "s"]]);
    const listId = out[0][1].created.l.id;
    const tasks = Array.from({ length: Math.round(TASKS * share) }, (_, i) => {
      const t = {
        "@type": "Task",
        taskListIds: { [listId]: true },
        title: `${pick(WORDS)} ${pick(WORDS)} ${name.split(" ")[1]} #${i}`,
        description: i % 5 === 0 ? paragraph(3) : "",
        progress: pick(["needs-action", "needs-action", "in-process", "completed"]),
        priority: pick([0, 1, 5, 9]),
        keywords: { [pick(WORDS)]: true },
      };
      if (i % 2 === 0) {
        t.due = `${ymd(new Date(Date.now() + Math.round((rnd() * 2 - 1) * 60) * 86_400_000))}T17:00:00`;
        t.timeZone = "Europe/Amsterdam";
      }
      return t;
    });
    await inBatches(tasks, 200, async (batch, offset) => {
      const create = Object.fromEntries(batch.map((t, j) => [`t${offset + j}`, t]));
      await jmap(["urn:ietf:params:jmap:tasks"], [["Task/set", { accountId: OWNER, create }, "s"]]);
    });
  }
}

async function seedDrive() {
  const folder = `users/${OWNER}/${DRIVE_FOLDER.replace(/^My Drive\//, "")}`;
  await dav("MKCOL", folder);
  const types = { txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json" };
  const files = Array.from({ length: DRIVE_FILES }, (_, i) => {
    const ext = pick(Object.keys(types));
    return [`${folder}/file-${String(i).padStart(4, "0")}-${pick(WORDS)}.${ext}`, types[ext], `${paragraph(2)}\n`];
  });
  await parallel(files, 6, ([p, type, body]) => dav("PUT", p, body, type));
}

function mediumDoc() {
  const w = (n, s = 0) => Array.from({ length: n }, (_, i) => WORDS[(i * 7 + s) % WORDS.length]).join(" ");
  const parts = ["# Quarterly planning — perf document\n"];
  for (let s = 1; s <= 12; s++) {
    parts.push(`## Section ${s}: ${w(3, s)}\n`);
    for (let p = 0; p < 3; p++) parts.push(`${w(60, s * 3 + p)}.\n`);
    parts.push(`- ${w(6, s)}\n- ${w(8, s + 1)}\n- ${w(5, s + 2)}\n`);
    if (s % 4 === 0) {
      parts.push("| Item | Owner | Status |\n|---|---|---|");
      for (let r = 0; r < 6; r++) parts.push(`| ${w(2, r + s)} | ${w(1, r)} | ${r % 2 ? "done" : "open"} |`);
      parts.push("");
    }
  }
  return parts.join("\n");
}

function mediumSheet() {
  const cols = ["date", "region", "product", "units", "price", "revenue", "cost", "margin", "owner", "note"];
  const head = `---\nsheets:\n  - ref: Sales\n    header: true\n    columns:\n${cols.map((c) => `      - ref: ${c}`).join("\n")}\n---\n`;
  const rows = [cols.join(",")];
  for (let i = 1; i <= 400; i++) {
    rows.push(
      [`2026-${pad((i % 12) + 1)}-${pad((i % 28) + 1)}`, WORDS[i % 5], WORDS[(i * 3) % WORDS.length], (i * 13) % 97,
        ((i * 7) % 50) + 5, "=@units*@price", ((i * 11) % 400) + 10, "=@revenue-@cost", i % 2 ? OWNER : TEAMMATE,
        `${WORDS[i % 7]} ${WORDS[(i + 3) % 11]}`].join(","),
    );
  }
  return `${head}${rows.join("\n")}\n`;
}

const ULID = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function ulid(t) {
  let ts = "";
  for (let i = 0, n = t; i < 10; i++, n = Math.floor(n / 32)) ts = ULID[n % 32] + ts;
  return ts + [...randomBytes(16)].map((b) => ULID[b % 32]).join("");
}

async function seedChat() {
  const list = (await api(OWNER, "GET", "/chat/channels")).json;
  const channels = Array.isArray(list) ? list : (list.list ?? list.items ?? []);
  const channel = channels.find((c) => c.isDefault) ?? channels[0];
  if (!channel) throw new Error("no chat channel to seed");
  const t0 = Date.now() - CHAT * 60_000;
  for (let i = 0; i < CHAT; i++) {
    const user = i % 3 ? OWNER : TEAMMATE;
    const body = i % 10 === 0 ? `${paragraph(3)}\n\n${paragraph(2)}` : `${sentence(5 + (i % 12))} #${i}`;
    const res = await api(user, "POST", `/chat/channels/${encodeURIComponent(channel.id)}/messages`, { id: ulid(t0 + i * 60_000), body });
    if (res.status >= 300) throw new Error(`message ${i}: ${res.status} ${JSON.stringify(res.json).slice(0, 200)}`);
  }
  return channel.id;
}

async function seedMeeting() {
  const created = await api(OWNER, "POST", "/chat/channels", { name: "Perf meeting", kind: "meeting", guestRoomCode: MEETING_ROOM });
  if (created.status >= 300) throw new Error(`meeting ${created.status} ${JSON.stringify(created.json).slice(0, 200)}`);
  return MEETING_ROOM;
}

async function seedMail() {
  const host = process.env.PERF_IMAP_HOST;
  if (!host) return false;
  const res = await api(OWNER, "PUT", "/mail/account", {
    name: "Alice Example",
    email: "alice@example.test",
    imap: { host, port: 1993, security: "ssl", username: "alice@example.test", password: "alice-imap-test" },
    smtp: { host, port: 1465, security: "ssl", username: null, password: null },
  });
  if (res.status !== 200) throw new Error(`mail account ${res.status} ${JSON.stringify(res.json).slice(0, 300)}`);
  return true;
}

async function step(name, fn) {
  const t0 = Date.now();
  const value = await fn();
  console.log(`[perf-seed] ${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return value;
}

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error("usage: node tools/perf/seed.mjs <out-dir>");
  await step("dev seeders", () => {
    artisan("wgw:seed-dev", "calendars", "notes");
    artisan("wgw:contacts:seed-dev", "--profile=large", "--force");
  });
  resetBudget();
  await step("calendar", seedCalendar);
  await step("notes", seedNotes);
  await step("tasks", seedTasks);
  await step("drive", seedDrive);
  await step("docs and sheets", async () => {
    await dav("PUT", DOC_PATH, mediumDoc(), "text/markdown; charset=utf-8");
    await dav("PUT", SHEET_PATH, mediumSheet(), "text/plain; charset=utf-8");
  });
  const channel = await step("chat", seedChat);
  const meeting = await step("meeting", seedMeeting);
  const mail = await step("mail", seedMail);
  resetBudget();
  const seed = { channel, meeting, mail, doc: DOC_PATH, sheet: SHEET_PATH, driveFolder: DRIVE_FOLDER, day: ymd(new Date()) };
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "seed.json"), `${JSON.stringify(seed, null, 2)}\n`);
  console.log(`[perf-seed] ${JSON.stringify(seed)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
