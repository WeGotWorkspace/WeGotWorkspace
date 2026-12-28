import * as Y from "yjs";
import { gunzipSidecar } from "./collab-sidecar-gzip";
import { decodeFramedPayload, encodeFramedPayload } from "@/lib/wire/framed-payload";

/**
 * The browser side of the collab update log (#2446, chunk B, phase 1).
 *
 * Phase 1 loads with `format=yjs_log` and saves every tick as a fold: the
 * whole state as the new base, under `If-Match` on the base tag, with the
 * text under `textMatch`. No document leaves `e0` and the log stays empty,
 * so old clients (`format=yjs`, full-state PUT) share every document with us.
 * Appends and compaction are later chunks.
 */

/** A new client names its epoch here; without it the server treats the request as an old client. */
export const COLLAB_EPOCH_HEADER = "X-Wgw-Collab-Epoch";
/** The genesis epoch: every document that existed before the log. */
export const GENESIS_EPOCH = "e0";

/**
 * Kill switch. `false` sends every browser back to the legacy load
 * (`format=yjs`) and full-state save in one change, should phase 1 misbehave.
 */
export const COLLAB_LOG_SAVES = true;

/**
 * Test flag: `localStorage["wgw.collab.legacySave"] = "1"` keeps this browser on the
 * legacy path, so an e2e can put an old and a new client in one room.
 */
export const COLLAB_LEGACY_SAVE_STORAGE_KEY = "wgw.collab.legacySave";

let testOverride: boolean | null = null;

/** Tests that pin one wire: `false` legacy, `true` log, `null` the default. */
export function setCollabLogSavesForTests(enabled: boolean | null): void {
  testOverride = enabled;
}

