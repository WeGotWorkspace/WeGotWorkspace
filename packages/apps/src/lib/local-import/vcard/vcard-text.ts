/**
 * A dependency-free, lossless vCard text reader that mirrors what
 * `Sabre\VObject\Reader` hands the server converter (group, name, params, parts,
 * json value). Pure functions, no DOM, no Dexie: runs in a Web Worker, in the
 * main thread and under plain `node`.
 *
 * Lossless rule: nothing the reader cannot understand is dropped. A line it
 * cannot split becomes an `X-WGW-UNPARSED-LINE` property (kept in `vCardProps`
 * with the raw text), and a card that is cut off or text between cards comes
 * back from `splitVcardSegments` as its own segment instead of vanishing.
 */

export type VProp = {
  /** Upper-case name, as sabre exposes it. */
  name: string;
  /** Upper-case group (`item1`), or null. */
  group: string | null;
  /** Upper-case param name -> values (bare `HOME` becomes TYPE=HOME, like sabre). */
  params: Map<string, string[]>;
  /** The value exactly as written (still escaped), after unfolding. */
  raw: string;
};

/** vCard limits mirrored from the server (`VObjectPayloadGuard`). */
export const MAX_VCARD_BYTES = 2_097_152;
export const MAX_VCARD_PROPERTIES = 512;

const COMPOUND = new Set(["N", "ADR", "ORG", "GENDER", "CLIENTPIDMAP"]);
const MULTI = new Set(["CATEGORIES", "NICKNAME"]);
/** Known vCard names whose sabre class is `Unknown` (raw value kept). Everything else we treat as text. */
const RAW_VALUE_NAMES = new Set<string>([
  "GRAMGENDER",
  "PRONOUNS",
  "XML",
  "CONTACT-URI",
  "SOCIALPROFILE",
  "CREATED",
  "LANGUAGE",
]);
const URI_TYPED = new Set([
  "URL",
  "SOURCE",
  "FBURL",
  "CALURI",
  "CALADRURI",
  "IMPP",
  "MEMBER",
  "RELATED",
]);

/** PHP `trim()` character set (not JS's, which also strips nbsp etc.). */
export function phpTrim(s: string): string {
  const isTrim = (code: number) =>
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x00 ||
    code === 0x0b;
  let start = 0;
  let end = s.length;
  while (start < end && isTrim(s.charCodeAt(start))) start += 1;
  while (end > start && isTrim(s.charCodeAt(end - 1))) end -= 1;
  return s.slice(start, end);
}

/** Property name of a line the reader could not split; the raw line is its value. */
export const UNPARSED_LINE_PROPERTY = "X-WGW-UNPARSED-LINE";

/**
 * What one stretch of a file is:
 * - `card`: BEGIN..END with content (the only kind the server converter sees);
 * - `empty`: BEGIN..END holding only VERSION/PRODID (the server skips these, we count them);
 * - `truncated`: BEGIN without a matching END (cut off, or the next BEGIN came first);
 * - `stray`: non-blank text outside any card.
 */
export type VcardSegment = {
  kind: "card" | "empty" | "truncated" | "stray";
  text: string;
  /** 1-based line of the first line, for messages. */
  line: number;
};

const BEGIN_LINE = /^BEGIN:VCARD[ \t]*$/i;
const END_LINE = /^END:VCARD[ \t]*$/i;

