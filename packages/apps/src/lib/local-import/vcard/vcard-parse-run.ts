/**
 * The parse loop, shared by the worker and by the main-thread fallback (used when the worker script
 * cannot be loaded, e.g. offline from a cold start without it cached). Hands results out in small
 * chunks and waits for the consumer after each, so the converted cards in memory stay bounded.
 *
 * Every segment of the file comes out as exactly one item or is counted as `empty`: an unreadable
 * card is an item with `card: null`, an error code and its source text, never a missing one.
 */
import {
  normalizeContactUidForMatch,
  vcardToJsContact,
  VCardLimitError,
} from "./vcard-to-jscontact";
import { splitVcardSegments, type VcardSegment } from "./vcard-text";
import { readVcardSource, type DecodedSource } from "./decode";
import { sha256Hex } from "./sha256";

export type ItemErrorCode =
  "payload_too_large" | "payload_too_complex" | "invalid" | "truncated" | "stray_text";

export type WorkerItem = {
  uid: string;
  key: string;
  card: Record<string, unknown> | null;
  error?: ItemErrorCode;
  /** Human-readable reason (the converter's message, or where the text was cut off). */
  detail?: string;
  name?: string;
  isGroup: boolean;
  /** The original text of an unreadable card, kept so nothing is lost. Only set when `card` is null. */
  sourceText?: string;
  /** Properties of this card kept unconverted in `vCardProps`. */
  unconverted: number;
};

export type WorkerOut =
  | {
      type: "total";
      /** Every segment of the file: cards, unreadable pieces and empty cards. */
      total: number;
      /** Cards holding only VERSION/PRODID (nothing to import, counted so the numbers add up). */
      empty: number;
      charset: DecodedSource["charset"];
      readMs: number;
      splitMs: number;
    }
  | { type: "chunk"; items: WorkerItem[]; parsed: number }
  | { type: "done"; convertMs: number };

function nameOf(block: string): string {
  const m = /^FN:(.*)$/im.exec(block);
  return m ? m[1]!.trim().slice(0, 200) : "";
}

function unreadable(segment: VcardSegment, error: WorkerItem["error"], detail: string): WorkerItem {
  const uid = (/^UID:(.*)$/im.exec(segment.text)?.[1] ?? "").trim();
  const digest = sha256Hex(segment.text).slice(0, 16);
  return {
    uid,
    key: normalizeContactUidForMatch(uid || `unreadable-${digest}`),
    card: null,
    error,
    detail,
    name: nameOf(segment.text),
    isGroup: false,
    sourceText: segment.text,
    unconverted: 0,
  };
}

/** Properties kept in `vCardProps`; the bookkeeping VERSION line is not data. */
function keptUnconverted(card: Record<string, unknown>): number {
  if (!Array.isArray(card.vCardProps)) return 0;
  return card.vCardProps.filter((tuple) => !(Array.isArray(tuple) && tuple[0] === "VERSION"))
    .length;
}

export function itemFromSegment(segment: VcardSegment): WorkerItem {
  if (segment.kind === "truncated") {
    return unreadable(segment, "truncated", `Card at line ${segment.line} has no END:VCARD`);
  }
  if (segment.kind === "stray") {
    return unreadable(segment, "stray_text", `Text outside any card at line ${segment.line}`);
  }
  try {
    const card = vcardToJsContact(segment.text);
    const uid = String(card.uid ?? "");
    return {
      uid,
      key: normalizeContactUidForMatch(uid),
      card,
      isGroup: card.kind === "group" || Object.keys((card.members as object) ?? {}).length > 0,
      unconverted: keptUnconverted(card),
    };
  } catch (error) {
    return unreadable(
      segment,
      error instanceof VCardLimitError ? error.code : "invalid",
      error instanceof Error ? error.message : "Unreadable card",
    );
  }
}

/** `emit` resolves when the consumer is ready for more. */
export async function runVcardParse(
  input: { text?: string; file?: Blob },
  chunkSize: number,
  emit: (m: WorkerOut) => Promise<void>,
): Promise<void> {
  const t0 = performance.now();
  const source = await readVcardSource(input);
  const t1 = performance.now();
  const segments = splitVcardSegments(source.text);
  const t2 = performance.now();
  const readable = segments.filter((s) => s.kind !== "empty");
  await emit({
    type: "total",
    total: segments.length,
    empty: segments.length - readable.length,
    charset: source.charset,
    readMs: t1 - t0,
    splitMs: t2 - t1,
  });
  let items: WorkerItem[] = [];
  let parsed = 0;
  let convertMs = 0;
  for (const segment of readable) {
    const c0 = performance.now();
    items.push(itemFromSegment(segment));
    convertMs += performance.now() - c0;
    parsed += 1;
    if (items.length >= chunkSize) {
      const out = items;
      items = [];
      await emit({ type: "chunk", items: out, parsed });
    }
  }
  if (items.length > 0) await emit({ type: "chunk", items, parsed });
  await emit({ type: "done", convertMs });
}
