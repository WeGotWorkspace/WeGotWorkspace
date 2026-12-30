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
import { collabLogSavesEnabled } from "./collab-log-io";

const textEncoder = new TextEncoder();

/** Set on `GET ?format=yjs` when the stored state is not an ancestor of the journal. */
export const EXTERNAL_WRITE_HEADER = "X-Wgw-External-Write";

export function externalWriteFromHeader(headers: Headers): boolean {
  return headers.get(EXTERNAL_WRITE_HEADER) === "1";
}

/** @internal shared with `collab-log-wire` */
export function withBearerAuth(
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
    const wire = await loadCollabLogWire();
    if (wire) return wire.fetchCollabLogSnapshot(yjsUrl, authToken, nodeId);
    // The log wire did not load (offline before it was cached, or gone after a
    // deploy): this read takes the legacy wire, and the next save is a full save.
  }
  // The kill switch is off: no fold may build on a position from an earlier log
  // load. A pinning read leaves the live document's position alone.
  if (!collabLogSavesEnabled())
    void collabLogWire?.then((wire) => wire?.forgetCollabLogPosition(yjsUrl));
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

type CollabLogWire = typeof import("./collab-log-wire");

let collabLogWire: Promise<CollabLogWire | null> | null = null;

/**
 * The log wire (#2446): load frames and folds, a lazy chunk so the routes carry only
 * the switch and positions. Null when the chunk does not load (retried next time).
 */
function loadCollabLogWire(): Promise<CollabLogWire | null> {
  collabLogWire ??= import("./collab-log-wire").catch(() => {
    collabLogWire = null;
    return null;
  });
  return collabLogWire;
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
  // #2446 phase 1: a client that loaded the log saves by fold. Only a log load
  // leaves a position, and it loaded the wire; without one, or without a base
  // precondition, the save is today's full save.
  if (precondition && collabLogSavesEnabled() && collabLogWire) {
    const folded = await (
      await collabLogWire
    )?.foldDocument(documentUrl, markdown, ydoc, {
      authToken,
      precondition,
      externalWriteSeen,
      extraHeaders,
    });
    if (folded !== undefined) return folded;
  }
  const documentBytes = textEncoder.encode(markdown);
  const yjsBytes = await storedStateOf(ydoc);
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
  if (!res.ok) throw collabSaveError(res, text);
  noteCollabSaved({ url: documentUrl, markdown, body: parseJsonOrNull(text), sentMergeCheckpoint });

  return res.headers.get("ETag");
}

/** The stored base as this shape stores it: Sheets gzip their sidecar, Docs and Notes do not. */
/** @internal shared with `collab-log-wire` */
export async function storedStateOf(ydoc: Y.Doc): Promise<Uint8Array> {
  const state = Y.encodeStateAsUpdate(ydoc);
  return collabShapeOf(ydoc)?.compressSidecar ? gzipSidecar(state) : state;
}

/** @internal shared with `collab-log-wire` */
export function collabSaveError(res: Response, text: string): CollabHttpError {
  const code = parseApiErrorJson(text.trim())?.code;
  return new CollabHttpError(
    wgwErrorMessageFromBody(text, res.status, res.statusText),
    res.status,
    null,
    typeof code === "string" ? code : undefined,
  );
}

/** @internal shared with `collab-log-wire` */
export function isVersionNotInFile(status: number, text: string): boolean {
  if (status !== 422) return false;
  const body = parseJsonOrNull(text);
  return (body as { code?: unknown } | null)?.code === "version_not_in_file";
}

/** @internal shared with `collab-log-wire` */
export function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