/** Splits a whole file into segments; every non-blank line of the input ends up in exactly one. */
export function splitVcardSegments(input: string): VcardSegment[] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const out: VcardSegment[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  let current: string[] | null = null;
  let currentLine = 0;
  let stray: string[] = [];
  let strayLine = 0;
  const flushStray = () => {
    if (stray.length > 0) out.push({ kind: "stray", text: stray.join("\n"), line: strayLine });
    stray = [];
  };
  lines.forEach((line, i) => {
    if (current === null) {
      if (BEGIN_LINE.test(line)) {
        flushStray();
        current = [line];
        currentLine = i + 1;
      } else if (phpTrim(line) !== "") {
        if (stray.length === 0) strayLine = i + 1;
        stray.push(line);
      }
      return;
    }
    if (BEGIN_LINE.test(line)) {
      // The previous card never closed: keep what it had, start the next one.
      out.push({ kind: "truncated", text: current.join("\n"), line: currentLine });
      current = [line];
      currentLine = i + 1;
      return;
    }
    current.push(line);
    if (END_LINE.test(line)) {
      out.push({
        kind: isImportableBlock(current) ? "card" : "empty",
        text: current.join("\n"),
        line: currentLine,
      });
      current = null;
    }
  });
  if (current !== null) {
    out.push({ kind: "truncated", text: (current as string[]).join("\n"), line: currentLine });
  }
  flushStray();
  return out;
}

/** The importable cards only; mirrors `ContactCardVcfImportSupport::splitVcards`. */
export function splitVcards(input: string): string[] {
  return splitVcardSegments(input)
    .filter((s) => s.kind === "card")
    .map((s) => s.text);
}

function isImportableBlock(lines: string[]): boolean {
  if (lines.length < 2) return false;
  for (let i = 1; i < lines.length - 1; i++) {
    const t = phpTrim(lines[i]);
    if (t === "") continue;
    if (!/^(VERSION|PRODID)[:;]/i.test(t)) return true;
  }
  return false;
}

function unfold(block: string): string[] {
  const out: string[] = [];
  let softBreak = false;
  for (const line of block.split("\n")) {
    if (softBreak && out.length > 0) {
      // quoted-printable soft line break: the previous line ended with `=`
      // The next physical line is raw text: a leading blank is data (the server keeps it too).
      out[out.length - 1] = out[out.length - 1]!.slice(0, -1) + line;
    } else if ((line[0] === " " || line[0] === "\t") && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
    const last = out[out.length - 1]!;
    softBreak = last.endsWith("=") && /^[^:]*ENCODING=QUOTED-PRINTABLE/i.test(last);
  }
  return out;
}

function splitOutsideQuotes(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') q = !q;
    if (c === sep && !q) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

function parseLine(line: string): VProp | null {
  // name[;params]:value — the first ':' outside quotes ends the head.
  let q = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') q = !q;
    else if (c === ":" && !q) {
      colon = i;
      break;
    }
  }
  if (colon < 1) return null;
  const head = line.slice(0, colon);
  const raw = line.slice(colon + 1);
  const segs = splitOutsideQuotes(head, ";");
  let nameWithGroup = segs[0];
  let group: string | null = null;
  const dot = nameWithGroup.indexOf(".");
  if (dot > 0) {
    group = nameWithGroup.slice(0, dot).toUpperCase();
    nameWithGroup = nameWithGroup.slice(dot + 1);
  }
  const params = new Map<string, string[]>();
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    if (seg === "") continue;
    const eq = seg.indexOf("=");
    let pname: string;
    let pval: string;
    if (eq < 0) {
      // sabre upper-cases a bare parameter: `TEL;cell` is TYPE=CELL.
      pname = "TYPE";
      pval = seg.toUpperCase();
    } else {
      pname = seg.slice(0, eq).toUpperCase();
      pval = seg.slice(eq + 1);
    }
    const values = splitOutsideQuotes(pval, ",").map((v) => v.replace(/^"(.*)"$/, "$1"));
    const prev = params.get(pname);
    if (prev) prev.push(...values);
    else params.set(pname, values);
  }
  return { name: nameWithGroup.toUpperCase(), group, params, raw };
}

/** Decode a quoted-printable value (bytes in `charset`, UTF-8 when unknown). */
export function decodeQuotedPrintable(value: string, charset: string | undefined): string {
  const bytes: number[] = [];
  const s = value.replace(/=\r?\n/g, "");
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x3d && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (c < 0x80) bytes.push(c);
    else for (const b of new TextEncoder().encode(s[i]!)) bytes.push(b);
  }
  const label = (charset ?? "").trim() || "utf-8";
  try {
    return new TextDecoder(label.toLowerCase()).decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  }
}

