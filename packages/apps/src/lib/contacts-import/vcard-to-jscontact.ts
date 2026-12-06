/**
 * Spike: client-side vCard -> JSContact Card, ported from the server's
 * `Services/Contacts/Conversion/VCardToJsContactConverter` (the truth). Covers
 * the fields a typical address-book export carries; the rest is listed in the
 * spike report. Anything unported is preserved in `vCardProps` exactly like
 * the server preserves unknown properties.
 */
import { sha256Base64Url, sha256Hex } from "./sha256";
import {
  MAX_VCARD_BYTES,
  MAX_VCARD_PROPERTIES,
  jsonValueOf,
  parseVCard,
  partsOf,
  paramString,
  phpTrim,
  selectProps,
  typeValues,
  valueOf,
  valueTypeOf,
  type VProp,
} from "./vcard-text";

export type JsContactCard = Record<string, unknown>;

/** Why a card could not be converted/imported locally (shown on the card). */
export class VCardLimitError extends Error {
  constructor(
    readonly code: "payload_too_large" | "payload_too_complex" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

// ---------- PHP json_encode flavour, for the property id fingerprint ----------

function phpJsonString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s[i];
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "/") out += "\\/";
    else if (c === 8) out += "\\b";
    else if (c === 9) out += "\\t";
    else if (c === 10) out += "\\n";
    else if (c === 12) out += "\\f";
    else if (c === 13) out += "\\r";
    else if (c < 0x20 || c > 0x7e) out += "\\u" + c.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

function phpJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(phpJson).join(",") + "]";
  if (typeof v === "string") return phpJsonString(v);
  return JSON.stringify(v);
}

function fingerprint(p: VProp): string {
  const names = [...p.params.keys()].filter((n) => n !== "PROP-ID").sort();
  const params =
    names.length === 0
      ? "[]"
      : "{" +
        names
          .map((n) => phpJsonString(n) + ":" + phpJson([...(p.params.get(n) ?? [])].sort()))
          .join(",") +
        "}";
  return `{"params":${params},"value":${phpJson(jsonValueOf(p))},"valueType":${phpJsonString(valueTypeOf(p))}}`;
}

function propertyId(p: VProp, index: number): string {
  const propId = p.params.get("PROP-ID");
  if (propId) return propId.join(",");
  const seed = `${p.name}\0${index}\0${fingerprint(p)}`;
  return "p_" + sha256Base64Url(seed, 18);
}

// ---------- shared field helpers ----------

type Obj = Record<string, unknown>;

function contexts(p: VProp): Record<string, true> | null {
  const out: Record<string, true> = {};
  for (const t of typeValues(p)) {
    const n = t.toLowerCase();
    if (n === "home") out.private = true;
    else if (n === "work") out.work = true;
    else if (n === "billing") out.billing = true;
    else if (n === "delivery") out.delivery = true;
    else if (n === "school") out.school = true;
  }
  return Object.keys(out).length ? out : null;
}

function pref(p: VProp): number | null {
  const v = paramString(p, "PREF");
  if (v !== null) return parseInt(v, 10) || 0;
  const t = p.params.get("TYPE");
  if (t) {
    for (const part of t) if (phpTrim(part).toLowerCase() === "pref") return 1;
  }
  return null;
}

function applyShared(o: Obj, p: VProp): void {
  const c = contexts(p);
  if (c) o.contexts = c;
  const pr = pref(p);
  if (pr !== null) o.pref = pr;
  const label = paramString(p, "LABEL");
  if (label !== null) o.label = label;
}

const TEL_FEATURE: Record<string, string> = {
  cell: "mobile",
  fax: "fax",
  "main-number": "main-number",
  pager: "pager",
  text: "text",
  textphone: "textphone",
  video: "video",
  voice: "voice",
};

function telTypes(p: VProp): string[] {
  return typeValues(p)
    .map((t) => t.toLowerCase())
    .filter((t) => t !== "home" && t !== "work");
}

const N_LEGACY = ["surname", "given", "given2", "title", "credential"];
const N_EXT = [...N_LEGACY, "surname2", "generation"];
const ADR_LEGACY = [
  "postOfficeBox",
  "apartment",
  "name",
  "locality",
  "region",
  "postcode",
  "country",
];
const ADR_9554 = [
  "postOfficeBox",
  "apartment",
  "name",
  "locality",
  "region",
  "postcode",
  "country",
  "room",
  "floor",
  "apartment",
  "building",
  "block",
  "number",
  "name",
  "direction",
  "landmark",
  "subdistrict",
  "district",
];

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map(phpTrim)
    .filter((v) => v !== "");
}

