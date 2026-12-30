/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setCollabLogSavesForTests } from "@/lib/collab/collab-log-io";
import * as Y from "yjs";
import { rememberSidecarEtag, resetSidecarEtagsForTests } from "@/lib/collab/docs-collab-etag";
import { MAX_REMERGE_ROUNDS, persistCollabSave } from "./docs-collab-save-attempt";
import { markRestoredFrom, pendingRestoredFrom } from "./docs-collab-version-save";
import type { DocsCollabUrls } from "./docs-collab-types";
import { isArchivedRefusal, isExternalWriteRefusal } from "@/lib/collab/docs-collab-utils";

// These mocks speak the legacy wire (`format=yjs`, full-state PUT).
// `collab-app-conformance.test.ts` runs both wires (#2446).
beforeAll(() => setCollabLogSavesForTests(false));
afterAll(() => setCollabLogSavesForTests(null));

const { reportDocsSyncConflicts } = vi.hoisted(() => ({ reportDocsSyncConflicts: vi.fn() }));

vi.mock("@/lib/offline/docs/docs-sync-conflicts", () => ({ reportDocsSyncConflicts }));

const urls: DocsCollabUrls = {
  signalUrl: "/events",
  collabApiBaseUrl: "/rooms",
  collabRtcUrl: "/rooms/configuration",
  room: "users/ada/note.md",
  documentUrl: "/files/collaboration?path=users%2Fada%2Fnote.md",
  yjsUrl: "/files/collaboration?path=users%2Fada%2Fnote.md&format=yjs",
};

function collaboratorState(): Uint8Array {
  const doc = new Y.Doc();
  doc.getText("collaborator").insert(0, "saved meanwhile");
  return Y.encodeStateAsUpdate(doc);
}

describe("persistCollabSave", () => {
  it("drops a refused X-Wgw-Restored-From and saves the body", async () => {
    const sent: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const header = new Headers(init?.headers).get("X-Wgw-Restored-From");
        sent.push(header);
        if (header)
          return new Response(
            JSON.stringify({
              error: "That version does not belong to this file.",
              code: "version_not_in_file",
            }),
            { status: 422 },
          );
        return new Response(null, { status: 204 });
      }),
    );
    const ydoc = new Y.Doc();
    markRestoredFrom(ydoc, "v1");
    const result = await persistCollabSave({
      urls,
      room: urls.room!,
      ydoc,
      markdown: "mine",
      markdownAfterMerge: () => "mine",
    });
    expect(result.status).toBe("saved");
    expect(sent).toEqual(["v1", null]);
    expect(pendingRestoredFrom(ydoc)).toBeNull();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetSidecarEtagsForTests();
  });

  /** PUTs answer with `statuses` in order (then 200); every sidecar GET serves a collaborator's state. */
  function serverAnswering(statuses: number[]) {
    const calls = { puts: 0, gets: 0, ifMatch: [] as (string | null)[] };
    let revision = 1;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? "GET") === "PUT") {
          calls.puts += 1;
          calls.ifMatch.push(new Headers(init?.headers).get("If-Match"));
          const status = statuses.shift() ?? 200;
          if (status === 200)
            return new Response(null, { status: 204, headers: { ETag: `"saved-${revision}"` } });
          const error = status === 409 ? "external_write" : "precondition_failed";
          return new Response(JSON.stringify({ error }), { status });
        }
        expect(String(input)).toContain("format=yjs");
        calls.gets += 1;
        revision += 1;
        return new Response(collaboratorState() as unknown as BodyInit, {
          status: 200,
          headers: { ETag: `"collaborator-${revision}"` },
        });
      }),
    );
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    rememberSidecarEtag(urls.room!, '"stale"');
    reportDocsSyncConflicts.mockClear();
    return calls;
  }

  const save = (markdown = "mine") =>
    persistCollabSave({
      urls,
      room: urls.room!,
      ydoc: new Y.Doc(),
      markdown,
      markdownAfterMerge: () => markdown,
    });

  it("reloads again when a collaborator saved between the reload and the PUT", async () => {
    const calls = serverAnswering([412, 412]);

    const result = await save();

    expect(result.status).toBe("saved");
    expect(calls.gets).toBe(2);
    // Each retry sends the ETag of the reload just before it, never the stale one again.
    expect(calls.ifMatch).toEqual(['"stale"', '"collaborator-2"', '"collaborator-3"']);
    expect(reportDocsSyncConflicts).not.toHaveBeenCalled();
  });

  it(`stops after ${MAX_REMERGE_ROUNDS} rounds and reports the conflict`, async () => {
    const calls = serverAnswering(Array(10).fill(412));

    const refusal = await save().catch((error: unknown) => error);

    expect(refusal).toMatchObject({ status: 412 });
    expect(calls.puts).toBe(1 + MAX_REMERGE_ROUNDS);
    expect(calls.gets).toBe(MAX_REMERGE_ROUNDS);
    expect(reportDocsSyncConflicts).toHaveBeenCalledWith([urls.room]);
  });

  it("the next save reloads again after a save that ran out of rounds", async () => {
    serverAnswering(Array(1 + MAX_REMERGE_ROUNDS).fill(412));
    await save().catch(() => undefined);
    const calls = serverAnswering([412]);

    const result = await save();

    // The old one-shot flag skipped this reload and retried the stale ETag every 30 s.
    expect(result.status).toBe("saved");
    expect(calls.gets).toBe(1);
    expect(calls.ifMatch).toEqual(['"stale"', '"collaborator-2"']);
  });

  it("does not reload on an outside edit after a remerge: a person decides", async () => {
    const calls = serverAnswering([412, 409]);

    const refusal = await save().catch((error: unknown) => error);

    expect(isExternalWriteRefusal(refusal)).toBe(true);
    expect(calls.gets).toBe(1);
    expect(reportDocsSyncConflicts).not.toHaveBeenCalled();
  });

  it("stops on an archived note: no remerge and no sync conflict (#1535)", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "note_archived", code: "note_archived" }, { status: 409 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    reportDocsSyncConflicts.mockClear();

    const refusal = await persistCollabSave({
      urls,
      room: urls.room!,
      ydoc: new Y.Doc(),
      markdown: "typed offline",
      markdownAfterMerge: () => "typed offline",
    }).catch((error: unknown) => error);

    expect(isArchivedRefusal(refusal)).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(reportDocsSyncConflicts).not.toHaveBeenCalled();
  });
});
