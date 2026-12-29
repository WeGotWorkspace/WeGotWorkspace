// Spike only: prints the Markdown tables RESULTS.md quotes, from results/*.json.
//   node spike/docs-book-scale/make-tables.mjs [resultsDir]
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] ?? path.join(import.meta.dirname, "results");
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")); } catch { return null; } };
const files = fs.readdirSync(DIR);
const sizes = (prefix) => files.filter((f) => f.startsWith(prefix)).map((f) => +f.slice(prefix.length).replace(".json", "")).filter(Boolean).sort((a, b) => a - b);
const s = (ms) => (ms == null ? "–" : ms >= 10_000 ? `${(ms / 1000).toFixed(0)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const kb = (b) => (b == null ? "–" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const out = [];

// Growth: one row per size, the clean run where there is one (background sync off), else the shipped one.
{
  const bySize = new Map();
  for (const r of [...sizes("single-timing-").map((p) => read(`single-timing-${p}.json`)), read("bodysync-on-single-timing-100.json")].filter(Boolean)) {
    const have = bySize.get(r.pages);
    if (!have || (have.bodySync && !r.bodySync)) bySize.set(r.pages, r);
  }
  const rows = [...bySize.values()].sort((a, b) => a.pages - b.pages);
  const mid = (r) => (r.typing ?? []).find((t) => t.where === "middle") ?? r.typing?.[0];
  const saveOf = (r) => (r.allSaves ?? r.savesWhileTyping?.saves ?? []).at(-1);
  const growth = ["### Growth by size\n",
    table(["Pages", "Markdown", "One `getMarkdown()`", "Key until on screen (p50)", "Long-task time per key", "Cold open: editable", "Warm open: editable", "Cold open: pages done", "Save request"],
      rows.map((r) => [r.bodySync ? `${r.pages} ¹` : r.pages, kb(r.serialize?.markdownChars), s(Math.min(...(r.serialize?.getMarkdownMs ?? [NaN]))), s(mid(r)?.p50), s(mid(r)?.longTaskMs / Math.max(1, mid(r)?.keys ?? 1)), s(r.cold?.editableMs), s(r.warm?.editableMs), s(r.cold?.pagesDoneMs), kb(saveOf(r)?.bytes)])),
    "\n¹ Background offline sync of the other books was on (as shipped); the other rows ran with it off.\n",
    "```mermaid\nxychart-beta\n  title \"Key until on screen, p50 (seconds)\"\n  x-axis \"Pages\" [" + rows.map((r) => r.pages).join(", ") + "]\n  y-axis \"Seconds\"\n  line [" + rows.map((r) => ((mid(r)?.p50 ?? 0) / 1000).toFixed(2)).join(", ") + "]\n```\n",
    "```mermaid\nxychart-beta\n  title \"One whole-document serialisation in Chrome (seconds)\"\n  x-axis \"Pages\" [" + rows.map((r) => r.pages).join(", ") + "]\n  y-axis \"Seconds\"\n  line [" + rows.map((r) => (Math.min(...(r.serialize?.getMarkdownMs ?? [0])) / 1000).toFixed(2)).join(", ") + "]\n```\n"].join("\n");
  console.log(growth);
  console.log("<!-- split -->");
}

const seeds = files.filter((f) => /^seed-[\d-]+\.json$/.test(f)).flatMap((f) => read(f).books).sort((a, b) => a.pages - b.pages);
if (seeds.length) {
  out.push("\n### Seeded books (master copies)\n");
  out.push(table(["Pages", "Words", "Chapters", "Figures", "Links", "Comment threads", "Markdown", "First open (import) until saved", "First save request", "Stored Yjs sidecar"],
    seeds.map((b) => [b.pages, b.words.toLocaleString("en"), b.chapters, b.figures, b.links, b.comments, kb(b.markdownBytes), s(b.firstOpenMs), kb(b.savePutBytes), kb(b.sidecarBytes)])));
}

const bench = read("bench-jsdom.json");
if (bench) {
  out.push("### Library costs (jsdom, `bench/`)\n");
  out.push(table(["Pages", "Markdown", "Yjs state", "Parse MD", "Serialize MD", "Seed Y.Doc from MD", "Y encode", "Y load", "Re-read Y.Doc to MD (per save)", "Save body (per save)"],
    bench.map((r) => [r.pages, kb(r.markdownBytes), kb(r.yjsBytes), s(r.parseMs), s(r.serializeMs), s(r.seedMs), s(r.encodeMs), s(r.loadMs), s(r.readYMs), s(r.saveBodyMs)])));
}

