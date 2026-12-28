import * as Y from "yjs";
import { collabShapeOf } from "./collab-document-shape";
import { gunzipSidecar, gzipSidecar } from "./collab-sidecar-gzip";
import { parseApiErrorJson, wgwErrorMessageFromBody } from "@/lib/api/wgw/http";
import { parseRetryAfterMs } from "@/lib/offline/core/background-sync-pacer";
import { encodeFramedPayload } from "@/lib/wire/framed-payload";
import type { CollabSidecarPrecondition } from "./docs-collab-etag";
import { noteTitleForSave } from "./docs-collab-document-title";
import { CollabHttpError, SERVER_ORIGIN } from "./docs-collab-utils";
import {
  collabSaveVersionHeaders,
  dropCollabMergeCheckpoint,
  noteCollabSaved,
  noteCollabVersionRead,
} from "@/lib/versions/offline-collab-base";
import { VERSION_HEADERS, VERSION_RESPONSE_HEADERS } from "@/lib/versions/types";
import {
  advanceCollabLogPosition,
  COLLAB_EPOCH_HEADER,
  collabLogPosition,
  collabLogSavesEnabled,
  collabLogStateAsUpdate,
  collabLogUrl,
  encodeCollabFoldBody,
  forgetCollabLogPosition,
  GENESIS_EPOCH,
  parseCollabLogFrame,
  readCollabFoldResult,
  rememberCollabLogPosition,
} from "./collab-log-io";

const textEncoder = new TextEncoder();

/** Set on `GET ?format=yjs` when the stored state is not an ancestor of the journal. */
export const EXTERNAL_WRITE_HEADER = "X-Wgw-External-Write";

export function externalWriteFromHeader(headers: Headers): boolean {
  return headers.get(EXTERNAL_WRITE_HEADER) === "1";
}

function withBearerAuth(
  headers: Record<string, string>,
  authToken?: string,
): Record<string, string> {
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  return headers;
}

export type CollabText = {
  markdown: string;
  /** Set when the JSON note carries a title. A markdown file leaves it null. */
  title: string | null;
  /** Entity tag of this text representation. A save names it after an outside write. */
  etag?: string | null;
  /** The object version, from a text-fields resource; a replacement seed is salted with it. */
  objectEtag?: string;
};

export async function loadCollabText(documentUrl: string, authToken?: string): Promise<CollabText> {
  const res = await fetch(documentUrl, {
    headers: withBearerAuth({ Accept: "text/markdown, application/json" }, authToken),
  });
  if (!res.ok) {
    throw new CollabHttpError(
      `Could not load document (${res.status})`,
      res.status,
      parseRetryAfterMs(res.headers.get("Retry-After")),
    );
  }
  const contentType = res.headers.get("content-type") ?? "";
  let etag = res.headers.get("ETag");
  if (contentType.includes("application/json")) {
    const data = (await res.json()) as {
      body?: unknown;
      markdown?: unknown;
      title?: unknown;
      description?: unknown;
      contentEtag?: unknown;
      objectEtag?: unknown;
    };
    const title = typeof data.title === "string" ? data.title : null;
    // A text-fields resource (a task's text) also names the object version a
    // replacement seed is salted with (#2208).
    const objectEtag = typeof data.objectEtag === "string" ? data.objectEtag : undefined;
    // A JSON representation whose own tag also moves with metadata names its text separately.
    if (typeof data.contentEtag === "string") etag = data.contentEtag;
    if (typeof data.markdown === "string")
      return { markdown: data.markdown, title, etag, objectEtag };
    if (typeof data.body === "string") return { markdown: data.body, title, etag, objectEtag };
    if (typeof data.description === "string") {
      return { markdown: data.description, title, etag, objectEtag };
    }
    throw new CollabHttpError("Could not load document (unexpected JSON)", res.status);
  }
  const markdown = await readCollabText(res, documentUrl);
  // Epic #2399: the version and text of this read are the base of offline checkpoints.
  noteCollabVersionRead(documentUrl, res.headers, markdown);
  return { markdown, title: null, etag };
}

/**
 * `Response.text()` drops a UTF-8 byte order mark. A spreadsheet file keeps it: Excel
 * writes it to mark a CSV as UTF-8 and needs it back (YCSV spec §2.4, the dialect is kept).
 * Every other document reads as before.
 */
const BOM_KEEPING_EXTENSIONS = /\.(csv|ycsv)$/i;

export function collabUrlKeepsBom(url: string): boolean {
  try {
    const path = new URL(url, "http://local").searchParams.get("path") ?? "";
    return BOM_KEEPING_EXTENSIONS.test(path);
  } catch {
    return false;
  }
}

