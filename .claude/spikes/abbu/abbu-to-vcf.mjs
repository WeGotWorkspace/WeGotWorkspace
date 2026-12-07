// Spike: Apple Contacts archive (.abbu) source database -> vCard 3.0
// usage: node abbu-to-vcf.mjs <AddressBook-v22.abcddb> > out.vcf
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";

const src = process.argv[2];
// WAL gotcha: copy main + -wal (+ -shm) together so SQLite replays the WAL.
const work = mkdtempSync(join(tmpdir(), "abbu-"));
for (const ext of ["", "-wal", "-shm"]) {
  if (existsSync(src + ext)) copyFileSync(src + ext, join(work, basename(src) + ext));
}
const db = new DatabaseSync(join(work, basename(src)));
const all = (sql, ...p) => db.prepare(sql).all(...p);

const APPLE_EPOCH = Date.UTC(2001, 0, 1);
const isoDate = (s) => new Date(APPLE_EPOCH + s * 1000).toISOString().slice(0, 10);
const esc = (v) => String(v).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
const label = (l) => {
  if (!l) return "";
  const m = /^_\$!<(.+)>!\$_$/.exec(l);
  return m ? m[1] : l; // built-in label vs custom label
};
const typeOf = (l, map) => map[label(l)] ?? null;
const fold = (line) => {
  const out = [];
  let rest = line;
  while (rest.length > 75) { out.push(rest.slice(0, 75)); rest = " " + rest.slice(75); }
  out.push(rest);
  return out.join("\r\n");
};

const children = {};
for (const t of ["EMAILADDRESS", "PHONENUMBER", "POSTALADDRESS", "URLADDRESS", "RELATEDNAME", "SOCIALPROFILE", "MESSAGINGADDRESS", "CONTACTDATE"]) {
  children[t] = Map.groupBy(all(`select * from ZABCD${t} order by ZORDERINGINDEX`), (r) => r.ZOWNER);
}
const notes = new Map(all("select ZCONTACT, ZTEXT from ZABCDNOTE").map((r) => [r.ZCONTACT, r.ZTEXT]));
const groupName = new Map(all("select Z_PK, ZNAME from ZABCDRECORD where Z_ENT=19").map((r) => [r.Z_PK, r.ZNAME]));
const memberships = Map.groupBy(all("select Z_22CONTACTS c, Z_19PARENTGROUPS1 g from Z_22PARENTGROUPS"), (r) => r.c);

