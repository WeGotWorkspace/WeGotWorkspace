// usage: node convert-ts.mjs in.vcf out.ndjson [--hand]  — the client port (ical.js tokenizer unless --hand).
import { readFileSync, writeFileSync } from "node:fs";
import {
  setTokenizer,
  splitVcards,
} from "../../packages/apps/src/lib/contacts-import/vcard-text";
import {
  loadIcal,
  parseVCardIcal,
  parseVCardIcalLines,
  icalStats,
} from "../../packages/apps/src/lib/contacts-import/vcard-ical";
import { vcardToJsContact } from "../../packages/apps/src/lib/contacts-import/vcard-to-jscontact";
const hand = process.argv.includes("--hand");
if (!hand) {
  await loadIcal();
  setTokenizer(
    process.argv.includes("--lines") ? parseVCardIcalLines : parseVCardIcal,
  );
}
const input = readFileSync(process.argv[2], "utf8");
const t = performance.now();
const blocks = splitVcards(input);
const lines: string[] = [];
let err = 0;
const rss0 = process.memoryUsage().rss;
for (const b of blocks) {
  try {
    lines.push(JSON.stringify(vcardToJsContact(b)));
  } catch (e) {
    err++;
    lines.push(JSON.stringify({ __error: String((e as Error).message) }));
  }
}
writeFileSync(process.argv[3], lines.join("\n") + "\n");
const m = process.memoryUsage();
console.error(
  `ts(${hand ? "hand" : process.argv.includes("--lines") ? "ical-lines" : "ical-full"}): ${blocks.length} cards, ${err} errors, ${((performance.now() - t) / 1000).toFixed(2)}s, heapUsed ${(m.heapUsed / 1e6).toFixed(0)}MB rss+${((m.rss - rss0) / 1e6).toFixed(0)}MB ${hand ? "" : JSON.stringify(icalStats)}`,
);
