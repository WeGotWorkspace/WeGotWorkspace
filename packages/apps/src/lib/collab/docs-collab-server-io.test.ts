import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setCollabLogSavesForTests } from "@/lib/collab/collab-log-io";
import * as Y from "yjs";
import { decodeFramedPayload } from "@/lib/wire/framed-payload-decode";
import { writeNoteTitle } from "./docs-collab-document-title";
import {
  collabUrlKeepsBom,
  fetchYjsSnapshot,
  loadMarkdown,
  loadYjsSnapshot,
  saveDocument,
} from "./docs-collab-server-io";

// These mocks speak the legacy wire (`format=yjs`, full-state PUT).
// `collab-app-conformance.test.ts` runs both wires (#2446).
beforeAll(() => setCollabLogSavesForTests(false));
afterAll(() => setCollabLogSavesForTests(null));

/** ETags are opaque to the client, so the tests use a readable stand-in. */
const SIDECAR_ETAG = '"sidecar-rev-1"';

function snapshotBytes(text: string): Uint8Array {
  const source = new Y.Doc();
  source.getText("default").insert(0, text);
  return Y.encodeStateAsUpdate(source);
}

describe("docs-collab-server-io", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loadMarkdown returns text on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("# Hello", { status: 200 })),
    );
    await expect(loadMarkdown("/doc")).resolves.toBe("# Hello");
  });

  it("loadMarkdown reads a JSON note body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ body: "# From note" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    await expect(loadMarkdown("/notes/items/n1")).resolves.toBe("# From note");
  });

  it("loadMarkdown throws when JSON has neither markdown nor body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ title: "Only" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    await expect(loadMarkdown("/notes/items/n1")).rejects.toThrow(/unexpected JSON/);
  });

  it("loadMarkdown throws on non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    await expect(loadMarkdown("/doc")).rejects.toThrow("Could not load document (404)");
  });

  it("loadYjsSnapshot reports no snapshot for 204", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const ydoc = new Y.Doc();
    await expect(loadYjsSnapshot("/yjs", ydoc)).resolves.toEqual({ applied: false, etag: null });
  });

  it("loadYjsSnapshot applies update and returns the ETag on success", async () => {
    const update = snapshotBytes("hi");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(update as unknown as BodyInit, {
            status: 200,
            headers: { ETag: SIDECAR_ETAG },
          }),
      ),
    );
    const target = new Y.Doc();
    await expect(loadYjsSnapshot("/yjs", target)).resolves.toEqual({
      applied: true,
      etag: SIDECAR_ETAG,
    });
    expect(target.getText("default").toString()).toBe("hi");
  });

  // C7: only a 204 means "no snapshot". Treating a 5xx or a token race as
  // "no snapshot" is what lets a second client seed a duplicate copy.
  it.each([401, 403, 500, 502, 503])(
    "loadYjsSnapshot throws instead of reporting no snapshot for %i",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("", { status })),
      );
      const ydoc = new Y.Doc();
      await expect(loadYjsSnapshot("/yjs", ydoc)).rejects.toThrow(
        `Could not load snapshot (${status})`,
      );
      expect(ydoc.getText("default").toString()).toBe("");
    },
  );

  it("fetchYjsSnapshot returns the raw bytes without applying them", async () => {
    const update = snapshotBytes("hi");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(update as unknown as BodyInit, {
            status: 200,
            headers: { ETag: SIDECAR_ETAG },
          }),
      ),
    );
    const snapshot = await fetchYjsSnapshot("/yjs");
    expect(snapshot.etag).toBe(SIDECAR_ETAG);
    expect(Array.from(snapshot.update ?? [])).toEqual(Array.from(update));
  });

  it("fetchYjsSnapshot reports an external write without treating it as a missing sidecar", async () => {
    const update = snapshotBytes("stale");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(update as unknown as BodyInit, {
            status: 200,
            headers: { ETag: SIDECAR_ETAG, "X-Wgw-External-Write": "1" },
          }),
      ),
    );
    const snapshot = await fetchYjsSnapshot("/yjs");
    expect(snapshot.externalWrite).toBe(true);
    expect(snapshot.etag).toBe(SIDECAR_ETAG);
    expect(snapshot.update).not.toBeNull();
  });

  it("fetchYjsSnapshot reports a missing sidecar for 204", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(fetchYjsSnapshot("/yjs")).resolves.toEqual({
      update: null,
      etag: null,
      externalWrite: false,
    });
  });

  it("saveDocument throws parsed error message from body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "network down" }), { status: 503 })),
    );
    const ydoc = new Y.Doc();
    await expect(saveDocument("/doc", "# x", ydoc)).rejects.toThrow("network down");
  });

  it("saveDocument succeeds on ok response", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ydoc = new Y.Doc();
    await saveDocument("/doc", "# x", ydoc, "token");
    expect(fetchMock).toHaveBeenCalledWith(
      "/doc",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({
          Authorization: "Bearer token",
          "Content-Type": "application/octet-stream",
          Accept: "application/json",
        }),
      }),
    );
    const raw = fetchMock.mock.calls[0]![1]!.body;
    expect(raw).toBeInstanceOf(Uint8Array);
    const framed = decodeFramedPayload(raw as Uint8Array);
    const header = framed?.header as { documentLen: number; yjsLen: number };
    expect(header.documentLen).toBe(new TextEncoder().encode("# x").byteLength);
    expect(header.documentLen + header.yjsLen).toBe(framed?.tail.byteLength);
  });

  it("saveDocument sends If-Match when the client loaded a sidecar", async () => {
    const fetchMock = vi.fn(
      async () => new Response("{}", { status: 200, headers: { ETag: SIDECAR_ETAG } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ydoc = new Y.Doc();

    const nextEtag = await saveDocument("/doc", "# x", ydoc, undefined, {
      name: "If-Match",
      value: SIDECAR_ETAG,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/doc",
      expect.objectContaining({
        headers: expect.objectContaining({ "If-Match": SIDECAR_ETAG }),
      }),
    );
    expect(nextEtag).toBe(SIDECAR_ETAG);
  });

  it("saveDocument sends If-None-Match: * when the client has no sidecar", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const ydoc = new Y.Doc();

    await saveDocument("/doc", "# x", ydoc, undefined, {
      name: "If-None-Match",
      value: "*",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/doc",
      expect.objectContaining({
        headers: expect.objectContaining({ "If-None-Match": "*" }),
      }),
    );
  });

  it("saveDocument sends no precondition when the sidecar state is unknown", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ydoc = new Y.Doc();

    await saveDocument("/doc", "# x", ydoc, undefined, null);

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers).not.toHaveProperty("If-Match");
    expect(headers).not.toHaveProperty("If-None-Match");
  });

  // The remerge path keys off the status, and `precondition_failed` carries no
  // "(412)" in its message once the body is parsed.
  it("saveDocument surfaces a 412 as a status-carrying error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(JSON.stringify({ error: "precondition_failed" }), { status: 412 }),
      ),
    );
    const ydoc = new Y.Doc();

    await expect(
      saveDocument("/doc", "# x", ydoc, undefined, {
        name: "If-Match",
        value: SIDECAR_ETAG,
      }),
    ).rejects.toMatchObject({ status: 412 });
  });

  it("sends a title only when the document adopted one", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const titled = new Y.Doc();
    writeNoteTitle(titled, "Event");
    await saveDocument("/notes/items/n1", "# x", titled);
    const titledFrame = decodeFramedPayload(fetchMock.mock.calls[0]![1]!.body as Uint8Array);
    expect((titledFrame?.header as { title?: string }).title).toBe("Event");

    await saveDocument("/doc", "# x", new Y.Doc());
    const plainFrame = decodeFramedPayload(fetchMock.mock.calls[1]![1]!.body as Uint8Array);
    expect((plainFrame?.header as { title?: string }).title).toBeUndefined();
  });
});

describe("byte order mark", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps it for a spreadsheet and drops it for a document, as before", async () => {
    const bytes = new TextEncoder().encode("\uFEFFa;b\r\n1;2\r\n");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(bytes, { status: 200 })),
    );
    expect(collabUrlKeepsBom("/api/v1/files/collaboration?path=users%2Fa%2FX.csv")).toBe(true);
    const sheet = await loadMarkdown("/api/v1/files/collaboration?path=users%2Fa%2FX.csv");
    expect(sheet.charCodeAt(0)).toBe(0xfeff);
    const doc = await loadMarkdown("/api/v1/files/collaboration?path=users%2Fa%2FX.md");
    expect(doc.charCodeAt(0)).not.toBe(0xfeff);
  });
});
