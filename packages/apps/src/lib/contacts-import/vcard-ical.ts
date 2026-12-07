/**
 * Spike: vCard tokenizer on top of `ical.js` (MPL-2.0). It turns one vCard into
 * the same `VProp[]` the hand-written reader in `vcard-text.ts` produces, so
 * the JSContact mapping does not change.
 *
 * ical.js is loaded lazily (`loadIcal`) so it ends up in its own chunk that
 * only the import worker (and the main-thread fallback) pulls in.
 *
 * What ical.js does NOT do for us, found while building this, and handled here:
 *  - a bare type parameter (`TEL;CELL:`, Apple/3.0 style) throws and loses the
 *    whole card: we rewrite it to `TYPE=CELL` and retry;
 *  - quoted-printable (`ENCODING=QUOTED-PRINTABLE`, soft line breaks, CHARSET)
 *    is left encoded: we decode it;
 *  - `\;` in a non-structured text value is left escaped (silent difference);
 *  - the VALUE parameter is dropped (ical.js folds it into the value type).
 */
import { decodeQuotedPrintable, finalizeProps, type VProp } from "./vcard-text";

type IcalModule = typeof import("ical.js").default;
type JCardProp = [string, Record<string, string | string[]>, string, ...unknown[]];

let ICAL: IcalModule | null = null;

export async function loadIcal(): Promise<void> {
  if (!ICAL) ICAL = (await import("ical.js")).default;
}

export function icalLoaded(): boolean {
  return ICAL !== null;
}

/** Counters for the spike report (how often each repair was needed). */
export const icalStats = { cards: 0, retried: 0, failed: 0, qpDecoded: 0 };

const COMPOUND_NAMES = new Set(["N", "ADR", "ORG", "GENDER", "CLIENTPIDMAP"]);