function ucFirstLower(s: string): string {
  return s.toLowerCase();
}

function normalizeUtcDateTime(v: string): string {
  const t = phpTrim(v);
  if (t === "") return t;
  if (t.includes("-") || t.includes(":")) return t.toUpperCase();
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7]}`.toUpperCase();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (d) return `${d[1]}-${d[2]}-${d[3]}`;
  return t.toUpperCase();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stripQuotes(s: string): string {
  return phpTrim(s).replace(/^["']+|["']+$/g, "");
}

export function normalizeMemberUid(input: string): string {
  let uid = phpTrim(input);
  if (uid === "") return "";
  uid = stripQuotes(uid);
  const original = uid;
  while (uid.toLowerCase().startsWith("urn:uuid:")) {
    const rest = stripQuotes(phpTrim(uid.slice(9)));
    if (rest === "") break;
    if (rest.toLowerCase().startsWith("urn:uuid:") || UUID_RE.test(rest)) {
      uid = rest;
      continue;
    }
    return original;
  }
  if (uid === "") return "";
  if (UUID_RE.test(uid)) return "urn:uuid:" + uid.toLowerCase();
  return uid;
}

/** `normalizeContactUidForMatch`: the dedup key (also what the server stores in `cards.uid`). */
export function normalizeContactUidForMatch(uid: string): string {
  const n = normalizeMemberUid(uid);
  if (n.toLowerCase().startsWith("urn:uuid:")) return n.slice(9).toLowerCase();
  return phpTrim(n).toLowerCase();
}

function mediaUri(p: VProp): string {
  if (p.params.has("ENCODING")) {
    const mt = paramString(p, "MEDIATYPE");
    let mime = "application/octet-stream";
    if (mt !== null) mime = mt;
    else {
      const t = paramString(p, "TYPE");
      if (t !== null) {
        const known: Record<string, string> = {
          jpeg: "image/jpeg",
          jpg: "image/jpeg",
          gif: "image/gif",
          png: "image/png",
          webp: "image/webp",
          bmp: "image/bmp",
          tiff: "image/tiff",
          tif: "image/tiff",
          svg: "image/svg+xml",
        };
        mime = known[phpTrim(t).toLowerCase()] ?? "application/octet-stream";
      }
    }
    // Sabre decodes the base64 then re-encodes it: strip whitespace to match.
    return `data:${mime};base64,${p.raw.replace(/\s+/g, "")}`;
  }
  return phpTrim(valueOf(p));
}

// ---------- the converter ----------

const KNOWN = new Set(
  (
    "UID KIND FN N NICKNAME PHOTO EMAIL TEL ADR ORG TITLE ROLE NOTE CATEGORIES MEMBER PRODID CREATED REV " +
    "LANGUAGE LOGO SOUND URL CONTACT-URI LANG IMPP SOCIALPROFILE KEY CALADRURI CALURI FBURL GEO TZ " +
    "GRAMGENDER PRONOUNS BDAY BIRTHPLACE DEATHDATE DEATHPLACE ANNIVERSARY EXPERTISE HOBBY INTEREST " +
    "ORG-DIRECTORY SOURCE RELATED X-ABLABEL"
  ).split(" "),
);
const PRESERVE = new Set(["VERSION", "CLIENTPIDMAP", "GENDER", "XML"]);

/**
 * Properties the server converts to dedicated JSContact fields that this spike
 * does NOT port (they would fall into `vCardProps` here, so they are listed).
 */
export const UNPORTED_KNOWN = [
  "IMPP",
  "SOCIALPROFILE",
  "LANG",
  "KEY",
  "CALADRURI",
  "CALURI",
  "FBURL",
  "GEO",
  "TZ",
  "GRAMGENDER",
  "PRONOUNS",
  "BDAY",
  "BIRTHPLACE",
  "DEATHDATE",
  "DEATHPLACE",
  "ANNIVERSARY",
  "EXPERTISE",
  "HOBBY",
  "INTEREST",
  "ORG-DIRECTORY",
  "SOURCE",
  "RELATED",
  "CONTACT-URI",
];

export function vcardToJsContact(vcard: string): JsContactCard {
  const bytes = vcard.length; // ASCII-dominant; exact UTF-8 size is checked by the caller when near the limit
  if (bytes > MAX_VCARD_BYTES) {
    throw new VCardLimitError("payload_too_large", "vCard exceeds the size limit");
  }
  const props = parseVCard(vcard);
  if (props.length > MAX_VCARD_PROPERTIES) {
    throw new VCardLimitError("payload_too_complex", "vCard has too many properties");
  }

  const groupLabels = new Map<string, string>();
  for (const p of selectProps(props, "X-ABLABEL")) {
    if (p.group) groupLabels.set(p.group, phpTrim(valueOf(p)));
  }
  const orgIdByGroup = new Map<string, string>();

  const card: JsContactCard = { "@type": "Card", version: "1.0" };

  const uidProp = props.find((p) => p.name === "UID");
  card.uid = uidProp ? phpTrim(valueOf(uidProp)) : "urn:uuid:" + uuidFromHash(sha256Hex(vcard));

  const kind = props.find((p) => p.name === "KIND");
  if (kind) card.kind = phpTrim(valueOf(kind)).toLowerCase();
  for (const p of selectProps(props, "X-ADDRESSBOOKSERVER-KIND")) {
    if (phpTrim(valueOf(p)).toLowerCase() === "group") {
      card.kind = "group";
      break;
    }
  }
  for (const p of selectProps(props, "X-ABSHOWAS")) {
    if (phpTrim(valueOf(p)).toUpperCase() === "COMPANY") {
      card.kind = "org";
      break;
    }
  }
  const lang = props.find((p) => p.name === "LANGUAGE");
  if (lang) card.language = phpTrim(valueOf(lang));
  const prod = props.find((p) => p.name === "PRODID");
  if (prod) card.prodId = phpTrim(valueOf(prod));
  const created = props.find((p) => p.name === "CREATED");
  if (created) card.created = normalizeUtcDateTime(valueOf(created));
  const rev = props.find((p) => p.name === "REV");
  if (rev) card.updated = normalizeUtcDateTime(valueOf(rev));

  // name
  {
    const name: Obj = {};
    const fn = props.find((p) => p.name === "FN");
    if (fn && !(paramString(fn, "DERIVED")?.toLowerCase() === "true")) {
      name.full = phpTrim(valueOf(fn));
    }
    const n = props.find((p) => p.name === "N");
    if (n) {
      const parts = partsOf(n);
      const kinds = parts.length >= 7 ? N_EXT : N_LEGACY;
      const components: Obj[] = [];
      kinds.forEach((k, i) => {
        const raw = parts[i] ?? "";
        if (raw === "") return;
        for (const v of splitCsv(raw))
          components.push({ "@type": "NameComponent", kind: k, value: v });
      });
      if (components.length) {
        name.components = components;
        name.isOrdered = false;
      }
      const sortAs = paramString(n, "SORT-AS");
      if (sortAs !== null) {
        const sp = splitCsv(sortAs);
        const s: Obj = {};
        if (sp[0]) s.surname = sp[0];
        if (sp[1]) s.given = sp[1];
        if (Object.keys(s).length) name.sortAs = s;
      }
    }
    if (Object.keys(name).length) {
      name["@type"] = "Name";
      card.name = name;
    }
  }

  const applyGroupLabel = (entry: Obj, p: VProp): void => {
    if (!p.group) return;
    const label = groupLabels.get(p.group);
    if (typeof label === "string" && redundantAbLabel(label, entry)) return;
    entry.vCardParams = { ...((entry.vCardParams as Obj | undefined) ?? {}), group: p.group };
    if (typeof label === "string" && label !== "") entry.label = label;
  };

  const mapOf = (name: string, build: (p: VProp, i: number) => Obj | null, field: string): void => {
    const out: Record<string, Obj> = {};
    selectProps(props, name).forEach((p, i) => {
      const e = build(p, i);
      if (e) out[propertyId(p, i)] = e;
    });
    if (Object.keys(out).length) card[field] = out;
  };

  mapOf(
    "EMAIL",
    (p) => {
      const e: Obj = { "@type": "EmailAddress", address: phpTrim(valueOf(p)) };
      applyShared(e, p);
      applyGroupLabel(e, p);
      return e;
    },
    "emails",
  );

  mapOf(
    "TEL",
    (p) => {
      const e: Obj = { "@type": "Phone", number: phpTrim(valueOf(p)) };
      const features: Record<string, true> = {};
      for (const t of telTypes(p)) if (TEL_FEATURE[t]) features[TEL_FEATURE[t]] = true;
      if (Object.keys(features).length) e.features = features;
      else if (telTypes(p).length === 0) e.features = { voice: true };
      applyShared(e, p);
      applyGroupLabel(e, p);
      return e;
    },
    "phones",
  );

  // addresses: ADR only (GEO/TZ grouping is not ported; see report)
  {
    const out: Record<string, Obj> = {};
    selectProps(props, "ADR").forEach((p, i) => {
      const parts = partsOf(p);
      const rfc9554 = parts.length >= 17;
      const components: Obj[] = [];
      if (rfc9554) {
        const ext = phpTrim(parts[12] ?? "") !== "" || phpTrim(parts[13] ?? "") !== "";
        ADR_9554.forEach((k, idx) => {
          if (ext && idx === 2) return;
          const v = phpTrim(parts[idx] ?? "");
          if (v !== "") components.push({ "@type": "AddressComponent", kind: k, value: v });
        });
      } else {
        ADR_LEGACY.forEach((k, idx) => {
          const v = phpTrim(parts[idx] ?? "");
          if (v !== "") components.push({ "@type": "AddressComponent", kind: k, value: v });
        });
      }
      const e: Obj = { "@type": "Address", components, isOrdered: false };
      const cc = paramString(p, "CC");
      if (cc !== null) e.countryCode = cc;
      const full = paramString(p, "LABEL");
      if (full !== null) e.full = full;
      const geo = paramString(p, "GEO");
      if (geo !== null) e.coordinates = geo;
      const tz = paramString(p, "TZ");
      if (tz !== null) e.timeZone = phpTrim(tz);
      applyShared(e, p);
      if (full !== null && e.label === full) delete e.label;
      applyGroupLabel(e, p);
      out[propertyId(p, 0)] = e;
      void i;
    });
    if (Object.keys(out).length) card.addresses = out;
  }

  // organizations
  {
    const out: Record<string, Obj> = {};
    selectProps(props, "ORG").forEach((p, i) => {
      const parts = partsOf(p);
      const name = phpTrim(parts[0] ?? "");
      const units: Obj[] = [];
      for (let k = 1; k < parts.length; k++) {
        const u = phpTrim(parts[k]);
        if (u !== "") units.push({ "@type": "OrgUnit", name: u });
      }
      const e: Obj = { "@type": "Organization" };
      if (name !== "") e.name = name;
      if (units.length) e.units = units;
      const sa = paramString(p, "SORT-AS");
      if (sa !== null) {
        const sp = splitCsv(sa);
        if (sp[0]) e.sortAs = sp[0];
        for (let k = 1; k < sp.length; k++) {
          if (units[k - 1]) units[k - 1].sortAs = sp[k];
        }
      }
      applyShared(e, p);
      if (p.group) orgIdByGroup.set(p.group, propertyId(p, i));
      out[propertyId(p, i)] = e;
    });
    if (Object.keys(out).length) card.organizations = out;
  }

  mapOf(
    "NOTE",
    (p) => {
      const e: Obj = { "@type": "Note", note: phpTrim(valueOf(p)).replace(/\\,/g, ",") };
      const cr = paramString(p, "CREATED");
      if (cr !== null) e.created = normalizeUtcDateTime(cr);
      const author: Obj = {};
      const an = paramString(p, "AUTHOR-NAME");
      if (an !== null) author.name = an;
      const au = paramString(p, "AUTHOR");
      if (au !== null) author.uri = au;
      if (Object.keys(author).length) {
        author["@type"] = "Author";
        e.author = author;
      }
      return e;
    },
    "notes",
  );

  // media
  {
    const out: Record<string, Obj> = {};
    for (const [vname, kindName] of [
      ["PHOTO", "photo"],
      ["LOGO", "logo"],
      ["SOUND", "sound"],
    ] as const) {
      selectProps(props, vname).forEach((p, i) => {
        const e: Obj = { "@type": "Media", kind: kindName, uri: mediaUri(p) };
        if (vname === "PHOTO") {
          const mt = paramString(p, "MEDIATYPE");
          if (mt !== null) e.mediaType = mt;
        }
        applyShared(e, p);
        out[propertyId(p, i)] = e;
      });
    }
    if (Object.keys(out).length) card.media = out;
  }

  // keywords
  {
    const kw: Record<string, true> = {};
    for (const p of selectProps(props, "CATEGORIES")) {
      for (const part of partsOf(p)) {
        const k = phpTrim(part);
        if (k !== "") kw[k] = true;
      }
    }
    if (Object.keys(kw).length) card.keywords = kw;
  }

  // members
  {
    const members: Record<string, true> = {};
    const seen = new Set<string>();
    for (const name of ["MEMBER", "X-ADDRESSBOOKSERVER-MEMBER", "X-ABGROUPMEMBER"]) {
      for (const p of selectProps(props, name)) {
        const uid = normalizeMemberUid(valueOf(p));
        if (uid === "") continue;
        const key = normalizeContactUidForMatch(uid);
        if (seen.has(key)) continue;
        seen.add(key);
        members[uid] = true;
      }
    }
    if (Object.keys(members).length) {
      card.members = members;
      if (card.kind === undefined) card.kind = "group";
    }
  }

  // nicknames
  {
    const out: Record<string, Obj> = {};
    selectProps(props, "NICKNAME").forEach((p, i) => {
      const id = propertyId(p, i);
      const names = partsOf(p)
        .map(phpTrim)
        .filter((n) => n !== "");
      (names.length ? names : [""]).forEach((name, pos) => {
        const e: Obj = { "@type": "Nickname", name };
        applyShared(e, p);
        out[pos === 0 ? id : `${id}-${pos + 1}`] = e;
      });
    });
    if (Object.keys(out).length) card.nicknames = out;
  }

  // titles + roles (one map)
  {
    const out: Record<string, Obj> = {};
    for (const [vname, k] of [
      ["TITLE", "title"],
      ["ROLE", "role"],
    ] as const) {
      selectProps(props, vname).forEach((p, i) => {
        const e: Obj = { "@type": "Title", kind: k, name: phpTrim(valueOf(p)) };
        applyShared(e, p);
        if (p.group && orgIdByGroup.has(p.group)) e.organizationId = orgIdByGroup.get(p.group);
        out[propertyId(p, i)] = e;
      });
    }
    if (Object.keys(out).length) card.titles = out;
  }

  mapOf(
    "URL",
    (p) => {
      const e: Obj = { "@type": "Link", uri: phpTrim(valueOf(p)) };
      applyShared(e, p);
      return e;
    },
    "links",
  );
  // CONTACT-URI shares the `links` map on the server; not ported (listed in UNPORTED_KNOWN).

  // vCardProps: unknown + preserve-only + not-ported known props, as jCard tuples
  {
    const tuples: unknown[] = [];
    for (const p of props) {
      if (p.name === "X-ABSHOWAS") continue;
      if (p.name === "X-ADDRESSBOOKSERVER-KIND" && card.kind === "group") continue;
      if (
        ["MEMBER", "X-ADDRESSBOOKSERVER-MEMBER", "X-ABGROUPMEMBER"].includes(p.name) &&
        card.members
      )
        continue;
      const known = KNOWN.has(p.name);
      const preserve = PRESERVE.has(p.name);
      if (known && !preserve && !UNPORTED_KNOWN.includes(p.name)) continue;
      tuples.push(jCardTuple(p));
    }
    if (tuples.length) card.vCardProps = tuples;
  }

  return card;
}

function jCardTuple(p: VProp): unknown {
  const params: Obj = {};
  for (const [name, values] of p.params) {
    params[name.toLowerCase()] = values.length === 1 ? values[0] : values;
  }
  // PHP encodes an empty params array as `[]`, not `{}`.
  const encodedParams = Object.keys(params).length === 0 ? [] : params;
  return [p.name, encodedParams, valueTypeOf(p), jsonValueOf(p)];
}

function redundantAbLabel(label: string, entry: Obj): boolean {
  let n = phpTrim(label).toLowerCase();
  const m = /^_\$!<(.+)>!\$_$/u.exec(n);
  if (m) n = phpTrim(m[1]).toLowerCase();
  const features = entry.features as Obj | undefined;
  const ctx = entry.contexts as Obj | undefined;
  switch (n) {
    case "mobile":
    case "cell":
      return !!features?.mobile;
    case "home":
    case "private":
      return !!ctx?.private;
    case "work":
      return !!ctx?.work;
    case "school":
      return !!ctx?.school;
    default:
      return false;
  }
}

function uuidFromHash(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

void ucFirstLower;
