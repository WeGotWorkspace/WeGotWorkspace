import * as Y from "yjs";
import { parseRetryAfterMs } from "@/lib/offline/core/background-sync-pacer";
import {
  collabSaveVersionHeaders,
  dropCollabMergeCheckpoint,
  noteCollabSaved,
  noteCollabVersionRead,
} from "@/lib/versions/offline-collab-base";
import { VERSION_HEADERS, VERSION_RESPONSE_HEADERS } from "@/lib/versions/types";
import { encodeFramedPayload } from "@/lib/wire/framed-payload";
import { decodeFramedPayload } from "@/lib/wire/framed-payload-decode";
import { COLLAB_EPOCH_HEADER, GENESIS_EPOCH } from "./collab-log-io";
import { gunzipSidecar } from "./collab-sidecar-gzip";
import type { CollabSidecarPrecondition } from "./docs-collab-etag";
import { noteTitleForSave } from "./docs-collab-document-title";
import {
  COLLAB_CONTENT_TAG_HEADER,
  collabSaveError,
  EXTERNAL_WRITE_HEADER,
  externalWriteFromHeader,
  isVersionNotInFile,
  parseJsonOrNull,
  storedStateOf,
  withBearerAuth,
  type YjsSnapshot,
} from "./docs-collab-server-io";
import { CollabHttpError } from "./docs-collab-utils";

/**
 * #2446 phase 1: the log wire. Reading a load frame, the log load itself, and the
 * fold save. A lazy chunk: `docs-collab-server-io` imports it on the first log load
 * (a fold always follows one), so the route chunks carry only the switch, the
 * positions and the URL helpers in `collab-log-io`.
 */

const textEncoder = new TextEncoder();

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

/**
 * #2446 phase 1: the base plus the log, applied into one v1 update so every
 * caller keeps today's snapshot contract. `etag` is the base tag (the fold's
 * `If-Match`, the same value a legacy read gives). The log position is kept
 * for the next fold. The header's `contentTag` names the stored text (the
 * fold's `textMatch`); `X-Wgw-Content-Tag` (Notes, Tasks) names the text the
 * state was written from (#2208), as on the legacy read.
 */
export async function fetchCollabLogSnapshot(
  yjsUrl: string,
  authToken?: string,
  nodeId?: string | null,
): Promise<YjsSnapshot> {
  const known = collabLogPosition(yjsUrl);
  const res = await fetch(collabLogUrl(yjsUrl), {
    headers: withBearerAuth({ [COLLAB_EPOCH_HEADER]: known?.epoch ?? GENESIS_EPOCH }, authToken),
  });
  if (!res.ok) {
    throw new CollabHttpError(
      `Could not load snapshot (${res.status})`,
      res.status,
      parseRetryAfterMs(res.headers.get("Retry-After")),
    );
  }
  noteCollabVersionRead(yjsUrl, res.headers, null, nodeId);
  const frame = parseCollabLogFrame(new Uint8Array(await res.arrayBuffer()));
  if (!frame) throw new CollabHttpError("Could not load snapshot (bad frame)", res.status);
  const { header } = frame;
  rememberCollabLogPosition(yjsUrl, {
    epoch: header.epoch,
    lastSeq: header.lastSeq,
    contentTag: header.contentTag,
    mode: header.mode,
  });
  const update = await collabLogStateAsUpdate(frame);
  if (update.length === 0) return { update: null, etag: null, externalWrite: false };
  return {
    update,
    etag: header.baseEtag,
    externalWrite: externalWriteFromHeader(res.headers),
    contentTag: res.headers.get(COLLAB_CONTENT_TAG_HEADER),
    versionId: res.headers.get(VERSION_RESPONSE_HEADERS.versionId),
  };
}

/**
 * Phase 1 save (#2446): the whole state as the new base, `foldsThrough` the
 * last seq this client loaded, `If-Match` on the base tag, the text under
 * `textMatch`. Returns the new base tag, the value the next `If-Match` names,
 * or undefined when this client has no log position for the document (full save).
 *
 * A text part the server skipped (`textWritten: false`: the stored text moved
 * under this client) counts as a divergence: the caller reloads, merges and
 * saves again with the tag the server answered.
 */
export async function foldDocument(
  documentUrl: string,
  markdown: string,
  ydoc: Y.Doc,
  input: {
    authToken?: string;
    precondition: NonNullable<CollabSidecarPrecondition>;
    externalWriteSeen: string | null;
    extraHeaders: Readonly<Record<string, string>>;
  },
): Promise<string | null | undefined> {
  // No log load for this document, or its text tag unknown: not a fold (undefined).
  const position = collabLogPosition(documentUrl);
  if (!position || position.contentTag === null) return undefined;
  const title = noteTitleForSave(ydoc);
  const body = encodeCollabFoldBody({
    epoch: position.epoch,
    foldsThrough: position.lastSeq,
    yjs: await storedStateOf(ydoc),
    text: {
      bytes: textEncoder.encode(markdown),
      textMatch: position.contentTag,
      ...(title !== undefined ? { title } : {}),
    },
  });
  const headers = withBearerAuth(
    {
      ...input.extraHeaders,
      "Content-Type": "application/octet-stream",
      Accept: "application/json",
      [COLLAB_EPOCH_HEADER]: position.epoch,
      [input.precondition.name]: input.precondition.value,
    },
    input.authToken,
  );
  if (input.externalWriteSeen) headers[EXTERNAL_WRITE_HEADER] = input.externalWriteSeen;
  const versionHeaders = await collabSaveVersionHeaders(documentUrl);
  const mergeCheckpoint: string | null = versionHeaders[VERSION_HEADERS.mergesCheckpoint] ?? null;

  const put = (extra: Record<string, string>) =>
    fetch(documentUrl, { method: "PUT", headers: { ...headers, ...extra }, body });
  let res = await put(versionHeaders);
  let text = await res.text();
  let sentMergeCheckpoint: string | null = mergeCheckpoint;
  if (mergeCheckpoint && isVersionNotInFile(res.status, text)) {
    await dropCollabMergeCheckpoint(documentUrl, mergeCheckpoint);
    sentMergeCheckpoint = null;
    res = await put({});
    text = await res.text();
  }
  if (!res.ok) throw collabSaveError(res, text);

  const json = parseJsonOrNull(text);
  const result = readCollabFoldResult(json);
  advanceCollabLogPosition(documentUrl, {
    ...(result.epoch ? { epoch: result.epoch } : {}),
    ...(result.lastSeq !== null ? { lastSeq: result.lastSeq } : {}),
    ...(result.contentTag ? { contentTag: result.contentTag } : {}),
  });
  if (result.textWritten === false) {
    // The base landed; the text did not. Reload and save again (the 412 path).
    throw new CollabHttpError("text_stale: the stored text moved on", 412, null, "text_stale");
  }
  noteCollabSaved({ url: documentUrl, markdown, body: json, sentMergeCheckpoint });
  return result.baseEtag;
}