/** Rewrite bare params to `TYPE=` and join quoted-printable soft line breaks. */
function repair(block: string): string {
  const lines = block.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    const first = line.charCodeAt(0);
    if (first === 0x20 || first === 0x09) {
      out.push(line);
      continue;
    }
    let q = false;
    let colon = -1;
    for (let k = 0; k < line.length; k++) {
      const c = line.charCodeAt(k);
      if (c === 0x22) q = !q;
      else if (c === 0x3a && !q) {
        colon = k;
        break;
      }
    }
    if (colon > 0) {
      const head = line.slice(0, colon);
      if (head.indexOf(";") >= 0) {
        const segs: string[] = [];
        let cur = "";
        let inQ = false;
        for (const ch of head) {
          if (ch === '"') inQ = !inQ;
          if (ch === ";" && !inQ) {
            segs.push(cur);
            cur = "";
          } else cur += ch;
        }
        segs.push(cur);
        const fixed = segs.map((s, idx) =>
          idx === 0 || s === "" || s.includes("=") ? s : `TYPE=${s.toUpperCase()}`,
        );
        line = fixed.join(";") + line.slice(colon);
      }
      if (/ENCODING=QUOTED-PRINTABLE/i.test(head)) {
        while (line.endsWith("=") && i + 1 < lines.length) {
          line = line.slice(0, -1) + lines[i + 1]!.replace(/^[ \t]/, "");
          i += 1;
        }
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

function asStrings(v: string | string[] | undefined): string[] {
  return v === undefined ? [] : Array.isArray(v) ? v : [v];
}

function toVProp(tuple: JCardProp, designDefault: (lname: string) => string | undefined): VProp {
  const lname = tuple[0];
  const name = lname.toUpperCase();
  const jparams = tuple[1];
  const params = new Map<string, string[]>();
  let group: string | null = null;
  for (const key of Object.keys(jparams)) {
    if (key === "group") {
      group = String(jparams[key]).toUpperCase();
      continue;
    }
    params.set(key.toUpperCase(), asStrings(jparams[key]).slice());
  }
  const valueType = tuple[2];
  if (!params.has("VALUE") && valueType !== designDefault(lname) && valueType !== "unknown") {
    params.set("VALUE", [valueType.toUpperCase()]);
  }
  const rest = tuple.slice(3);
  let parts: string[];
  if (rest.length === 1 && Array.isArray(rest[0])) {
    parts = (rest[0] as unknown[]).map((v) => (Array.isArray(v) ? v.join(",") : String(v ?? "")));
  } else {
    parts = rest.map((v) => (Array.isArray(v) ? v.join(",") : String(v ?? "")));
  }
  const encoding = params.get("ENCODING")?.[0]?.toUpperCase();
  if (encoding === "QUOTED-PRINTABLE") {
    const charset = params.get("CHARSET")?.[0];
    parts = parts.map((p) => decodeQuotedPrintable(p, charset));
    icalStats.qpDecoded += 1;
  }
  const raw = COMPOUND_NAMES.has(name) ? parts.join(";") : parts.join(",");
  return { name, group, params, raw, parts };
}

/** Tokenize one vCard with ical.js. Throws when ical.js cannot read it even after repair. */
export function parseVCardIcal(block: string): VProp[] {
  if (!ICAL) throw new Error("ical.js not loaded: await loadIcal() first");
  icalStats.cards += 1;
  let jcard: unknown;
  const needsRepair = /quoted-printable/i.test(block);
  try {
    jcard = ICAL.parse(needsRepair ? repair(block) : block);
  } catch {
    icalStats.retried += 1;
    try {
      jcard = ICAL.parse(repair(block));
    } catch (error) {
      icalStats.failed += 1;
      throw error;
    }
  }
  const card = jcard as [string, JCardProp[], unknown[]];
  const version = card[1].find((p) => p[0] === "version")?.[3];
  const set = ICAL.design.getDesignSet(version === "4.0" ? "vcard" : "vcard3");
  const designDefault = (lname: string): string | undefined =>
    (set.property as Record<string, { defaultType?: string }>)[lname]?.defaultType;
  const props: VProp[] = [];
  for (const tuple of card[1]) {
    const p = toVProp(tuple, designDefault);
    props.push(p);
  }
  return finalizeProps(props);
}

// ---------- mode B: ical.js only as a line/parameter tokenizer ----------

/**
 * Variant B: use ical.js for unfolding and for the content-line/parameter split only, with an empty
 * property design so values stay raw. The shared `vcard-text` layer then does the typing, so ical.js
 * cannot change a value. Uses `ICAL.parse._eachLine` (an underscore, i.e. private, helper).
 */
export function parseVCardIcalLines(block: string): VProp[] {
  const ical = ICAL;
  if (!ical) throw new Error("ical.js not loaded: await loadIcal() first");
  icalStats.cards += 1;
  const base = ical.design.getDesignSet("vcard3");
  const rawDesign = { ...base, property: {}, value: {} };
  const run = (text: string): VProp[] => {
    const out: VProp[] = [];
    ical.parse._eachLine(text, (_err: unknown, line: string) => {
      if (/^(BEGIN|END):/i.test(line)) return;
      const tuple = ical.parse.property(line, rawDesign) as unknown as JCardProp;
      const params = new Map<string, string[]>();
      let group: string | null = null;
      for (const key of Object.keys(tuple[1])) {
        if (key === "group") group = String(tuple[1][key]).toUpperCase();
        else params.set(key.toUpperCase(), asStrings(tuple[1][key]).slice());
      }
      // ical.js folds VALUE into the value type and drops the parameter (its case is lost too).
      if (tuple[2] !== "unknown" && !params.has("VALUE"))
        params.set("VALUE", [tuple[2].toUpperCase()]);
      let raw = String(tuple[3] ?? "");
      if (params.get("ENCODING")?.[0]?.toUpperCase() === "QUOTED-PRINTABLE") {
        raw = decodeQuotedPrintable(raw, params.get("CHARSET")?.[0]);
        icalStats.qpDecoded += 1;
      }
      out.push({ name: tuple[0].toUpperCase(), group, params, raw });
    });
    return out;
  };
  try {
    return finalizeProps(run(/quoted-printable/i.test(block) ? repair(block) : block));
  } catch {
    icalStats.retried += 1;
    try {
      return finalizeProps(run(repair(block)));
    } catch (error) {
      icalStats.failed += 1;
      throw error;
    }
  }
}