const stats = { cards: 0, noName: 0, photos: 0, externalPhotos: 0, categories: 0 };
const cards = all("select * from ZABCDRECORD where Z_ENT=22");
for (const c of cards) {
  const L = ["BEGIN:VCARD", "VERSION:3.0"];
  const uid = String(c.ZUNIQUEID ?? "").replace(/:ABPerson$/, "");
  L.push(`UID:${uid}`);
  const n = [c.ZLASTNAME, c.ZFIRSTNAME, c.ZMIDDLENAME, c.ZTITLE, c.ZSUFFIX].map((x) => (x ? esc(x) : ""));
  L.push(`N:${n.join(";")}`);
  const fn = [c.ZFIRSTNAME, c.ZMIDDLENAME, c.ZLASTNAME].filter(Boolean).join(" ") || c.ZORGANIZATION || "";
  if (!fn) stats.noName++;
  L.push(`FN:${esc(fn)}`);
  if (c.ZNICKNAME) L.push(`NICKNAME:${esc(c.ZNICKNAME)}`);
  if (c.ZORGANIZATION || c.ZDEPARTMENT) L.push(`ORG:${[c.ZORGANIZATION, c.ZDEPARTMENT].filter(Boolean).map(esc).join(";")}`);
  if (c.ZJOBTITLE) L.push(`TITLE:${esc(c.ZJOBTITLE)}`);
  if (c.ZBIRTHDAY != null) L.push(`BDAY:${isoDate(c.ZBIRTHDAY)}`); // TODO year-less birthdays (ZBIRTHDAYYEARLESS) -> --MMDD
  const T = { Home: "HOME", Work: "WORK", Mobile: "CELL", WorkFAX: "WORK,FAX", HomeFAX: "HOME,FAX", Other: "OTHER", iPhone: "CELL,IPHONE", Main: "PREF", Pager: "PAGER" };
  const emit = (prop, value, l, map, group) => {
    const t = typeOf(l, map);
    const custom = !t && label(l) ? label(l) : null;
    const pre = group && custom ? `${group}.` : "";
    const params = t ? `;TYPE=${t}` : "";
    L.push(`${pre}${prop}${params}:${value}`);
    if (group && custom) L.push(`${group}.X-ABLabel:${esc(custom)}`);
  };
  let g = 0;
  for (const r of children.EMAILADDRESS.get(c.Z_PK) ?? []) emit("EMAIL", r.ZADDRESS, r.ZLABEL, T, `item${++g}`);
  for (const r of children.PHONENUMBER.get(c.Z_PK) ?? []) emit("TEL", r.ZFULLNUMBER, r.ZLABEL, T, `item${++g}`);
  for (const r of children.URLADDRESS.get(c.Z_PK) ?? []) emit("URL", r.ZURL, r.ZLABEL, T, `item${++g}`);
  for (const r of children.POSTALADDRESS.get(c.Z_PK) ?? []) {
    const adr = ["", "", r.ZSTREET, r.ZCITY, r.ZSTATE, r.ZZIPCODE, r.ZCOUNTRYNAME].map((x) => (x ? esc(x).replace(/\\n/g, " ") : ""));
    emit("ADR", adr.join(";"), r.ZLABEL, T, `item${++g}`);
  }
  for (const r of children.RELATEDNAME.get(c.Z_PK) ?? []) { // no standard property in 3.0 -> X-ABRELATEDNAMES
    L.push(`item${++g}.X-ABRELATEDNAMES:${esc(r.ZNAME)}`);
    L.push(`item${g}.X-ABLabel:${esc(label(r.ZLABEL))}`);
  }
  for (const r of children.SOCIALPROFILE.get(c.Z_PK) ?? []) {
    const v = r.ZURLSTRING || r.ZUSERNAME;
    if (v) L.push(`X-SOCIALPROFILE;TYPE=${esc(r.ZSERVICENAME ?? "other")}:${esc(v)}`);
  }
  const note = notes.get(c.Z_PK);
  if (note) L.push(`NOTE:${esc(note)}`);
  if (c.ZIMAGEDATA) {
    const b = Buffer.from(c.ZIMAGEDATA);
    if (b[0] === 0x01) { L.push(`PHOTO;ENCODING=b;TYPE=JPEG:${b.subarray(1).toString("base64")}`); stats.photos++; }
    else { stats.externalPhotos++; } // 0x02 + UUID -> .AddressBook-v22_SUPPORT/_EXTERNAL_DATA/<uuid>
  }
  L.push("END:VCARD");
  process.stdout.write(L.map(fold).join("\r\n") + "\r\n");
  stats.cards++;
}
// Groups -> KIND:group cards (RFC 6350 / WGW group cards), written AFTER the contacts.
// Skip groups that contain every contact (iCloud's catch-all "card" group).
const uidOf = new Map(cards.map((c) => [c.Z_PK, String(c.ZUNIQUEID ?? "").replace(/:ABPerson$/, "")]));
const members = Map.groupBy(all("select Z_22CONTACTS c, Z_19PARENTGROUPS1 g from Z_22PARENTGROUPS"), (r) => r.g);
stats.groups = 0; stats.groupsSkippedAll = 0;
for (const [gpk, name] of groupName) {
  const ms = (members.get(gpk) ?? []).map((r) => uidOf.get(r.c)).filter(Boolean);
  if (ms.length === 0) continue;
  if (ms.length >= cards.length) { stats.groupsSkippedAll++; continue; }
  const gid = all("select ZUNIQUEID u from ZABCDRECORD where Z_PK=?", gpk)[0].u.replace(/:ABGroup$/, "");
  const L = ["BEGIN:VCARD", "VERSION:3.0", `UID:${gid}`, "X-ADDRESSBOOKSERVER-KIND:group", `FN:${esc(name)}`, `N:${esc(name)};;;;`, ...ms.map((u) => `X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:${u}`), "END:VCARD"];
  process.stdout.write(L.map(fold).join("\r\n") + "\r\n");
  stats.groups++;
}
console.error(JSON.stringify(stats));
