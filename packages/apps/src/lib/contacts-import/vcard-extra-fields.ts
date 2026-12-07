/**
 * Spike: the second half of the server converter, ported from
 * `VCardToJsContactExtraFields`, `LocalizationSupport` and the GEO/TZ part of
 * `VCardToJsContactCoreFields::convertAddresses`.
 */
import {
  paramString,
  parseVCardDateTime,
  phpTrim,
  selectProps,
  typeValues,
  valueOf,
  type VProp,
} from "./vcard-text";

export type Obj = Record<string, unknown>;

/** What the extra-field converters need from the main mapping. */
export type ExtraHelpers = {
  propertyId: (p: VProp, index: number) => string;
  applyShared: (o: Obj, p: VProp) => void;
  applyGroupLabel: (o: Obj, p: VProp) => void;
  mediaUri: (p: VProp) => string;
  normalizeUtcDateTime: (v: string) => string;
  /** Builds the AddressComponent list of one ADR (the legacy/RFC 9554 split). */
  adrComponents: (p: VProp) => Obj[];
  /** Known properties that could not be converted stay in `vCardProps`. */
  deferred: Set<VProp>;
};

const trimmed = (p: VProp): string => phpTrim(valueOf(p));

function keyed(
  props: VProp[],
  name: string,
  h: ExtraHelpers,
  build: (p: VProp) => Obj | null,
  into: Record<string, Obj>,
): void {
  selectProps(props, name).forEach((p, i) => {
    const e = build(p);
    if (e) into[h.propertyId(p, i)] = e;
  });
}

function intOf(s: string): number {
  const n = parseInt(phpTrim(s), 10);
  return Number.isNaN(n) ? 0 : n;
}

const EXPERTISE_LEVEL: Record<string, string> = {
  beginner: "low",
  average: "medium",
  expert: "high",
};

function anniversaryDate(p: VProp, h: ExtraHelpers): Obj | null {
  const value = trimmed(p);
  const valueType = (paramString(p, "VALUE") ?? "date-and-or-time").toLowerCase();
  const scale = paramString(p, "CALSCALE");
  const calendarScale = scale === null ? null : scale.toLowerCase();
  if (valueType === "timestamp" || /^\d{8}T\d{6}Z$/.test(value)) {
    return { "@type": "Timestamp", utc: h.normalizeUtcDateTime(value) };
  }
  const parts = parseVCardDateTime(value);
  if (!parts) return null;
  if (parts.hour !== null || parts.minute !== null || parts.second !== null) return null;
  if (parts.month === null && parts.date === null) return null;
  const date: Obj = { "@type": "PartialDate" };
  const omit = paramString(p, "X-APPLE-OMIT-YEAR");
  const omitYear = omit === null ? "" : phpTrim(omit);
  if (parts.year !== null && (omitYear === "" || intOf(omitYear) !== intOf(parts.year))) {
    date.year = intOf(parts.year);
  }
  if (parts.month !== null) date.month = intOf(parts.month);
  if (parts.date !== null) date.day = intOf(parts.date);
  if (calendarScale !== null && calendarScale !== "") date.calendarScale = calendarScale;
  return date;
}

function placeOf(p: VProp): Obj {
  const value = trimmed(p);
  const valueType = (paramString(p, "VALUE") ?? "text").toLowerCase();
  const place: Obj = { "@type": "Address" };
  if (valueType === "uri" || value.toLowerCase().startsWith("geo:")) place.coordinates = value;
  else place.full = value;
  return place;
}

// ---------- GEO / TZ ----------

export function geoToCoordinates(value: string): string {
  const t = phpTrim(value);
  if (t.toLowerCase().startsWith("geo:")) return t;
  if (t.includes(",")) return "geo:" + t;
  const parts = t.split(";").map(phpTrim);
  if (parts.length >= 2) return `geo:${parts[0]},${parts[1]}`;
  return t;
}

function tzToTimeZone(p: VProp): string | null {
  const value = trimmed(p);
  const explicit = paramString(p, "VALUE");
  // sabre reads an unmarked TZ as text in both 3.0 and 4.0.
  const valueType = (explicit ?? "text").toLowerCase();
  if (valueType === "text" || (valueType === "unknown" && !/^[+-]?\d/.test(value))) return value;
  if (valueType === "utc-offset" || /^[+-]?\d{4}$/.test(value)) {
    const sign = value[0] === "-" ? -1 : 1;
    const digits = value.replace(/^[+-]+/, "");
    if (digits.length < 4) return null;
    const hours = intOf(digits.slice(0, 2));
    const minutes = intOf(digits.slice(2, 4));
    if (minutes !== 0) return null;
    if (hours === 0 && sign === 1) return "Etc/UTC";
    return "Etc/GMT" + (sign < 0 ? "+" : "-") + hours;
  }
  return null;
}

