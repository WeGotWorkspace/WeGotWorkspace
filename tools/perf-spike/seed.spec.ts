// Perf spike seed (measurement only, not product code). Adds a heavy, deterministic
// dataset on top of `wgw:dev-install` + `wgw:seed-dev` + `wgw:contacts:seed-dev --profile=large`.
// Run: see tools/perf-spike/README.md. Idempotency: run once on a fresh dev install.
import { test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { api, OWNER, TEAMMATE } from "../../packages/apps/e2e/helpers/live-matrix";
import { putDriveFile } from "../../packages/apps/e2e/helpers/drive-seed";
import { ycsv } from "../../packages/apps/e2e/helpers/sheets-live";

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/api");
const N = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const EVENTS = N("SPIKE_EVENTS", 3000);
const NOTES = N("SPIKE_NOTES", 2000);
const TASKS = N("SPIKE_TASKS", 3000);
const DRIVE_FILES = N("SPIKE_DRIVE_FILES", 1500);
const CHAT = N("SPIKE_CHAT", 3000);

function resetBudget(): void {
  execFileSync("php", ["artisan", "wgw:e2e-reset-api-budget", OWNER, TEAMMATE], { cwd: apiDir });
}

// Deterministic PRNG (mulberry32) so two runs seed the same content.
function prng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = prng(20261228);
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
const WORDS =
  "budget review client launch sprint design copy invoice roadmap hiring onboarding sync retro offsite workshop draft contract campaign metrics dashboard migration release backlog feedback planning research interview prototype deadline handover audit".split(
    " ",
  );
const sentence = (n: number) =>
  Array.from({ length: n }, () => pick(WORDS)).join(" ").replace(/^./, (c) => c.toUpperCase()) + ".";
const paragraph = (s: number) => Array.from({ length: s }, () => sentence(8 + Math.floor(rnd() * 10))).join(" ");

async function jmap(using: string[], calls: [string, Record<string, unknown>, string][], user = OWNER) {
  const res = await api(user, "POST", "/jmap", { using: ["urn:ietf:params:jmap:core", ...using], methodCalls: calls });
  if (res.status !== 200) throw new Error(`jmap ${res.status} ${JSON.stringify(res.json).slice(0, 400)}`);
  const out = (res.json as { methodResponses: [string, Record<string, unknown>, string][] }).methodResponses;
  for (const [name, body] of out) {
    const nc = body.notCreated as Record<string, unknown> | undefined;
    if (name === "error" || (nc && Object.keys(nc).length)) throw new Error(JSON.stringify(body).slice(0, 400));
  }
  return out;
}

async function inBatches<T>(items: T[], size: number, fn: (batch: T[], index: number) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) {
    await fn(items.slice(i, i + size), i);
    if ((i / size) % 20 === 19) resetBudget();
  }
}

async function parallel<T>(items: T[], width: number, fn: (item: T, index: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i]!, i);
        if (i % 400 === 399) resetBudget();
      }
    }),
  );
}

async function mkcol(dir: string): Promise<void> {
  const url = `${process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080"}/files/${dir.split("/").map(encodeURIComponent).join("/")}`;
  const auth = `Basic ${Buffer.from(`${OWNER}:${process.env.WGW_E2E_PASSWORD ?? "storybook-dev"}`).toString("base64")}`;
  const res = await fetch(url, { method: "MKCOL", headers: { Authorization: auth } });
  if (!res.ok && res.status !== 405) throw new Error(`MKCOL ${dir}: ${res.status}`);
}

async function mkdirs(paths: readonly string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/").slice(0, -1);
    for (let i = 3; i <= parts.length; i += 1) dirs.add(parts.slice(0, i).join("/"));
  }
  for (const dir of [...dirs].sort((a, b) => a.length - b.length)) await mkcol(dir);
}

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let ulidSeq = 0;
function ulid(): string {
  let t = Date.now() + ulidSeq++;
  let time = "";
  for (let i = 0; i < 10; i += 1) { time = B32[t % 32] + time; t = Math.floor(t / 32); }
  const r = randomUUID().replace(/-/g, "");
  let rand = "";
  for (let i = 0; i < 16; i += 1) rand += B32[parseInt(r.slice(i * 2, i * 2 + 2), 16) % 32];
  return time + rand;
}

