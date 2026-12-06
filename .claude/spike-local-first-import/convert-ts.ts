// usage: vite-node convert-ts.ts in.vcf out.ndjson — the client port.
import { readFileSync, writeFileSync } from "node:fs";
import { splitVcards } from "../../packages/apps/src/lib/contacts-import/vcard-text";
import { vcardToJsContact } from "../../packages/apps/src/lib/contacts-import/vcard-to-jscontact";
const input = readFileSync(process.argv[2], "utf8");
const t = performance.now();
const blocks = splitVcards(input);
const lines: string[] = [];
let err = 0;
for (const b of blocks) {
  try { lines.push(JSON.stringify(vcardToJsContact(b))); }
  catch (e) { err++; lines.push(JSON.stringify({ __error: String((e as Error).message) })); }
}
writeFileSync(process.argv[3], lines.join("\n") + "\n");
console.error(`ts: ${blocks.length} cards, ${err} errors, ${((performance.now() - t) / 1000).toFixed(2)}s`);
