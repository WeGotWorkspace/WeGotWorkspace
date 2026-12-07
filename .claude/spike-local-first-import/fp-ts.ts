// usage: node fp-ts.mjs cases.txt [--hand] — TS property fingerprints for "version|line|NAME" rows.
import { readFileSync } from "node:fs";
import {
  setTokenizer,
  parseVCard,
} from "../../packages/apps/src/lib/contacts-import/vcard-text";
import {
  loadIcal,
  parseVCardIcal,
  parseVCardIcalLines,
} from "../../packages/apps/src/lib/contacts-import/vcard-ical";
import { fingerprint } from "../../packages/apps/src/lib/contacts-import/vcard-to-jscontact";
if (!process.argv.includes("--hand")) {
  await loadIcal();
  setTokenizer(
    process.argv.includes("--lines") ? parseVCardIcalLines : parseVCardIcal,
  );
}
for (const row of readFileSync(process.argv[2], "utf8").trim().split("\n")) {
  const [v, l, n] = row.split("|");
  const props = parseVCard(`BEGIN:VCARD\nVERSION:${v}\nFN:A\n${l}\nEND:VCARD`);
  console.log(fingerprint(props.find((p) => p.name === n)!));
}