// ---------- addresses ----------

type Bucket = { adr?: VProp; geos: VProp[]; tzs: VProp[] };

function addressFromAdr(adr: VProp, geos: VProp[], tzs: VProp[], h: ExtraHelpers): Obj {
  const e: Obj = { "@type": "Address", components: h.adrComponents(adr), isOrdered: false };
  const cc = paramString(adr, "CC");
  if (cc !== null) e.countryCode = cc;
  const full = paramString(adr, "LABEL");
  if (full !== null) e.full = full;
  const geoParam = paramString(adr, "GEO");
  if (geoParam !== null) e.coordinates = geoToCoordinates(geoParam);
  else if (geos.length > 0) e.coordinates = geoToCoordinates(valueOf(geos[0]!));
  const tzParam = paramString(adr, "TZ");
  if (tzParam !== null) e.timeZone = phpTrim(tzParam);
  else {
    for (const tz of tzs) {
      const zone = tzToTimeZone(tz);
      if (zone !== null) {
        e.timeZone = zone;
        break;
      }
    }
  }
  h.applyShared(e, adr);
  if (full !== null && e.label === full) delete e.label;
  h.applyGroupLabel(e, adr);
  return e;
}

export function convertAddresses(props: VProp[], card: Obj, h: ExtraHelpers): void {
  let buckets = new Map<string, Bucket>();
  let hasGrouped = false;
  const extraUngrouped: VProp[] = [];
  const bucket = (group: string): Bucket => {
    let b = buckets.get(group);
    if (!b) {
      b = { geos: [], tzs: [] };
      buckets.set(group, b);
    }
    return b;
  };
  for (const p of selectProps(props, "ADR")) {
    const group = p.group ?? "";
    if (group !== "") hasGrouped = true;
    if (group === "" && buckets.get("")?.adr) {
      extraUngrouped.push(p);
      continue;
    }
    bucket(group).adr = p;
  }
  for (const p of selectProps(props, "GEO")) {
    const group = p.group ?? "";
    if (group !== "") hasGrouped = true;
    bucket(group).geos.push(p);
  }
  for (const p of selectProps(props, "TZ")) {
    const group = p.group ?? "";
    if (group !== "") hasGrouped = true;
    bucket(group).tzs.push(p);
  }
  if (buckets.size === 0) return;
  if (!hasGrouped && buckets.size > 1) {
    const merged: Bucket = { geos: [], tzs: [] };
    for (const b of buckets.values()) {
      if (b.adr) merged.adr = b.adr;
      merged.geos.push(...b.geos);
      merged.tzs.push(...b.tzs);
    }
    buckets = new Map([["", merged]]);
  }
  const first = buckets.get("");
  if (!hasGrouped && first?.adr) buckets = new Map([["", first]]);

  const out: Record<string, Obj> = {};
  const geoEntry = (p: VProp, index: number): void => {
    const e: Obj = { "@type": "Address", coordinates: geoToCoordinates(valueOf(p)) };
    h.applyShared(e, p);
    h.applyGroupLabel(e, p);
    out[h.propertyId(p, index)] = e;
  };
  const tzEntry = (p: VProp, index: number): void => {
    const zone = tzToTimeZone(p);
    if (zone === null) {
      h.deferred.add(p);
      return;
    }
    const e: Obj = { "@type": "Address", timeZone: zone };
    h.applyShared(e, p);
    h.applyGroupLabel(e, p);
    out[h.propertyId(p, index)] = e;
  };
  for (const [key, b] of buckets) {
    if (b.adr) {
      if (key === "" && extraUngrouped.length > 0) {
        out[h.propertyId(b.adr, 0)] = addressFromAdr(b.adr, [], [], h);
        b.geos.forEach((p, i) => geoEntry(p, i));
        b.tzs.forEach((p, i) => tzEntry(p, i));
        continue;
      }
      const mergeTz = !b.adr.params.has("TZ");
      out[h.propertyId(b.adr, 0)] = addressFromAdr(b.adr, b.geos, mergeTz ? b.tzs : [], h);
      b.geos.slice(1).forEach((p, i) => geoEntry(p, i + 1));
      (mergeTz ? b.tzs.slice(1) : b.tzs).forEach((p, i) => tzEntry(p, i + 1));
      continue;
    }
    b.geos.forEach((p, i) => geoEntry(p, i));
    b.tzs.forEach((p, i) => tzEntry(p, i));
  }
  for (const p of extraUngrouped) out[h.propertyId(p, 0)] = addressFromAdr(p, [], [], h);
  if (Object.keys(out).length) card.addresses = out;
}