export function collabLogSavesEnabled(): boolean {
  if (testOverride !== null) return testOverride;
  if (!COLLAB_LOG_SAVES) return false;
  try {
    return globalThis.localStorage?.getItem(COLLAB_LEGACY_SAVE_STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}

export type CollabLogMode = "fold" | "append";

/** The JSON header of a load or archive frame. */
export type CollabLogHeader = {
  epoch: string;
  parent: string | null;
  /** The quoted sha1 of the stored base, or null when there is none. Fold names it in `If-Match`. */
  baseEtag: string | null;
  lastSeq: number;
  /** The tag of the stored text; a text part names it in `textMatch`. */
  contentTag: string | null;
  compactedBytes: number | null;
  mode: CollabLogMode;
};

export type CollabLogFrame = {
  header: CollabLogHeader;
  /** The stored base as sent (v1, maybe gzipped); empty when there is none. */
  base: Uint8Array;
  /** Log entries in seq order (v2, maybe gzipped). */
  entries: Uint8Array[];
};

const EPOCH_PATTERN = /^e(0|[0-9a-f]{16})$/;

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** A load (or archive) body. A bad frame is null: every length is checked against the tail. */
export function parseCollabLogFrame(bytes: Uint8Array): CollabLogFrame | null {
  const framed = decodeFramedPayload(bytes);
  if (!framed) return null;
  const raw = framed.header as Record<string, unknown>;
  const epoch = typeof raw.epoch === "string" && EPOCH_PATTERN.test(raw.epoch) ? raw.epoch : null;
  const lastSeq = nonNegativeInt(raw.lastSeq);
  const baseLen = nonNegativeInt(raw.baseLen);
  if (epoch === null || lastSeq === null || baseLen === null || !Array.isArray(raw.entries)) {
    return null;
  }
  const lengths: number[] = [];
  for (const len of raw.entries) {
    const n = nonNegativeInt(len);
    if (n === null) return null;
    lengths.push(n);
  }
  const total = lengths.reduce((sum, n) => sum + n, baseLen);
  if (total !== framed.tail.byteLength) return null;
  const base = framed.tail.subarray(0, baseLen);
  const entries: Uint8Array[] = [];
  let offset = baseLen;
  for (const n of lengths) {
    entries.push(framed.tail.subarray(offset, offset + n));
    offset += n;
  }
  return {
    header: {
      epoch,
      parent: stringOrNull(raw.parent),
      baseEtag: stringOrNull(raw.baseEtag),
      lastSeq,
      contentTag: stringOrNull(raw.contentTag),
      compactedBytes: nonNegativeInt(raw.compactedBytes),
      mode: raw.mode === "append" ? "append" : "fold",
    },
    base,
    entries,
  };
}

/**
 * Base plus entries as one v1 update, the form every loader applies with
 * `Y.applyUpdate`. Each part is gunzipped first when it carries the gzip magic.
 * The base is v1, entries are v2 (spec § Encodings). Nothing stored gives an empty update.
 */
export async function collabLogStateAsUpdate(frame: CollabLogFrame): Promise<Uint8Array> {
  const base = frame.base.byteLength > 0 ? await gunzipSidecar(frame.base) : frame.base;
  if (frame.entries.length === 0) return base;
  const doc = new Y.Doc({ gc: false });
  try {
    if (base.byteLength > 0) Y.applyUpdate(doc, base);
    for (const entry of frame.entries) {
      if (entry.byteLength === 0) continue;
      Y.applyUpdateV2(doc, await gunzipSidecar(entry));
    }
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/** The log load URL for a legacy `format=yjs` snapshot URL. */
export function collabLogUrl(yjsUrl: string): string {
  const url = new URL(yjsUrl, "http://local");
  url.searchParams.set("format", "yjs_log");
  url.searchParams.delete("fallback");
  return yjsUrl.startsWith("http") ? url.toString() : `${url.pathname}${url.search}`;
}

/**
 * One key per document for its snapshot URL and its save URL alike: the URL
 * without the representation (`format`, `fallback`) and the opened node.
 */
export function collabLogDocumentKey(url: string): string {
  try {
    const parsed = new URL(url, "http://local");
    for (const name of ["format", "fallback", "node"]) parsed.searchParams.delete(name);
    parsed.searchParams.sort();
    return `${parsed.origin}${parsed.pathname}?${parsed.searchParams.toString()}`;
  } catch {
    return url;
  }
}

/** Where this client stands in a document's log: what its next fold names. */
export type CollabLogPosition = {
  epoch: string;
  lastSeq: number;
  /** The stored text's tag as this client last saw it. Null: unknown, the save goes legacy. */
  contentTag: string | null;
  mode: CollabLogMode;
};

const positions = new Map<string, CollabLogPosition>();

export function rememberCollabLogPosition(url: string, position: CollabLogPosition): void {
  positions.set(collabLogDocumentKey(url), position);
}

export function collabLogPosition(url: string): CollabLogPosition | null {
  return positions.get(collabLogDocumentKey(url)) ?? null;
}

/** After a save, only the fields the server answered move. */
export function advanceCollabLogPosition(url: string, patch: Partial<CollabLogPosition>): void {
  const key = collabLogDocumentKey(url);
  const current = positions.get(key);
  if (!current) return;
  positions.set(key, { ...current, ...patch });
}

export function forgetCollabLogPosition(url: string): void {
  positions.delete(collabLogDocumentKey(url));
}

export function resetCollabLogPositionsForTests(): void {
  positions.clear();
}

/** A fold request body: the whole state as the new base, then the optional text. */
export function encodeCollabFoldBody(input: {
  epoch: string;
  foldsThrough: number;
  yjs: Uint8Array;
  text?: { bytes: Uint8Array; textMatch: string; title?: string };
}): Uint8Array<ArrayBuffer> {
  const { text } = input;
  return encodeFramedPayload(
    {
      epoch: input.epoch,
      foldsThrough: input.foldsThrough,
      yjsLen: input.yjs.byteLength,
      ...(text
        ? {
            textLen: text.bytes.byteLength,
            textMatch: text.textMatch,
            ...(text.title !== undefined ? { title: text.title } : {}),
          }
        : {}),
    },
    text ? [input.yjs, text.bytes] : [input.yjs],
  );
}

/** The JSON answer of a fold. */
export type CollabFoldResult = {
  epoch: string | null;
  lastSeq: number | null;
  baseEtag: string | null;
  /** Absent when the request carried no text. */
  textWritten: boolean | null;
  contentTag: string | null;
};

export function readCollabFoldResult(body: unknown): CollabFoldResult {
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return {
    epoch: stringOrNull(raw.epoch),
    lastSeq: nonNegativeInt(raw.lastSeq),
    baseEtag: stringOrNull(raw.baseEtag),
    textWritten: typeof raw.textWritten === "boolean" ? raw.textWritten : null,
    contentTag: stringOrNull(raw.contentTag),
  };
}
