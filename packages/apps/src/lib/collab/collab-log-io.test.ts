import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { encodeFramedPayload } from "@/lib/wire/framed-payload";
import { decodeFramedPayload } from "@/lib/wire/framed-payload-decode";
import { gzipSidecar } from "./collab-sidecar-gzip";
import { docStateOf, serverBaseStore } from "./collab-server-base";
import {
  collabLogDocumentKey,
  collabLogPosition,
  collabLogStateAsUpdate,
  collabLogUrl,
  encodeCollabFoldBody,
  parseCollabLogFrame,
  resetCollabLogPositionsForTests,
} from "./collab-log-wire";
import {
  COLLAB_EPOCH_HEADER,
  collabLogSavesEnabled,
  setCollabLogSavesForTests,
} from "./collab-log-io";
import { fetchYjsSnapshot, saveDocument } from "./docs-collab-server-io";

type LoadHeader = {
  epoch?: string;
  baseEtag?: string | null;
  lastSeq?: number;
  contentTag?: string | null;
  mode?: string;
};

function loadFrame(base: Uint8Array, entries: Uint8Array[] = [], header: LoadHeader = {}) {
  return encodeFramedPayload(
    {
      epoch: "e0",
      parent: null,
      baseEtag: base.byteLength > 0 ? '"base-1"' : null,
      lastSeq: entries.length,
      contentTag: "tag-1",
      compactedBytes: null,
      mode: "fold",
      ...header,
      baseLen: base.byteLength,
      entries: entries.map((entry) => entry.byteLength),
    },
    [base, ...entries],
  );
}

/** A Docs-shaped document: paragraphs in the `default` fragment, plus a comments map. */
function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(text)]);
  return node;
}

/** Collects each edit as the v2 update a log entry would hold. */
function recordUpdates(doc: Y.Doc): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.on("updateV2", (update: Uint8Array) => updates.push(update));
  return updates;
}

function sameDocument(a: Y.Doc, b: Y.Doc): void {
  expect(b.getXmlFragment("default").toString()).toBe(a.getXmlFragment("default").toString());
  expect(b.getMap("comments").toJSON()).toEqual(a.getMap("comments").toJSON());
  expect(b.getText("tf-body").toString()).toBe(a.getText("tf-body").toString());
  expect(Y.encodeStateVector(b)).toEqual(Y.encodeStateVector(a));
  // Same items, same delete set: the snapshot an epoch id hashes is the same.
  expect(Y.equalSnapshots(Y.snapshot(b), Y.snapshot(a))).toBe(true);
}

describe("collab log frames (#2446)", () => {
  it("reads the header, the base and each entry", () => {
    const base = new Uint8Array([1, 2, 3]);
    const entries = [new Uint8Array([4]), new Uint8Array([5, 6])];
    const frame = parseCollabLogFrame(loadFrame(base, entries, { mode: "append" }));
    expect(frame?.header).toEqual({
      epoch: "e0",
      parent: null,
      baseEtag: '"base-1"',
      lastSeq: 2,
      contentTag: "tag-1",
      compactedBytes: null,
      mode: "append",
    });
    expect(frame?.base).toEqual(base);
    expect(frame?.entries).toEqual(entries);
  });

  it("refuses a frame whose lengths do not cover the tail", () => {
    const good = loadFrame(new Uint8Array([1, 2, 3]), [new Uint8Array([4])]);
    expect(parseCollabLogFrame(good.subarray(0, good.byteLength - 1))).toBeNull();
    const extra = new Uint8Array(good.byteLength + 1);
    extra.set(good);
    expect(parseCollabLogFrame(extra)).toBeNull();
  });

  it("refuses a frame with a malformed epoch or negative lengths", () => {
    const bad = encodeFramedPayload({ epoch: "nope", lastSeq: 0, baseLen: 0, entries: [] }, []);
    expect(parseCollabLogFrame(bad)).toBeNull();
    const negative = encodeFramedPayload(
      { epoch: "e0", lastSeq: 0, baseLen: 0, entries: [-1] },
      [],
    );
    expect(parseCollabLogFrame(negative)).toBeNull();
  });

  it("writes a fold body the server reads: Yjs, then text under textMatch", () => {
    const yjs = new Uint8Array([9, 9]);
    const text = new TextEncoder().encode("hello");
    const body = encodeCollabFoldBody({
      epoch: "e0",
      foldsThrough: 3,
      yjs,
      text: { bytes: text, textMatch: '"t"', title: "Title" },
    });
    const framed = decodeFramedPayload(body);
    expect(framed?.header).toEqual({
      epoch: "e0",
      foldsThrough: 3,
      yjsLen: 2,
      textLen: 5,
      textMatch: '"t"',
      title: "Title",
    });
    expect(framed?.tail).toEqual(new Uint8Array([9, 9, ...text]));
  });

  it("maps a snapshot URL to its log URL and one document key", () => {
    expect(collabLogUrl("/api/v1/files/collaboration?path=a%2Fb.md&format=yjs")).toBe(
      "/api/v1/files/collaboration?path=a%2Fb.md&format=yjs_log",
    );
    expect(collabLogUrl("https://h.test/api/v1/notes/items/n1?format=yjs")).toBe(
      "https://h.test/api/v1/notes/items/n1?format=yjs_log",
    );
    expect(collabLogDocumentKey("/api/v1/files/collaboration?path=a.md&format=yjs")).toBe(
      collabLogDocumentKey("/api/v1/files/collaboration?path=a.md&node=fn-1"),
    );
    expect(collabLogDocumentKey("/api/v1/notes/items/n1?format=yjs")).toBe(
      collabLogDocumentKey("/api/v1/notes/items/n1"),
    );
  });
});

