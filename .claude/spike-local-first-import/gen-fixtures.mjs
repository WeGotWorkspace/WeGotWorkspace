// Synthetic vCard fixtures for the local-first import spike. No real data: names are
// made-up syllable combinations, domains are example.test, numbers are fictional.
// usage: node gen-fixtures.mjs <outDir>
import { mkdirSync, writeFileSync } from "node:fs";

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = rng(2388);
const pick = (a) => a[Math.floor(R() * a.length)];
const syl = ["ka", "ro", "mi", "ta", "ven", "lor", "dun", "bel", "sar", "fin", "mer", "ol", "ria", "tu", "an", "ez"];
const word = (n = 2 + Math.floor(R() * 2)) => {
  let s = "";
  for (let i = 0; i < n; i++) s += pick(syl);
  return s[0].toUpperCase() + s.slice(1);
};
const streets = ["Teststraat", "Voorbeeldlaan", "Proefweg", "Demokade"];
const cities = ["Teststad", "Voorbeelddorp", "Proefburg"];
const orgs = ["Example Works", "Demo Co", "Sample Studio", "Test Collective"];
const hex = (n) => Array.from({ length: n }, () => Math.floor(R() * 16).toString(16)).join("");
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
const esc = (s) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
const fold = (line) => {
  if (line.length <= 75) return line;
  let out = line.slice(0, 75);
  for (let i = 75; i < line.length; i += 74) out += "\r\n " + line.slice(i, i + 74);
  return out;
};

function card(i, opts = {}) {
  const v4 = R() < 0.25;
  const given = word();
  const family = word();
  const uid = opts.uid ?? `urn:uuid:${uuid()}`;
  const L = ["BEGIN:VCARD", `VERSION:${v4 ? "4.0" : "3.0"}`];
  L.push(`UID:${uid}`);
  L.push(`FN:${given} ${family}`);
  L.push(`N:${family};${given};;;`);
  L.push(`TEL;TYPE=${pick(["CELL", "HOME,VOICE", "WORK,VOICE", "CELL,pref"])}:+31 6 ${String(10000000 + Math.floor(R() * 89999999))}`);
  L.push(`EMAIL;TYPE=${pick(["INTERNET,HOME", "INTERNET,WORK", "INTERNET,pref"])}:${given.toLowerCase()}.${family.toLowerCase()}${i % 97}@example.test`);
  if (R() < 0.5) {
    L.push(`ADR;TYPE=HOME:;;${pick(streets)} ${1 + Math.floor(R() * 150)};${pick(cities)};;${1000 + Math.floor(R() * 8999)}AB;Nederland`);
  }
  if (R() < 0.2) L.push(`ORG:${esc(pick(orgs))};${pick(["Sales", "Ops", "R&D"])}`, `TITLE:${pick(["Lead", "Engineer", "Owner"])}`);
  if (R() < 0.15) L.push(`NOTE:Synthetic note\\, line one\\nline two ${hex(6)}`);
  if (R() < 0.05) L.push(`CATEGORIES:${pick(["friends", "work", "club"])},${pick(["a", "b"])}`);
  if (R() < 0.04) L.push(`URL:https://${given.toLowerCase()}.example.test/p`);
  if (R() < 0.1) {
    L.push(`item1.EMAIL;TYPE=INTERNET:${given.toLowerCase()}@alt.example.test`, `item1.X-ABLabel:Other`);
  }
  if (R() < 0.02) L.push(`X-CUSTOM-FIELD;X-FLAG=1:value-${hex(4)}`);
  if (R() < 0.03) L.push(`BDAY:19${60 + Math.floor(R() * 40)}0${1 + Math.floor(R() * 9)}1${Math.floor(R() * 9)}`);
  if (opts.photoBytes) {
    const b64 = Buffer.alloc(opts.photoBytes, 7).toString("base64");
    L.push(`PHOTO;ENCODING=b;TYPE=JPEG:${b64}`);
  }
  if (opts.extraProps) for (let k = 0; k < opts.extraProps; k++) L.push(`X-FILL-${k}:v`);
  L.push(`REV:2024${String(1 + Math.floor(R() * 12)).padStart(2, "0")}${String(1 + Math.floor(R() * 28)).padStart(2, "0")}T120000Z`);
  L.push("END:VCARD");
  return L.map(fold).join("\r\n") + "\r\n";
}