// ---------- the rest of the family ----------

export function convertExtraFields(props: VProp[], card: Obj, h: ExtraHelpers): void {
  // links: URL, then CONTACT-URI (same map)
  {
    const links: Record<string, Obj> = {};
    const link =
      (kind?: string) =>
      (p: VProp): Obj => {
        const e: Obj = { "@type": "Link" };
        if (kind) e.kind = kind;
        e.uri = trimmed(p);
        h.applyShared(e, p);
        return e;
      };
    keyed(props, "URL", h, link(), links);
    keyed(props, "CONTACT-URI", h, link("contact"), links);
    if (Object.keys(links).length) card.links = links;
  }
  {
    const out: Record<string, Obj> = {};
    keyed(
      props,
      "LANG",
      h,
      (p) => {
        const e: Obj = { "@type": "LanguagePref", language: trimmed(p) };
        h.applyShared(e, p);
        return e;
      },
      out,
    );
    if (Object.keys(out).length) card.preferredLanguages = out;
  }
  {
    const out: Record<string, Obj> = {};
    const finish = (e: Obj, p: VProp): void => {
      const service = paramString(p, "SERVICE-TYPE");
      if (service !== null) e.service = service;
      const user = paramString(p, "USERNAME");
      if (user !== null) e.user = user;
      h.applyShared(e, p);
    };
    keyed(
      props,
      "IMPP",
      h,
      (p) => {
        const e: Obj = { "@type": "OnlineService", uri: trimmed(p), vCardName: "impp" };
        finish(e, p);
        return e;
      },
      out,
    );
    keyed(
      props,
      "SOCIALPROFILE",
      h,
      (p) => {
        const value = trimmed(p);
        const e: Obj = { "@type": "OnlineService", vCardName: "socialprofile" };
        if (/^[a-z][a-z0-9+.-]*:/i.test(value)) e.uri = value;
        else e.user = value;
        finish(e, p);
        return e;
      },
      out,
    );
    if (Object.keys(out).length) card.onlineServices = out;
  }
  {
    const speak: Obj = {};
    const gram = props.find((p) => p.name === "GRAMGENDER");
    if (gram) speak.grammaticalGender = trimmed(gram).toLowerCase();
    const pronouns: Record<string, Obj> = {};
    keyed(
      props,
      "PRONOUNS",
      h,
      (p) => {
        const e: Obj = { "@type": "Pronouns", pronouns: trimmed(p) };
        h.applyShared(e, p);
        return e;
      },
      pronouns,
    );
    if (Object.keys(pronouns).length) speak.pronouns = pronouns;
    if (Object.keys(speak).length) {
      speak["@type"] = "SpeakToAs";
      card.speakToAs = speak;
    }
  }
  {
    const out: Record<string, Obj> = {};
    for (const [name, kind] of [
      ["BDAY", "birth"],
      ["DEATHDATE", "death"],
      ["ANNIVERSARY", "wedding"],
    ] as const) {
      selectProps(props, name).forEach((p, i) => {
        const date = anniversaryDate(p, h);
        if (date === null) {
          h.deferred.add(p);
          return;
        }
        out[h.propertyId(p, i)] = { "@type": "Anniversary", kind, date };
      });
    }
    for (const [name, kind] of [
      ["BIRTHPLACE", "birth"],
      ["DEATHPLACE", "death"],
    ] as const) {
      for (const p of selectProps(props, name)) {
        const place = placeOf(p);
        for (const e of Object.values(out)) {
          if (e.kind === kind) {
            e.place = place;
            break;
          }
        }
      }
    }
    if (Object.keys(out).length) card.anniversaries = out;
  }
  {
    const related: Record<string, Obj> = {};
    for (const p of selectProps(props, "RELATED")) {
      const value = trimmed(p);
      if (value === "") continue;
      const relation: Record<string, true> = {};
      for (const t of typeValues(p)) if (t !== "") relation[t.toLowerCase()] = true;
      related[value] = {
        "@type": "Relation",
        relation: Object.keys(relation).length ? relation : [],
      };
    }
    if (Object.keys(related).length) card.relatedTo = related;
  }
  {
    const out: Record<string, Obj> = {};
    keyed(
      props,
      "SOURCE",
      h,
      (p) => {
        const e: Obj = { "@type": "Directory", kind: "entry", uri: trimmed(p) };
        h.applyShared(e, p);
        return e;
      },
      out,
    );
    keyed(
      props,
      "ORG-DIRECTORY",
      h,
      (p) => {
        const e: Obj = { "@type": "Directory", kind: "directory", uri: trimmed(p) };
        const index = paramString(p, "INDEX");
        if (index !== null) e.listAs = intOf(index);
        h.applyShared(e, p);
        return e;
      },
      out,
    );
    if (Object.keys(out).length) card.directories = out;
  }
  {
    const out: Record<string, Obj> = {};
    for (const [name, kind] of [
      ["EXPERTISE", "expertise"],
      ["HOBBY", "hobby"],
      ["INTEREST", "interest"],
    ] as const) {
      keyed(
        props,
        name,
        h,
        (p) => {
          const e: Obj = { "@type": "PersonalInfo", kind, value: trimmed(p) };
          if (kind === "expertise") {
            const level = paramString(p, "LEVEL");
            if (level !== null) {
              const n = phpTrim(level).toLowerCase();
              e.level = EXPERTISE_LEVEL[n] ?? n;
            }
          }
          const index = paramString(p, "INDEX");
          if (index !== null) e.listAs = intOf(index);
          h.applyShared(e, p);
          return e;
        },
        out,
      );
    }
    if (Object.keys(out).length) card.personalInfo = out;
  }
  {
    const out: Record<string, Obj> = {};
    keyed(
      props,
      "KEY",
      h,
      (p) => {
        const e: Obj = { "@type": "CryptoKey", uri: h.mediaUri(p) };
        const mt = paramString(p, "MEDIATYPE");
        if (mt !== null) e.mediaType = mt;
        h.applyShared(e, p);
        return e;
      },
      out,
    );
    if (Object.keys(out).length) card.cryptoKeys = out;
  }
  {
    const out: Record<string, Obj> = {};
    for (const [name, kind] of [
      ["CALURI", "calendar"],
      ["FBURL", "freeBusy"],
    ] as const) {
      keyed(
        props,
        name,
        h,
        (p) => {
          const e: Obj = { "@type": "Calendar", kind, uri: trimmed(p) };
          h.applyShared(e, p);
          return e;
        },
        out,
      );
    }
    if (Object.keys(out).length) card.calendars = out;
  }
  {
    const out: Record<string, Obj> = {};
    keyed(
      props,
      "CALADRURI",
      h,
      (p) => {
        const e: Obj = { "@type": "SchedulingAddress", uri: trimmed(p) };
        h.applyShared(e, p);
        return e;
      },
      out,
    );
    if (Object.keys(out).length) card.schedulingAddresses = out;
  }
}