describe("a fold reproduces the document (#2446)", () => {
  it("base plus v2 entries, one of them gzipped, apply to the same document", async () => {
    const author = new Y.Doc();
    const fragment = author.getXmlFragment("default");
    fragment.insert(0, [paragraph("first"), paragraph("second")]);
    author.getMap("comments").set("c1", { body: "a thread" });
    const base = Y.encodeStateAsUpdate(author);

    const entries = recordUpdates(author);
    fragment.insert(2, [paragraph("third")]);
    (fragment.get(0) as Y.XmlElement).delete(0, 1);
    author.getText("tf-body").insert(0, "a task description");
    author.getMap("comments").delete("c1");
    fragment.insert(0, [paragraph("x".repeat(2_000))]);
    expect(entries.length).toBeGreaterThan(3);
    entries[1] = await gzipSidecar(entries[1]!);

    const frame = parseCollabLogFrame(loadFrame(base, entries))!;
    const folded = await collabLogStateAsUpdate(frame);

    // The fold is what the next PUT sends as the new base; a later load applies it alone.
    const reader = new Y.Doc();
    Y.applyUpdate(reader, folded);
    sameDocument(author, reader);
  });

  it("the folded load is the server base the orphan-save watch reads (#3215)", async () => {
    const author = new Y.Doc();
    const fragment = author.getXmlFragment("default");
    fragment.insert(0, [paragraph("first"), paragraph("second")]);
    const base = Y.encodeStateAsUpdate(author);
    const entries = recordUpdates(author);
    fragment.insert(2, [paragraph("third")]);
    fragment.delete(0, 1);

    const folded = await collabLogStateAsUpdate(parseCollabLogFrame(loadFrame(base, entries))!);
    const read = serverBaseStore.stateOfUpdate(folded);
    const held = docStateOf(author);
    expect(read.sv).toEqual(held.sv);
    expect(read.ds).toEqual(held.ds);
    expect(read.ds.size).toBeGreaterThan(0);
  });

  it("a gzipped base with no entries comes back as the bytes it holds", async () => {
    const doc = new Y.Doc();
    doc.getText("tf-body").insert(0, "sheet-like base");
    const state = Y.encodeStateAsUpdate(doc);
    const folded = await collabLogStateAsUpdate(
      parseCollabLogFrame(loadFrame(await gzipSidecar(state)))!,
    );
    expect(folded).toEqual(state);
  });

  it("an empty base and log is an empty update", async () => {
    expect(
      (await collabLogStateAsUpdate(parseCollabLogFrame(loadFrame(new Uint8Array()))!)).byteLength,
    ).toBe(0);
  });

  it("entries without a base (an append before the first fold) still apply", async () => {
    const author = new Y.Doc();
    const entries = recordUpdates(author);
    author.getText("tf-body").insert(0, "only in the log");
    const folded = await collabLogStateAsUpdate(
      parseCollabLogFrame(loadFrame(new Uint8Array(), entries))!,
    );
    const reader = new Y.Doc();
    Y.applyUpdate(reader, folded);
    sameDocument(author, reader);
  });
});