async function readCollabText(res: Response, url: string): Promise<string> {
  if (!collabUrlKeepsBom(url)) return res.text();
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
}

export async function loadMarkdown(documentUrl: string, authToken?: string): Promise<string> {
  const loaded = await loadCollabText(documentUrl, authToken);
  return loaded.markdown;
}

/**
 * `update: null` means the server has no sidecar — nothing else does.
 * `externalWrite` means those bytes are not an ancestor of the current text.
 */
export type YjsSnapshot = {
  update: Uint8Array | null;
  etag: string | null;
  externalWrite?: boolean;
  /**
   * The content tag of the text the stored state was written from
   * (`X-Wgw-Content-Tag`, Notes and Tasks). The client checks the state
   * against the text only when the text it read has this tag (#2208).
   */
  contentTag?: string | null;
  /** The document version this sidecar belongs to (`X-Wgw-Version-Id`, Epic #2399). */
  versionId?: string | null;
  /**
   * Set only for a `&fallback=markdown` request when there is no sidecar: the
   * server sent the markdown in the same response.
   */
  markdown?: string;
};

/** Response header that marks a `&fallback=markdown` body as markdown, not sidecar bytes. */
export const COLLAB_FALLBACK_HEADER = "X-Wgw-Collab-Fallback";
/** Content tag of the text a stored state was written from (#2208). */
export const COLLAB_CONTENT_TAG_HEADER = "X-Wgw-Content-Tag";

export type YjsSnapshotLoad = {
  applied: boolean;
  etag: string | null;
};

/**
 * Contract C7: a 204 means "no sidecar". Every other non-2xx is an error and
 * must never be reported as "no snapshot" — a caller that seeds on a token race
 * or a 5xx writes a second copy of the document.
 */