const patch = read("bench-serializer-patch.json");
if (patch) {
  out.push("\n### Experiment: patch the two hot serializer functions (jsdom)\n");
  out.push(table(["Pages", "Serialize as shipped", "With atBlank + trimInline patched", "Same bytes", "After one key: shipped / patched"],
    patch.map((r) => [r.pages, s(r.beforeMs), s(r.afterMs), r.sameBytes && r.sameBytesAfterKey ? "yes" : "NO", `${s(r.beforeKeyMs)} / ${s(r.afterKeyMs)}`])));
}

const counts = sizes("count-serialize-").map((p) => read(`count-serialize-${p}.json`));
for (const c of counts) {
  out.push(`\n### Whole-document Markdown serialisations, ${c.pages} pages (real app)\n`);
  const rows = [];
  for (const [phase, label] of [["idleAfterOpen20s", "First 20 s after editable, no input"], ["caretMoveOnly", "Move the caret once"], ["typing", `Type ${c.keys} keys`]]) {
    for (const [by, n] of Object.entries(c[phase].by ?? {})) rows.push([label, n, `\`${by}\``]);
  }
  out.push(table(["When", "Count", "Caller chain"], rows));
  out.push(`\nPer key: ${c.perKey} whole-document serialisations.\n`);
}

const timing = [...sizes("single-timing-").map((p) => read(`single-timing-${p}.json`)), read("bodysync-on-single-timing-100.json")]
  .filter(Boolean).sort((a, b) => a.pages - b.pages || a.bodySync - b.bodySync)
  // ¹ = background offline sync of the other books in the folder was on (as shipped).
  .map((r) => ({ ...r, pages: r.bodySync ? `${r.pages} ¹` : r.pages }));
if (timing.length) {
  out.push("\n¹ Background offline sync was on, as shipped: the client also read the other books in the folder. Rows without ¹ ran with it off (`SPIKE_BODY_SYNC=0`).\n");
  out.push("\n### Open (real app)\n");
  out.push(table(["Pages", "Import open: editable", "Import: pages done", "Cold: text/editable", "Cold: pages done", "Warm: editable", "Warm: pages done", "Pages drawn", "Long tasks while opening (cold)", "Longest task", "Heap after open"],
    timing.map((r) => [r.pages, s(r.importOpen?.editableMs), s(r.importOpen?.pagesDoneMs), s(r.cold?.editableMs), s(r.cold?.pagesDoneMs), s(r.warm?.editableMs), s(r.warm?.pagesDoneMs), r.cold?.pages, s(r.cold?.longTaskMs), s(r.cold?.maxLongTaskMs), `${r.heapAfterOpenMb} MB`])));
  out.push("\n### Typing (real app, ~9 keys a second)\n");
  out.push(table(["Pages", "Where", "Keys", "p50", "p95", "Long-task time per key", "Saves while typing"],
    timing.flatMap((r) => (r.typing ?? []).map((t, i) => [r.pages, t.where, t.keys, s(t.p50), s(t.p95), s(t.longTaskMs / Math.max(1, t.keys)), i === 0 ? r.savesWhileTyping?.saves?.length : ""]))));
  out.push("\n### Other actions (real app; time until the next paint)\n");
  const v = (x) => (x?.timedOut ? "> limit" : x?.error ? "error" : s(x?.ms));
  out.push(table(["Pages", "getMarkdown()", "Scroll 80 wheel steps: p95 frame", "Jump to end", "Outline jump", "Replace all (`lantern`)", "Select all", "Copy", "Paste 20 pages", "Undo", "Redo", "Version history: open", "Preview", "Restore", "Heap after edits"],
    timing.map((r) => [r.pages, s(Math.min(...(r.serialize?.getMarkdownMs ?? [NaN]))), s(r.scroll?.wheel80?.p95FrameMs), v(r.scroll?.jumpToEnd), v(r.outlineJump), `${v(r.replaceAll?.replace)} (${r.replaceAll?.hits ?? "–"} hits)`, v(r.selectAllCopy?.select), v(r.selectAllCopy?.copy), v(r.pasteChapter), v(r.undoRedo?.undo), v(r.undoRedo?.redo), v(r.versionHistory?.open), v(r.versionHistory?.preview), v(r.versionHistory?.restore), r.heapAfterEditsMb ? `${r.heapAfterEditsMb} MB` : "–"])));
  out.push("\n### Saves (real app)\n");
  out.push(table(["Pages", "Saves", "Request size (Markdown + Yjs)", "Markdown part", "Yjs part", "Client round trip", "Server time (PHP)", "Status"],
    timing.map((r) => {
      const sv = r.allSaves ?? r.savesWhileTyping?.saves ?? [];
      const last = sv.at(-1) ?? {};
      const php = r.savesWhileTyping?.serverMs ?? [];
      return [r.pages, sv.length, kb(last.bytes), kb(last.documentLen), kb(last.yjsLen), s(sv.reduce((a, x) => a + x.ms, 0) / Math.max(1, sv.length)), php.length ? s(php.reduce((a, x) => a + x, 0) / php.length) : "–", [...new Set(sv.map((x) => x.status))].join(",")];
    })));
}