export function parseVCard(block: string): VProp[] {
  const props: VProp[] = [];
  for (const line of unfold(block)) {
    if (line === "") continue;
    const p = parseLine(line);
    if (!p) {
      // Not name:value. Keep it verbatim instead of dropping it (the server rejects the whole card here).
      if (phpTrim(line) !== "") {
        props.push({ name: UNPARSED_LINE_PROPERTY, group: null, params: new Map(), raw: line });
      }
      continue;
    }
    if (p.name === "BEGIN" || p.name === "END") continue;
    if (p.params.get("ENCODING")?.[0]?.toUpperCase() === "QUOTED-PRINTABLE") {
      p.raw = decodeQuotedPrintable(p.raw, p.params.get("CHARSET")?.[0]);
      // The value is UTF-8 now; the server drops the stale CHARSET too (it is part of the property id).
      p.params.delete("CHARSET");
    }
    props.push(p);
  }
  return finalizeProps(props);
}

/**
 * Sabre records an explicit VALUE=URI for URL, and for a PHOTO/LOGO that is not inline binary (it
 * shows up in the property-id fingerprint). Shared by both tokenizers.
 */
export function finalizeProps(props: VProp[]): VProp[] {
  for (const p of props) {
    if (p.params.has("VALUE")) continue;
    if (
      p.name === "URL" ||
      ((p.name === "PHOTO" || p.name === "LOGO") && !p.params.has("ENCODING"))
    ) {
      p.params.set("VALUE", ["URI"]);
    }
  }
  return props;
}

