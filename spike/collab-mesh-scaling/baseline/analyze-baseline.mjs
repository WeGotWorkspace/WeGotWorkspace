// Spike only. Reads the PHP request log and a run's phase windows and prints,
// per phase, requests per minute for the whole room by category, and PHP time.
//   node analyze-baseline.mjs <requests.tsv> <phases-N.json> [--json out.json]
import fs from "node:fs";

const [logPath, phasesPath] = process.argv.slice(2);
const jsonOut = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;
const run = JSON.parse(fs.readFileSync(phasesPath, "utf8"));
const users = new Set(run.users);
// Only this run's document room and the Team presence room; other rooms (another harness) are not this room's cost.
const docRoom = `f_${Buffer.from(run.apiPath.slice(1)).toString("base64url")}`;
const rows = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => {
  const [at, ms, status, method, p, browser, user, jmap] = l.split("\t");
  return { at: +at, ms: +ms, status: +status, method, path: p, browser, user, jmap: jmap ?? "-" };
}).filter((r) => users.has(r.user)).filter((r) => {
  const room = r.path.match(/^\/api\/v1\/rooms\/([^/]+)/)?.[1];
  return !room || room === docRoom || room.startsWith("p_");
});

export function category(r) {
  if (/^\/api\/v1\/rooms\/p_/.test(r.path)) return "presence";
  const room = r.path.match(/^\/api\/v1\/rooms\/[^/]+\/(\w+)/)?.[1];
  if (room === "participants") return r.method === "POST" ? "join" : "leave";
  if (room === "events") return r.method === "GET" ? "poll" : "send";
  if (room) return `room-${room}`;
  if (r.path.startsWith("/api/v1/jmap/events/")) return "push";
  if (r.path.startsWith("/api/v1/files/") && r.method === "PUT") return "save";
  if (r.path.startsWith("/api/v1/files/") && r.method === "GET") return "doc-read";
  if (r.path === "/api/v1/jmap" && r.method === "POST") return "jmap";
  return "other";
}

const at = (name) => run.phases.find((p) => p.name === name)?.at;
const windows = [
  ["join", at("join:start"), at("join:meshed")],
  ["rest", at("rest:start") + 10, at("rest:end")],
  ["type1", at("type1:start"), at("type1:end") + 8],
  ["type3", at("type3:start"), at("type3:end") + 8],
  ["rest2", at("rest2:start"), at("rest2:end")],
];
const cats = ["join", "poll", "send", "leave", "save", "doc-read", "jmap", "push", "presence", "room-configuration", "other"];
const out = { peers: run.peers, phases: {} };
for (const [name, from, to] of windows) {
  const inWin = rows.filter((r) => r.at >= from && r.at < to);
  const minutes = (to - from) / 60;
  const by = Object.fromEntries(cats.map((c) => [c, 0]));
  let ms = 0, s4xx = 0;
  const jmapMethods = {}, saveStatus = {}, otherPaths = {};
  for (const r of inWin) {
    if (category(r) === "jmap") jmapMethods[r.jmap] = (jmapMethods[r.jmap] ?? 0) + 1;
    if (category(r) === "save") saveStatus[r.status] = (saveStatus[r.status] ?? 0) + 1;
    if (category(r) === "other") otherPaths[`${r.method} ${r.path}`] = (otherPaths[`${r.method} ${r.path}`] ?? 0) + 1; by[category(r)] = (by[category(r)] ?? 0) + 1; ms += r.ms; if (r.status >= 400) s4xx++; }
  const perMin = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, +(v / minutes).toFixed(1)]));
  const total = inWin.length / minutes;
  const signaling = (by.join + by.poll + by.send + by.leave + (by["room-configuration"] ?? 0)) / minutes;
  out.phases[name] = {
    seconds: +(to - from).toFixed(1), requests: inWin.length,
    perMinRoom: +total.toFixed(1), perMinPerPeer: +(total / run.peers).toFixed(1),
    signalingPerMin: +signaling.toFixed(1), savePerMin: perMin.save, pushPerMin: perMin.push,
    phpMsPerMin: Math.round(ms / minutes), errors4xx5xx: s4xx, perMin, saveStatus, jmapMethods, otherPaths,
  };
}
// When the document room went quiet: the last doc-room poll or send of the join window.
const joinRoomRows = rows.filter((r) => r.at >= at("join:start") && r.at < at("join:meshed") && ["poll", "send"].includes(category(r)));
out.joinQuietAfterAllOpenS = joinRoomRows.length ? +(Math.max(...joinRoomRows.map((r) => r.at)) - at("join:all-open")).toFixed(1) : null;
out.joinRequestsPerPeer = +(rows.filter((r) => r.at >= at("join:start") && r.at < at("join:meshed")).length / run.peers).toFixed(1);
out.dataChannels = { atMeshed: run.dataChannelsOpenAtMeshed, atEnd: run.dataChannelsOpenAtEnd };
console.log(JSON.stringify(out, null, 1));
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2));