// ---------- localizations (RFC 9555 LANGUAGE parameter) ----------

const isDerived = (p: VProp): boolean => paramString(p, "DERIVED")?.toLowerCase() === "true";

/** FN beyond the first plain one are kept in `vCardProps` (LocalizationSupport::extraFnProperties). */
export function extraFnProperties(props: VProp[]): VProp[] {
  const extras: VProp[] = [];
  let primary = false;
  for (const p of selectProps(props, "FN")) {
    if (isDerived(p) || p.params.has("LANGUAGE")) continue;
    if (!primary) {
      primary = true;
      continue;
    }
    extras.push(p);
  }
  return extras;
}

export function applyLocalizations(props: VProp[], card: Obj, h: ExtraHelpers): void {
  const loc: Record<string, Obj> = (card.localizations as Record<string, Obj> | undefined) ?? {};
  const slot = (lang: string): Obj => (loc[lang] ??= {});
  for (const p of selectProps(props, "FN")) {
    const language = paramString(p, "LANGUAGE");
    if (isDerived(p) || language === null) continue;
    const lang = phpTrim(language).toLowerCase();
    const value = trimmed(p);
    if (lang === "" || value === "") continue;
    if ((card.name as Obj | undefined)?.full === value) continue;
    slot(lang)["name/full"] = value;
  }
  selectProps(props, "ADR").forEach((p, i) => {
    const language = paramString(p, "LANGUAGE");
    if (language === null) return;
    const lang = phpTrim(language).toLowerCase();
    if (lang === "") return;
    const label = paramString(p, "LABEL");
    if (label !== null && label !== "") slot(lang)[`addresses/${h.propertyId(p, i)}/full`] = label;
  });
  selectProps(props, "NOTE").forEach((p, i) => {
    const language = paramString(p, "LANGUAGE");
    if (language === null) return;
    const lang = phpTrim(language).toLowerCase();
    const value = trimmed(p);
    if (lang === "" || value === "") return;
    slot(lang)[`notes/${h.propertyId(p, i)}/note`] = value.replace(/\\,/g, ",");
  });
  if (Object.keys(loc).length) card.localizations = loc;
}
