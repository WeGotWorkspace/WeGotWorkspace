// Spike only. PHP requests per active person per hour in one Docs room, today and
// with each part of the design. Every input is either measured (file named) or an
// assumption (marked ASSUME). Prints a markdown table.
//   node harness/estimate.mjs
import fs from "node:fs";
import path from "node:path";

const R = path.join(import.meta.dirname, "..", "results");
const read = (f) => JSON.parse(fs.readFileSync(path.join(R, f), "utf8"));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };

// Join cost of the docs room per newcomer, all peers together (question 3, 20 s window).
// Clean runs only (no drop, introducer stays). A .log holds one JSON row per line.
const rowsOf = (f) => f.endsWith(".log")
  ? fs.readFileSync(path.join(R, f), "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l))
  : read(f).rows;
const relayRows = ["relay-5-10.log", "relay-10.json", "relay-20.log", "relay-20b.json"].flatMap(rowsOf);
const joinCost = (n, mode) => median(relayRows.filter((r) => r.n === n && r.mode === mode).map((r) => r.php.total));
// Per browser on every app open: presence room and document load (question 1, join window).
const baseline = (n) => read(`baseline/summary-${n}.json`);
const perOpen = (n) => {
  const j = baseline(n).phases.join, m = j.seconds / 60;
  return { presence: (j.perMin.presence * m) / n, docLoad: ((j.perMin["doc-read"] + j.perMin.other + j.perMin.jmap + j.perMin["room-configuration"]) * m) / n };
};
// JMAP follow-ups per successful save, per other peer (question 1, one-typist phase).
const followUpPerSavePerPeer = (n) => {
  const p = baseline(n).phases.type1.perMin;
  return p.jmap / p.save / (n - 1);
};

const ASSUME = {
  pushPerHour: 15 * 60, // push read every 3 s active, 6 s idle (docs/realtime-capacity.md): about 15/min averaged
  opensPerHour: 1, // each person opens the document once an hour
  roomTypingMinutes: 30, // minutes per hour in which somebody types
  typistsWhenTyping: { 5: 1, 20: 3 }, // people typing at the same moment while somebody types
};
// Save rates while somebody types, whole room, per minute (question 2 harness; today's PUT includes 412s).
const sav = read("saver-scenarios.json").volume;
const saves = (n, policy) => {
  const k = ASSUME.typistsWhenTyping[n];
  const v = sav[`${n}p-${k}typist`][policy];
  const put = v.put.mean, get = v.get.mean, ok = v.put200 ? v.put200.mean : put - v.put412.mean;
  return { requests: put + get, landed: ok };
};

function row(n, { relay, policy, noFollowUps = false }) {
  const s = saves(n, policy);
  const typing = ASSUME.roomTypingMinutes;
  const saveReq = s.requests * typing;
  const followUps = noFollowUps ? 0 : s.landed * typing * followUpPerSavePerPeer(n) * (n - 1);
  const join = joinCost(n, relay ? "relay" : "php");
  const o = perOpen(n);
  const roomPerHour = saveReq + followUps + ASSUME.opensPerHour * n * (o.presence + o.docLoad) + ASSUME.opensPerHour * n * join;
  const perPerson = roomPerHour / n + ASSUME.pushPerHour;
  const parts = {
    push: ASSUME.pushPerHour, open: ASSUME.opensPerHour * (o.presence + o.docLoad),
    signaling: (ASSUME.opensPerHour * n * join) / n, saves: saveReq / n, followUps: followUps / n,
  };
  return { perPerson, parts };
}

const designs = [
  ["Today", { relay: false, policy: "every-author" }],
  ["C: one saver", { relay: false, policy: "single-saver" }],
  ["C: one saver, slow cadence (5 s / 10 s)", { relay: false, policy: "single-saver-slow" }],
  ["A: relayed signaling", { relay: true, policy: "every-author" }],
  ["A + C slow", { relay: true, policy: "single-saver-slow" }],
  ["Not in the design: no JMAP follow-up for a document held live", { relay: false, policy: "every-author", noFollowUps: true }],
  ["A + C slow + no follow-up", { relay: true, policy: "single-saver-slow", noFollowUps: true }],
];
console.log("| Room | Design | Per person per hour | push | app/doc open | docs signaling | saves | JMAP follow-ups | Change against today | Change without push |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const n of [5, 20]) {
  if (!joinCost(n, "php")) continue;
  const base = row(n, designs[0][1]);
  for (const [name, d] of designs) {
    const r = row(n, d), p = r.parts, f = (x) => Math.round(x);
    const noPush = (x) => x.perPerson - x.parts.push;
    console.log(`| ${n} | ${name} | ${f(r.perPerson)} | ${f(p.push)} | ${f(p.open)} | ${f(p.signaling)} | ${f(p.saves)} | ${f(p.followUps)} | ${Math.round((r.perPerson / base.perPerson - 1) * 100)}% | ${Math.round((noPush(r) / noPush(base) - 1) * 100)}% |`);
  }
}
console.log("\nAssumptions:", JSON.stringify(ASSUME));