export async function fetchYjsSnapshot(
  yjsUrl: string,
  authToken?: string,
  /** The FileNode of the room, for a URL without `&node=` (offline version base). */
  nodeId?: string | null,
): Promise<YjsSnapshot> {
  // `&fallback=markdown` (offline pinning) has no log form; it stays a legacy read.
  if (collabLogSavesEnabled() && !yjsUrl.includes("fallback=")) {
    return fetchCollabLogSnapshot(yjsUrl, authToken, nodeId);
  }
  // The kill switch is off: no fold may build on a position from an earlier log
  // load. A pinning read leaves the live document's position alone.
  if (!collabLogSavesEnabled()) forgetCollabLogPosition(yjsUrl);
  const res = await fetch(yjsUrl, {
    headers: withBearerAuth({}, authToken),
  });
  if (res.status === 204) return { update: null, etag: null, externalWrite: false };
  if (!res.ok) {
    throw new CollabHttpError(
      `Could not load snapshot (${res.status})`,
      res.status,
      parseRetryAfterMs(res.headers.get("Retry-After")),
    );
  }

  if (res.headers.get(COLLAB_FALLBACK_HEADER) === "markdown") {
    const markdown = await readCollabText(res, yjsUrl);
    noteCollabVersionRead(yjsUrl, res.headers, markdown, nodeId);
    return { update: null, etag: null, externalWrite: false, markdown };
  }
  noteCollabVersionRead(yjsUrl, res.headers, null, nodeId);

  const update = await gunzipSidecar(new Uint8Array(await res.arrayBuffer()));
  if (update.length === 0) return { update: null, etag: null, externalWrite: false };
  return {
    update,
    etag: res.headers.get("ETag"),
    externalWrite: externalWriteFromHeader(res.headers),
    contentTag: res.headers.get(COLLAB_CONTENT_TAG_HEADER),
    versionId: res.headers.get(VERSION_RESPONSE_HEADERS.versionId),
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
async function fetchCollabLogSnapshot(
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

export async function loadYjsSnapshot(
  yjsUrl: string,
  target: Y.Doc,
  authToken?: string,
  origin: string = SERVER_ORIGIN,
): Promise<YjsSnapshotLoad> {
  const snapshot = await fetchYjsSnapshot(yjsUrl, authToken);
  if (!snapshot.update) return { applied: false, etag: snapshot.etag };
  Y.applyUpdate(target, snapshot.update, origin);
  return { applied: true, etag: snapshot.etag };
}

/**
 * Returns the ETag the server assigned to the save, when it reported one.
 * `externalWriteSeen` is the entity tag of the outside text this client
 * showed; without it a save over an outside edit is refused with 409.
 * `extraHeaders` carries the version headers (Epic #2399: `X-Wgw-Restored-From`,
 * `X-Wgw-Editors`, `X-Wgw-Merges-Checkpoint`).
 */
export async function saveDocument(
  documentUrl: string,
  markdown: string,
  ydoc: Y.Doc,
  authToken?: string,
  precondition: CollabSidecarPrecondition = null,
  externalWriteSeen: string | null = null,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<string | null> {
  // #2446 phase 1: a client that loaded the log saves by fold. Without a log
  // load (no position) or a base precondition, the save is today's full save.
  const position = collabLogSavesEnabled() ? collabLogPosition(documentUrl) : null;
  if (position && position.contentTag !== null && precondition) {
    return foldDocument(documentUrl, markdown, ydoc, {
      authToken,
      precondition,
      externalWriteSeen,
      extraHeaders,
      position: { ...position, contentTag: position.contentTag },
    });
  }
  const documentBytes = textEncoder.encode(markdown);
  const state = Y.encodeStateAsUpdate(ydoc);
  // A shape that opts in (Sheets) stores its sidecar gzipped; Docs and Notes do not.
  const yjsBytes = collabShapeOf(ydoc)?.compressSidecar ? await gzipSidecar(state) : state;
  // A document that adopted a title shared type sends it. Docs never creates that type.
  const title = noteTitleForSave(ydoc);
  const body = encodeFramedPayload(
    {
      documentLen: documentBytes.byteLength,
      yjsLen: yjsBytes.byteLength,
      ...(title !== undefined ? { title } : {}),
    },
    [documentBytes, yjsBytes],
  );

  const headers = withBearerAuth(
    { ...extraHeaders, "Content-Type": "application/octet-stream", Accept: "application/json" },
    authToken,
  );
  if (precondition) headers[precondition.name] = precondition.value;
  if (externalWriteSeen) headers[EXTERNAL_WRITE_HEADER] = externalWriteSeen;
  // Epic #2399: the first save after a checkpoint upload names the upload's last version.
  const versionHeaders = await collabSaveVersionHeaders(documentUrl);
  const mergeCheckpoint: string | null = versionHeaders[VERSION_HEADERS.mergesCheckpoint] ?? null;

  const put = (extra: Record<string, string>) =>
    fetch(documentUrl, { method: "PUT", headers: { ...headers, ...extra }, body });
  let res = await put(versionHeaders);
  let text = await res.text();
  let sentMergeCheckpoint: string | null = mergeCheckpoint;
  if (mergeCheckpoint && isVersionNotInFile(res.status, text)) {
    // A merge link must never hold back the save: drop it and save without.
    await dropCollabMergeCheckpoint(documentUrl, mergeCheckpoint);
    sentMergeCheckpoint = null;
    res = await put({});
    text = await res.text();
  }
  if (!res.ok) {
    const code = parseApiErrorJson(text.trim())?.code;
    throw new CollabHttpError(
      wgwErrorMessageFromBody(text, res.status, res.statusText),
      res.status,
      null,
      typeof code === "string" ? code : undefined,
    );
  }
  noteCollabSaved({ url: documentUrl, markdown, body: parseJsonOrNull(text), sentMergeCheckpoint });

  return res.headers.get("ETag");
}

/** The stored base as this shape stores it: Sheets gzip their sidecar, Docs and Notes do not. */
async function storedStateOf(ydoc: Y.Doc): Promise<Uint8Array> {
  const state = Y.encodeStateAsUpdate(ydoc);
  return collabShapeOf(ydoc)?.compressSidecar ? gzipSidecar(state) : state;
}

/**
 * Phase 1 save (#2446): the whole state as the new base, `foldsThrough` the
 * last seq this client loaded, `If-Match` on the base tag, the text under
 * `textMatch`. Returns the new base tag, the value the next `If-Match` names.
 *
 * A text part the server skipped (`textWritten: false`: the stored text moved
 * under this client) counts as a divergence: the caller reloads, merges and
 * saves again with the tag the server answered.
 */
async function foldDocument(
  documentUrl: string,
  markdown: string,
  ydoc: Y.Doc,
  input: {
    authToken?: string;
    precondition: NonNullable<CollabSidecarPrecondition>;
    externalWriteSeen: string | null;
    extraHeaders: Readonly<Record<string, string>>;
    position: { epoch: string; lastSeq: number; contentTag: string };
  },
): Promise<string | null> {
  const { position } = input;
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

function collabSaveError(res: Response, text: string): CollabHttpError {
  const code = parseApiErrorJson(text.trim())?.code;
  return new CollabHttpError(
    wgwErrorMessageFromBody(text, res.status, res.statusText),
    res.status,
    null,
    typeof code === "string" ? code : undefined,
  );
}

function isVersionNotInFile(status: number, text: string): boolean {
  if (status !== 422) return false;
  const body = parseJsonOrNull(text);
  return (body as { code?: unknown } | null)?.code === "version_not_in_file";
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