const prof = sizes("single-profile-").map((p) => read(`single-profile-${p}.json`));
for (const r of prof) {
  out.push(`\n### CPU profile, ${r.pages} pages (self time by source)\n`);
  const cols = [["Import open", r.importOpen?.cpu], ["Cold open", r.cold?.cpu], ["Warm open", r.warm?.cpu], ["Typing (middle)", r.typing?.[1]?.cpu]].filter(([, c]) => c);
  for (const [name, cpu] of cols) {
    out.push(`**${name}** (busy ${s(cpu.busyMs)}): ` + cpu.bySource.slice(0, 10).map(([k, v]) => `${k} ${s(v)}`).join(", ") + "\n");
    out.push("Top functions: " + cpu.byFunction.slice(0, 8).map(([k, v]) => `\`${k}\` ${s(v)}`).join(", ") + "\n");
  }
}

const renders = sizes("single-renders-").map((p) => read(`single-renders-${p}.json`));
if (renders.length) {
  out.push("\n### Component renders per key\n");
  out.push(table(["Pages", "Where", "Renders per key", "Commits per key", "Top components (renders over the burst)"],
    renders.flatMap((r) => (r.typing ?? []).map((t) => [r.pages, t.where, t.rendersPerKey, t.commitsPerKey, (t.topRendered ?? []).slice(0, 6).map(([n, c]) => `${n} ${c}`).join(", ")]))));
}

const soak = sizes("soak-").map((p) => read(`soak-${p}.json`));
if (soak.length) {
  out.push("\n### Memory over 10 minutes of editing\n");
  out.push(table(["Pages", "Keys typed", "Saves", "Uploaded", "Heap at start", "Heap after 10 min", "DOM nodes start → end"],
    soak.map((r) => [r.pages, r.keys, r.saves, `${r.savedMb} MB`, `${r.samples[0].heapMb} MB`, `${r.samples.at(-1).heapMb} MB`, `${r.samples[0].domNodes} → ${r.samples.at(-1).domNodes}`])));
}

const remote = sizes("remote-cost-").map((p) => read(`remote-cost-${p}.json`));
if (remote.length) {
  out.push("\n### Remote edit cost (two people, one types, one watches; real app, no contention)\n");
  out.push(table(["Pages", "Keys typed", "Typist: main-thread work per key", "Watcher: work per remote key", "Watcher: whole-document serialisations per remote key"],
    remote.map((r) => [r.pages, r.keysTypedByA, s(r.typist.busyMsPerKey), s(r.watcher.busyMsPerKeyOfA), (r.watcher.wholeDocSerialisations / r.keysTypedByA).toFixed(1)])));
}

const collab = files.filter((f) => /^collab-\d+-\d+\.json$/.test(f)).map(read).sort((a, b) => a.pages - b.pages || a.peers - b.peers);
for (const r of collab) {
  out.push(`\n### ${r.peers} collaborators, ${r.pages} pages\n`);
  out.push(table(["Peer", "Join: editable", "Keys", "Key p50", "Key p95", "Remote edit seen p50", "p95", "CPU share", "Heap before → after typing"],
    (r.perPeer ?? []).map((p) => [p.user, s(p.joinEditableMs), p.keys, s(p.keyP50), s(p.keyP95), s(p.remoteP50), s(p.remoteP95), p.cpuShare, `${p.heapBeforeMb} → ${p.heapAfterMb} MB`])));
  if (r.lateJoin) out.push(`\nLate join into the busy room: editable after ${s(r.lateJoin.editableMs)}, heap ${r.lateJoin.heapMb} MB.\n`);
  if (r.requests) out.push("\n" + table(["Phase", "Requests / min / person", "Saves (PUT) / min", "of which 412", "PHP s / min", "Bytes up / min"], r.requests.map((q) => [q.phase, q.perPersonPerMin, q.putsPerMin, q.put412PerMin, q.phpSPerMin, kb(q.putBytesPerMin)])));
}

console.log(out.join("\n"));