export function unescapeText(s: string): string {
  if (s.indexOf("\\") < 0) return s;
  return s.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

function splitUnescaped(raw: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\\" && i + 1 < raw.length) {
      cur += c + raw[i + 1];
      i++;
    } else if (c === sep) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

export function valueTypeOf(p: VProp): string {
  const v = p.params.get("VALUE");
  if (v && v.length > 0) return v.join(",").toLowerCase();
  if (p.name.startsWith("X-") || RAW_VALUE_NAMES.has(p.name)) {
    return p.name === "XML" ? "text" : "unknown";
  }
  if (p.name === "LANG") return "language-tag";
  if (URI_TYPED.has(p.name)) return "uri";
  if (p.name === "REV") return "timestamp";
  if (p.name === "BDAY" || p.name === "ANNIVERSARY" || p.name === "DEATHDATE") {
    return "date-and-or-time";
  }
  if (p.name === "PHOTO" || p.name === "LOGO" || p.name === "SOUND") {
    return p.params.has("ENCODING") ? "binary" : "uri";
  }
  return "text";
}

/** `getParts()`: the unescaped parts of the value. */
export function partsOf(p: VProp): string[] {
  if (COMPOUND.has(p.name)) return splitUnescaped(p.raw, ";").map(unescapeText);
  if (MULTI.has(p.name)) return splitUnescaped(p.raw, ",").map(unescapeText);
  // Sabre keeps unknown (X-, or not in its property map) values raw; FlatText/Uri classes differ.
  if (RAW_VALUE_NAMES.has(p.name) || p.name.startsWith("X-") || valueTypeOf(p) === "uri")
    return [p.raw];
  // Sabre's Text/FlatText split a plain text value on unescaped commas (it shows in the json value).
  if (valueTypeOf(p) === "text") return splitUnescaped(p.raw, ",").map(unescapeText);
  return [unescapeText(p.raw)];
}

/** `getValue()`: for compound/multi values sabre joins the unescaped parts. */
export function valueOf(p: VProp): string {
  const parts = partsOf(p);
  return COMPOUND.has(p.name) ? parts.join(";") : parts.join(",");
}

/** `getJsonValue()`: compound properties nest their parts in one more array. */
export function jsonValueOf(p: VProp): unknown[] {
  const parts = partsOf(p);
  const type = valueTypeOf(p);
  if (type === "timestamp" || p.name === "REV" || p.name === "CREATED")
    return [timestampJson(parts[0]!)];
  if (type === "date-and-or-time" || type === "date" || type === "date-time" || type === "time") {
    if (p.name === "BDAY" || p.name === "ANNIVERSARY" || p.name === "DEATHDATE") {
      return [dateAndOrTimeJson(parts[0]!)];
    }
  }
  if (type === "unknown") return parts.map((v) => v.replace(/(?<!\\);/g, "\\;"));
  return COMPOUND.has(p.name) ? [parts] : parts;
}

export type DateParts = {
  year: string | null;
  month: string | null;
  date: string | null;
  hour: string | null;
  minute: string | null;
  second: string | null;
  timezone: string | null;
};

const VCARD_DATE =
  /^(?:(?:(?:([0-9]{4})-?|--)([0-9]{2})?|---)([0-9]{2})?)?(?:T([0-9]{2}|-)([0-9]{2}|-)?([0-9]{2})?(?:\.[0-9]{3})?(Z|(?:\+|-)(?:[0-9]{4}))?)?$/;
const VCARD_DATE_EXT =
  /^(?:(?:([0-9]{4})-|--)([0-9]{2})-([0-9]{2}))?(?:T(?:([0-9]{2}):|-)(?:([0-9]{2}):|-)?([0-9]{2})?(?:\.[0-9]{3})?(Z|(?:\+|-)(?:[0-9]{2}:[0-9]{2}))?)?$/;

/** sabre `DateTimeParser::parseVCardDateTime`; null when it would throw. */
export function parseVCardDateTime(value: string): DateParts | null {
  const m = VCARD_DATE.exec(value) ?? VCARD_DATE_EXT.exec(value);
  if (!m) return null;
  const pick = (v: string | undefined): string | null => (!v || v === "-" || v === "--" ? null : v);
  return {
    year: pick(m[1]),
    month: pick(m[2]),
    date: pick(m[3]),
    hour: pick(m[4]),
    minute: pick(m[5]),
    second: pick(m[6]),
    timezone: pick(m[7]),
  };
}

/** `VCard\TimeStamp::getJsonValue`. */
function timestampJson(v: string): string {
  const d = parseVCardDateTime(v);
  if (!d) return v;
  const n = (x: string | null): string => x ?? "";
  return `${n(d.year)}-${n(d.month)}-${n(d.date)}T${n(d.hour)}:${n(d.minute)}:${n(d.second)}${n(d.timezone)}`;
}

/** `VCard\DateAndOrTime::getJsonValue`. */
function dateAndOrTimeJson(v: string): string {
  const d = parseVCardDateTime(v);
  if (!d) return v;
  let s = "";
  if (d.year !== null) {
    s += d.year;
    if (d.month !== null) s += "-";
  } else if (d.month !== null || d.date !== null) s += "--";
  if (d.month !== null) {
    s += d.month;
    if (d.date !== null) s += "-";
  } else if (d.date !== null) s += "-";
  if (d.date !== null) s += d.date;
  if (d.hour === null && d.minute === null && d.second === null) return s;
  s += "T";
  if (d.hour !== null) {
    s += d.hour;
    if (d.minute !== null) s += ":";
  } else s += "-";
  if (d.minute !== null) {
    s += d.minute;
    if (d.second !== null) s += ":";
  } else if (d.second !== null) s += "-";
  if (d.second !== null) s += d.second;
  if (d.timezone !== null) s += d.timezone;
  return s;
}

export function paramString(p: VProp, name: string): string | null {
  const v = p.params.get(name);
  return v ? v.join(",") : null;
}

export function hasProp(props: VProp[], name: string): VProp | undefined {
  return props.find((p) => p.name === name);
}

export function selectProps(props: VProp[], name: string): VProp[] {
  return props.filter((p) => p.name === name);
}

/** `ConversionSupport::typeValues`. */
export function typeValues(p: VProp): string[] {
  const t = paramString(p, "TYPE");
  if (t === null) return [];
  return t
    .split(",")
    .map(phpTrim)
    .filter((x) => x !== "");
}