const outDir = process.argv[2] ?? "fixtures";
mkdirSync(outDir, { recursive: true });

// --- corpus: 18,875 blocks ---
const N = 18875;
const blocks = [];
const dupSource = [];
for (let i = 0; i < N; i++) {
  if (i === 9000) blocks.push(card(i, { photoBytes: 540_000 })); // too large (#162 limit: 524,288 B)
  else if (i === 9500) blocks.push(card(i, { extraProps: 600 })); // too complex (>512 properties)
  else if (i > 12000 && i < 12020) blocks.push(dupSource[i - 12001]); // 19 in-file duplicates of earlier UIDs
  else {
    const c = card(i);
    if (i > 11000 && i <= 11019) dupSource.push(c);
    blocks.push(c);
  }
}
writeFileSync(`${outDir}/corpus-18875.vcf`, blocks.join(""));

// --- small corpus for browser runs (same shape) ---
writeFileSync(`${outDir}/corpus-1000.vcf`, blocks.slice(0, 1000).join(""));

// --- edge cases for the converter cross-check ---
const E = [];
const e = (...lines) => E.push(["BEGIN:VCARD", ...lines, "END:VCARD"].join("\r\n") + "\r\n");
e("VERSION:3.0", "UID:e-basic", "FN:Jan Jansen", "N:Jansen;Jan;Pieter,Paul;Dr.;Jr");
e("VERSION:4.0", "UID:e-types", "FN:T", "EMAIL;TYPE=work,internet;PREF=1:a@example.test", "EMAIL;TYPE=home:b@example.test", "TEL;TYPE=cell,voice:+1 555 0100", "TEL;TYPE=home,fax:+1 555 0101", "TEL;VALUE=uri;TYPE=work:tel:+15550102", "TEL:+15550103");
e("VERSION:3.0", "UID:e-bare-params", "FN:B", "TEL;HOME;FAX:+1 555 0110", "EMAIL;INTERNET;WORK;pref:x@example.test");
e("VERSION:3.0", "UID:e-adr", "FN:A", "ADR;TYPE=HOME:;;Straat 1\; b;Amsterdam;NH;1011AB;NL", "ADR;TYPE=WORK:PO;Ap 4;Road 2;Town;Reg;99;CC");
e("VERSION:4.0", "UID:e-adr-9554", "FN:A9", "ADR:;;;Town;Reg;99;CC;Room 1;2;3;Bldg;Blk;Sub;Dist;Mark;N;12");
e("VERSION:4.0", "UID:e-adr-label", "FN:AL", "ADR;LABEL=\"Full address\\nline 2\";CC=NL;GEO=\"geo:52.1,4.3\";TZ=Europe/Amsterdam:;;S 1;C;;1;NL");
e("VERSION:3.0", "UID:e-org", "FN:O", "ORG:ACME\\, Inc;Dept\;x;Team", "TITLE:Boss", "ROLE:Head");
e("VERSION:4.0", "UID:e-org-sortas", "FN:OS", "ORG;SORT-AS=\"Acme,Dept\":ACME;Dept");
e("VERSION:3.0", "UID:e-note", "FN:N", "NOTE:line1\\nline2\\, x\; y\\\\ z");
e("VERSION:4.0", "UID:e-note-params", "FN:NP", "NOTE;CREATED=20240101T120000Z;AUTHOR-NAME=Someone:hi");
e("VERSION:3.0", "UID:e-cat", "FN:C", "CATEGORIES:a,b\\,c,,d", "CATEGORIES:e");
e("VERSION:3.0", "UID:e-nick", "FN:Ni", "NICKNAME:Al,Ally\\,Bob", "NICKNAME:Z");
e("VERSION:4.0", "UID:e-url", "FN:U", "URL:https://example.test/a/b?x=1&y=é", "URL;TYPE=work:https://example.test/w");
e("VERSION:3.0", "UID:e-photo", "FN:P", "PHOTO;ENCODING=b;TYPE=JPEG:" + Buffer.from("fakejpegbytes").toString("base64"));
e("VERSION:4.0", "UID:e-photo4", "FN:P4", "PHOTO;MEDIATYPE=image/png:data:image/png;base64,iVBORw0KGgo=");
e("VERSION:3.0", "UID:e-apple", "FN:Ap", "item1.EMAIL;TYPE=INTERNET:x@example.test", "item1.X-ABLabel:_$!<Other>!$_", "item2.TEL:+1 555 0120", "item2.X-ABLabel:Custom label", "item3.ORG:Org X", "item3.TITLE:T X");
e("VERSION:3.0", "UID:e-apple-home", "FN:Ah", "item1.TEL;TYPE=HOME:+1 555 0130", "item1.X-ABLabel:_$!<Home>!$_");
e("VERSION:3.0", "FN:No UID", "EMAIL:nouid@example.test");
e("VERSION:3.0", "UID: urn:uuid:ABCDEF12-0000-4000-8000-000000000001 ", "FN:Spaces");
e("VERSION:4.0", "UID:e-kind", "KIND:group", "FN:Group", "MEMBER:urn:uuid:11111111-2222-4333-8444-555555555555", "MEMBER:11111111-2222-4333-8444-555555555555", "MEMBER:urn:uuid:aaaaaaaa-2222-4333-8444-555555555555");
e("VERSION:3.0", "UID:e-abgroup", "FN:G3", "X-ADDRESSBOOKSERVER-KIND:group", "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:11111111-2222-4333-8444-555555555555");
e("VERSION:3.0", "UID:e-showas", "FN:Co", "X-ABSHOWAS:COMPANY", "ORG:Co");
e("VERSION:3.0", "UID:e-rev", "FN:R", "REV:20240115T093000Z", "PRODID:-//Synthetic//EN");
e("VERSION:4.0", "UID:e-rev-dash", "FN:Rd", "REV:2024-01-15T09:30:00Z", "CREATED:20230101T000000Z");
e("VERSION:3.0", "UID:e-x", "FN:X", "X-CUSTOM;X-P=1:val;with;semis", "X-ABDATE;type=pref:2000-01-01");
e("VERSION:4.0", "UID:e-bday", "FN:Bd", "BDAY:19800101", "ANNIVERSARY:20100505", "GENDER:F", "KEY:https://example.test/key.asc", "IMPP:xmpp:me@example.test", "GEO:geo:1,2", "TZ:Europe/Amsterdam", "LANG;PREF=1:nl", "SOCIALPROFILE;SERVICE-TYPE=Mastodon:https://social.example.test/@me", "RELATED;TYPE=friend:urn:uuid:11111111-2222-4333-8444-555555555555");
e("VERSION:4.0", "UID:e-fn-lang", "FN;LANGUAGE=nl:Nederlands", "FN;LANGUAGE=en:English", "N:Fam;Giv;;;");
e("VERSION:4.0", "UID:e-n-ext", "FN:Ex", "N:Sur;Giv;Mid;Pre;Suf;Sur2;Gen");
e("VERSION:4.0", "UID:e-n-sortas", "FN:Ns", "N;SORT-AS=\"Sur,Giv\":Sur;Giv;;;");
e("VERSION:3.0", "UID:e-unicode", "FN:Zoë Łukasz 日本語", "N:Łukasz;Zoë;;;", "NOTE:emoji 😀 test");
e("VERSION:3.0", "UID:e-fold", "FN:F", "NOTE:" + "x".repeat(200));
e("VERSION:3.0", "UID:e-empty-values", "FN:", "EMAIL:", "TEL:", "N:;;;;");
e("VERSION:3.0", "UID:e-dup-email", "FN:D", "EMAIL:same@example.test", "EMAIL:same@example.test");
e("VERSION:3.0", "UID:e-propid", "FN:Pid", "EMAIL;PROP-ID=abc123:p@example.test");
e("VERSION:3.0", "UID:e-quoted-param", "FN:Q", "TEL;TYPE=\"voice,cell\";X-Q=\"a;b\":+1 555 0140");
writeFileSync(`${outDir}/edge-cases.vcf`, E.join(""));
console.log(JSON.stringify({ corpusBytes: Buffer.byteLength(blocks.join("")), cards: blocks.length, edge: E.length }));
