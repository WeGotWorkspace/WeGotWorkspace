import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCollabLogSavesForTests } from "./collab-log-io";
import { fetchYjsSnapshot } from "./docs-collab-server-io";

// The lazy frame reader's chunk fails to load (offline before it was cached, or gone
// after a deploy).
vi.mock("./collab-log-wire", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

describe("the log frame reader does not load (#2446)", () => {
  const yjsUrl = "/api/v1/files/collaboration?path=doc.md&format=yjs";
  const calls: string[] = [];

  beforeEach(() => {
    setCollabLogSavesForTests(true);
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(null, { status: 204 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setCollabLogSavesForTests(null);
  });

  it("reads on the legacy wire, so the document still opens", async () => {
    const snapshot = await fetchYjsSnapshot(yjsUrl);
    expect(snapshot.update).toBeNull();
    expect(calls).toEqual([yjsUrl]);
  });
});