const pad = (n: number) => String(n).padStart(2, "0");

test.describe.configure({ mode: "serial" });
test.setTimeout(60 * 60_000);

test("calendar: events over a year, dense current weeks", async () => {
  const cals = ["default", "home", "work"];
  const now = new Date();
  const events = Array.from({ length: EVENTS }, (_, i) => {
    // 30% within +-14 days of today, rest within +-180 days.
    const spread = i % 10 < 3 ? 14 : 180;
    const day = new Date(now.getTime() + Math.round((rnd() * 2 - 1) * spread) * 86_400_000);
    const hour = 7 + Math.floor(rnd() * 11);
    const start = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}T${pad(hour)}:${pick(["00", "15", "30", "45"])}:00`;
    const ev: Record<string, unknown> = {
      "@type": "Event",
      calendarIds: { [cals[i % 3]!]: true },
      title: `Spike ${pick(WORDS)} ${pick(WORDS)} #${i}`,
      description: paragraph(2),
      start,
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
});

test("notes: extra notes, some long", async () => {
  const books = ["notes-general", "notes-dev-work", "notes-dev-ideas"];
  const notes = Array.from({ length: NOTES }, (_, i) => ({
    title: `Spike note ${pick(WORDS)} ${i}`,
    body: Array.from({ length: i % 25 === 0 ? 40 : 3 }, () => paragraph(4)).join("\n\n"),
    notebookId: books[i % 3],
  }));
  await inBatches(notes, 200, async (batch, offset) => {
    const create = Object.fromEntries(batch.map((n, j) => [`n${offset + j}`, n]));
    await jmap(["urn:wgw:jmap:notes"], [["Note/set", { accountId: OWNER, create }, "s"]]);
  });
});

test("tasks: three lists, thousands of tasks", async () => {
  const lists = [
    ["Spike Inbox", Math.round(TASKS * 0.6)],
    ["Spike Project", Math.round(TASKS * 0.3)],
    ["Spike Ops", Math.round(TASKS * 0.1)],
  ] as const;
  for (const [name, count] of lists) {
    const out = await jmap(
      ["urn:ietf:params:jmap:tasks"],
      [["TaskList/set", { accountId: OWNER, create: { l: { name } } }, "s"]],
    );
    const listId = ((out[0]![1].created as Record<string, { id: string }>).l).id;
    const tasks = Array.from({ length: count }, (_, i) => {
      const due = new Date(Date.now() + Math.round((rnd() * 2 - 1) * 60) * 86_400_000);
      const t: Record<string, unknown> = {
        "@type": "Task",
        taskListIds: { [listId]: true },
        title: `${pick(WORDS)} ${pick(WORDS)} ${name.split(" ")[1]} #${i}`,
        description: i % 5 === 0 ? paragraph(3) : "",
        progress: pick(["needs-action", "needs-action", "in-process", "completed"]),
        priority: pick([0, 1, 5, 9]),
        keywords: Object.fromEntries([[pick(WORDS), true]]),
      };
      if (i % 2 === 0) {
        t.due = `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T17:00:00`;
        t.timeZone = "Europe/Amsterdam";
      }
      return t;
    });
    await inBatches(tasks, 200, async (batch, offset) => {
      const create = Object.fromEntries(batch.map((t, j) => [`t${offset + j}`, t]));
      await jmap(["urn:ietf:params:jmap:tasks"], [["Task/set", { accountId: OWNER, create }, "s"]]);
    });
  }
});

test("drive: one big flat folder and a tree", async () => {
  const flat = Array.from({ length: DRIVE_FILES }, (_, i) => {
    const ext = pick(["txt", "md", "csv", "json"]);
    return [`users/${OWNER}/Spike Big Folder/file-${String(i).padStart(4, "0")}-${pick(WORDS)}.${ext}`, ext] as const;
  });
  const tree = Array.from({ length: 30 * 20 }, (_, i) => [
    `users/${OWNER}/Spike Tree/folder-${pad(Math.floor(i / 20))}/item-${pad(i % 20)}.txt`,
    "txt",
  ] as const);
  const types: Record<string, string> = { txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json" };
  await mkdirs([...flat, ...tree].map(([p]) => p));
  await parallel([...flat, ...tree], 6, async ([p, ext]) => {
    await putDriveFile(p, `${paragraph(2)}\n`, types[ext]!);
  });
});

test("docs: long documents", async () => {
  await mkdirs([`users/${OWNER}/Spike Docs/Many/x`]);
  const sizes = [["Spike long 30k words", 1500], ["Spike medium 8k words", 400], ["Spike short", 20]] as const;
  for (const [title, paras] of sizes) {
    const blocks: string[] = [`# ${title}`];
    for (let i = 0; i < paras; i += 1) {
      if (i % 25 === 0) blocks.push(`## Section ${i / 25 + 1}`);
      if (i % 40 === 7) blocks.push(Array.from({ length: 5 }, () => `- ${sentence(6)}`).join("\n"));
      blocks.push(paragraph(1 + Math.floor(rnd() * 2)));
    }
    await putDriveFile(`users/${OWNER}/Spike Docs/${title}.md`, blocks.join("\n\n") + "\n", "text/markdown");
  }
  // A folder with many docs for the Docs home list.
  await parallel(Array.from({ length: 150 }, (_, i) => i), 6, async (i) => {
    await putDriveFile(`users/${OWNER}/Spike Docs/Many/doc-${String(i).padStart(3, "0")}.md`, `# Doc ${i}\n\n${paragraph(5)}\n`, "text/markdown");
  });
});

test("sheets: big sheets", async () => {
  await mkdirs([`users/${OWNER}/Spike Sheets/x`]);
  for (const [name, rows, colsN] of [["Spike big 5000x20", 5000, 20], ["Spike mid 1000x10", 1000, 10]] as const) {
    const columns = Array.from({ length: colsN }, (_, c) => ({ ref: `col${c + 1}`, type: c % 3 === 1 ? "number" : undefined }));
    const data = Array.from({ length: rows }, (_, r) =>
      columns.map((_, c) => (c % 3 === 1 ? String(Math.round(rnd() * 100000) / 100) : `${pick(WORDS)} ${r}`)),
    );
    await putDriveFile(`users/${OWNER}/Spike Sheets/${name}.ycsv`, ycsv("Sheet1", columns, data), "text/plain; charset=utf-8");
  }
});

test("chat: busy team channels and a DM", async () => {
  const existing = ((await api(OWNER, "GET", "/chat/channels")).json as { items?: { id: string; name: string }[] } | { id: string; name: string }[]);
  const list = Array.isArray(existing) ? existing : ((existing as { list?: { id: string; name: string }[] }).list ?? []);
  const mk = async (name: string) => {
    const hit = list.find((c) => c.name === name);
    if (hit) return hit.id;
    const res = await api(OWNER, "POST", "/chat/channels", { name, kind: "channel", groupSlug: "team" });
    if (res.status >= 300) throw new Error(`channel ${res.status} ${JSON.stringify(res.json)}`);
    return (res.json as { id: string }).id;
  };
  await api(OWNER, "PUT", `/teams/team/admins/${OWNER}`);
  const general = await mk("spike-general");
  const random = await mk("spike-random");
  const dmRes = await api(OWNER, "POST", "/chat/dms", { username: TEAMMATE });
  const dm = (dmRes.json as { id?: string })?.id;
  const plan: [string, number][] = [[general, CHAT], [random, Math.round(CHAT / 2)]];
  if (dm) plan.push([dm, Math.round(CHAT / 6)]);
  for (const [channel, count] of plan) {
    await parallel(Array.from({ length: count }, (_, i) => i), 4, async (i) => {
      const user = i % 3 === 0 ? TEAMMATE : OWNER;
      const body = i % 10 === 0 ? `${paragraph(3)}\n\n${paragraph(2)}` : sentence(5 + (i % 12));
      const res = await api(user, "POST", `/chat/channels/${encodeURIComponent(channel)}/messages`, { id: ulid(), body });
      if (res.status >= 300) throw new Error(`message ${res.status} ${JSON.stringify(res.json).slice(0, 200)}`);
    });
  }
  console.log(`[seed] chat channels general=${general} random=${random} dm=${dm ?? "none"} (dm status ${dmRes.status})`);
});