type Call = { url: string; init: RequestInit | undefined };

function headersOf(call: Call | undefined): Record<string, string> {
  return (call?.init?.headers ?? {}) as Record<string, string>;
}

describe("the log wire through the shared load and save (#2446 phase 1)", () => {
  const yjsUrl = "/api/v1/files/collaboration?path=doc.md&format=yjs";
  const documentUrl = "/api/v1/files/collaboration?path=doc.md&node=fn-1";
  let calls: Call[];
  let respond: (call: Call) => Response;

  beforeEach(() => {
    setCollabLogSavesForTests(true);
    resetCollabLogPositionsForTests();
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const call = { url: String(input), init };
        calls.push(call);
        return respond(call);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setCollabLogSavesForTests(null);
    resetCollabLogPositionsForTests();
  });

  function serverDoc(text: string): Uint8Array {
    const doc = new Y.Doc();
    doc.getText("tf-body").insert(0, text);
    return Y.encodeStateAsUpdate(doc);
  }

  it("loads with format=yjs_log, names its epoch and keeps the base tag", async () => {
    respond = () => new Response(loadFrame(serverDoc("stored")) as BodyInit, { status: 200 });
    const snapshot = await fetchYjsSnapshot(yjsUrl);

    expect(calls[0]?.url).toBe("/api/v1/files/collaboration?path=doc.md&format=yjs_log");
    expect(headersOf(calls[0])[COLLAB_EPOCH_HEADER]).toBe("e0");
    expect(snapshot.etag).toBe('"base-1"');
    expect(snapshot.externalWrite).toBe(false);
    const reader = new Y.Doc();
    Y.applyUpdate(reader, snapshot.update!);
    expect(reader.getText("tf-body").toString()).toBe("stored");
    expect(collabLogPosition(documentUrl)).toEqual({
      epoch: "e0",
      lastSeq: 0,
      contentTag: "tag-1",
      mode: "fold",
    });
  });

  it("an empty load is a missing sidecar, and a flagged one says so", async () => {
    respond = () => new Response(loadFrame(new Uint8Array()) as BodyInit, { status: 200 });
    expect(await fetchYjsSnapshot(yjsUrl)).toEqual({
      update: null,
      etag: null,
      externalWrite: false,
    });
    respond = () =>
      new Response(loadFrame(serverDoc("stored")) as BodyInit, {
        status: 200,
        headers: { "X-Wgw-External-Write": "1" },
      });
    expect((await fetchYjsSnapshot(yjsUrl)).externalWrite).toBe(true);
  });

  it("keeps the tag of the text the state was written from, not the stored text's (#2208)", async () => {
    respond = () =>
      new Response(
        loadFrame(serverDoc("stored"), [], { contentTag: '"stored-text"' }) as BodyInit,
        {
          status: 200,
          headers: { "X-Wgw-Content-Tag": '"state-text"' },
        },
      );
    const snapshot = await fetchYjsSnapshot("/api/v1/notes/items/n1?format=yjs");
    expect(snapshot.contentTag).toBe('"state-text"');
    expect(collabLogPosition("/api/v1/notes/items/n1")?.contentTag).toBe('"stored-text"');
  });

  it("saves by fold: whole state, foldsThrough, If-Match on the base, text under textMatch", async () => {
    respond = () =>
      new Response(loadFrame(serverDoc("stored"), [], { lastSeq: 4 }) as BodyInit, {
        status: 200,
      });
    await fetchYjsSnapshot(yjsUrl);

    respond = () =>
      new Response(
        JSON.stringify({
          epoch: "e0",
          lastSeq: 4,
          etag: '"base-2".e0.4',
          baseEtag: '"base-2"',
          textWritten: true,
          contentTag: "tag-2",
        }),
        { status: 200 },
      );
    const ydoc = new Y.Doc();
    ydoc.getText("tf-body").insert(0, "typed");
    const etag = await saveDocument(documentUrl, "typed", ydoc, undefined, {
      name: "If-Match",
      value: '"base-1"',
    });

    expect(etag).toBe('"base-2"');
    const put = calls[1]!;
    expect(put.url).toBe(documentUrl);
    expect(put.init?.method).toBe("PUT");
    expect(headersOf(put)["If-Match"]).toBe('"base-1"');
    expect(headersOf(put)[COLLAB_EPOCH_HEADER]).toBe("e0");
    const framed = decodeFramedPayload(new Uint8Array(put.init?.body as ArrayBuffer));
    const header = framed?.header as Record<string, unknown>;
    expect(header).toMatchObject({ epoch: "e0", foldsThrough: 4, textLen: 5, textMatch: "tag-1" });
    const base = framed!.tail.subarray(0, header.yjsLen as number);
    expect(base).toEqual(Y.encodeStateAsUpdate(ydoc));
    expect(collabLogPosition(documentUrl)?.contentTag).toBe("tag-2");
  });

  it("a skipped text part takes the server's tag and asks for a remerge", async () => {
    respond = () => new Response(loadFrame(serverDoc("stored")) as BodyInit, { status: 200 });
    await fetchYjsSnapshot(yjsUrl);
    respond = () =>
      new Response(
        JSON.stringify({
          epoch: "e0",
          lastSeq: 0,
          baseEtag: '"base-2"',
          textWritten: false,
          contentTag: "tag-9",
        }),
        { status: 200 },
      );
    const ydoc = new Y.Doc();
    await expect(
      saveDocument(documentUrl, "typed", ydoc, undefined, { name: "If-Match", value: '"base-1"' }),
    ).rejects.toMatchObject({ status: 412, code: "text_stale" });
    expect(collabLogPosition(documentUrl)?.contentTag).toBe("tag-9");
  });

  it("problem details keep their code on the error", async () => {
    respond = () => new Response(loadFrame(serverDoc("stored")) as BodyInit, { status: 200 });
    await fetchYjsSnapshot(yjsUrl);
    respond = () =>
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "x",
          status: 409,
          code: "external_write",
          error: "external_write",
        }),
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      );
    await expect(
      saveDocument(documentUrl, "typed", new Y.Doc(), undefined, {
        name: "If-Match",
        value: '"base-1"',
      }),
    ).rejects.toMatchObject({ status: 409, code: "external_write" });
  });

  it("without a log load or a precondition the save stays the full save", async () => {
    respond = () => new Response("{}", { status: 200, headers: { ETag: '"legacy"' } });
    expect(await saveDocument(documentUrl, "typed", new Y.Doc())).toBe('"legacy"');
    expect(headersOf(calls[0])[COLLAB_EPOCH_HEADER]).toBeUndefined();
    const header = decodeFramedPayload(new Uint8Array(calls[0]!.init?.body as ArrayBuffer))
      ?.header as Record<string, unknown>;
    expect(header.documentLen).toBe(5);
  });

  it("an offline pinning read stays legacy and leaves the live position alone", async () => {
    respond = () =>
      new Response(loadFrame(serverDoc("stored"), [], { lastSeq: 2 }) as BodyInit, {
        status: 200,
      });
    await fetchYjsSnapshot(yjsUrl);
    respond = () => new Response(serverDoc("stored") as BodyInit, { status: 200 });
    await fetchYjsSnapshot(`${yjsUrl}&fallback=markdown`);
    expect(calls[1]?.url).toBe(`${yjsUrl}&fallback=markdown`);
    expect(collabLogPosition(documentUrl)?.lastSeq).toBe(2);
    respond = () =>
      new Response(JSON.stringify({ epoch: "e0", lastSeq: 2, baseEtag: '"base-2"' }), {
        status: 200,
      });
    await saveDocument(documentUrl, "typed", new Y.Doc(), undefined, {
      name: "If-Match",
      value: '"base-1"',
    });
    expect(headersOf(calls[2])[COLLAB_EPOCH_HEADER]).toBe("e0");
  });

  it("the kill switch sends load and save back to the legacy wire", async () => {
    respond = () => new Response(loadFrame(serverDoc("stored")) as BodyInit, { status: 200 });
    await fetchYjsSnapshot(yjsUrl);
    setCollabLogSavesForTests(false);
    expect(collabLogSavesEnabled()).toBe(false);
    respond = () => new Response("{}", { status: 200, headers: { ETag: '"legacy"' } });
    await saveDocument(documentUrl, "typed", new Y.Doc(), undefined, {
      name: "If-Match",
      value: '"base-1"',
    });
    expect(headersOf(calls[1])[COLLAB_EPOCH_HEADER]).toBeUndefined();
    respond = () => new Response(null, { status: 204 });
    await fetchYjsSnapshot(yjsUrl);
    expect(calls[2]?.url).toBe(yjsUrl);
  });
});
