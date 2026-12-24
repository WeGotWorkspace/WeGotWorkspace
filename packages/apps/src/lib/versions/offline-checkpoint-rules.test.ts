import { describe, expect, it } from "vitest";
import type { VersionCheckpointRow } from "@/lib/offline/versions/versions-schema";
import { applyEditScript } from "./line-diff";
import {
  checkpointHeadIsOpen,
  decideCapture,
  planCheckpointBatches,
  replayCheckpoints,
  scriptBetween,
  wireCheckpoint,
  type PlannedCheckpoint,
} from "./offline-checkpoint-rules";

const head = (openedAt: number, lastWriteAt: number) => ({
  openedAt,
  lastWriteAt,
  name: null,
  restoredFrom: null,
});

describe("checkpointHeadIsOpen", () => {
  it("stays open for 60 s after it opened and 60 s after its last write", () => {
    expect(checkpointHeadIsOpen(head(0, 50_000), 59_999)).toBe(true);
    expect(checkpointHeadIsOpen(head(0, 50_000), 60_000)).toBe(false);
    expect(checkpointHeadIsOpen(head(30_000, 30_000), 89_999)).toBe(true);
    expect(checkpointHeadIsOpen(head(30_000, 30_000), 90_000)).toBe(false);
  });

  it("seals a named head and an offline restore at once", () => {
    expect(checkpointHeadIsOpen({ ...head(0, 0), name: "Draft" }, 1)).toBe(false);
    expect(checkpointHeadIsOpen({ ...head(0, 0), restoredFrom: "01J" }, 1)).toBe(false);
  });
});

describe("decideCapture", () => {
  it("records nothing when the text did not change", () => {
    expect(
      decideCapture({
        text: "a\n",
        head: null,
        headContent: "a\n",
        previousContent: "a\n",
        now: 0,
      }),
    ).toEqual({ kind: "none" });
  });

  it("rewrites an open head from the checkpoint before it", () => {
    const step = decideCapture({
      text: "a\nb\nc\n",
      head: head(0, 10_000),
      headContent: "a\nb\n",
      previousContent: "a\n",
      now: 20_000,
    });
    expect(step.kind).toBe("update");
    if (step.kind === "update") expect(applyEditScript("a\n", step.script)).toBe("a\nb\nc\n");
  });

  it("drops an open head edited back to the checkpoint before it", () => {
    expect(
      decideCapture({
        text: "a\n",
        head: head(0, 10_000),
        headContent: "a\nb\n",
        previousContent: "a\n",
        now: 20_000,
      }),
    ).toEqual({ kind: "drop" });
  });

  it("appends after a sealed head, and always for a restore or a name", () => {
    const sealed = decideCapture({
      text: "a\nb\nc\n",
      head: head(0, 10_000),
      headContent: "a\nb\n",
      previousContent: "a\n",
      now: 71_000,
    });
    expect(sealed.kind).toBe("append");
    if (sealed.kind === "append") {
      expect(applyEditScript("a\nb\n", sealed.script)).toBe("a\nb\nc\n");
    }
    expect(
      decideCapture({
        text: "a\nb\n",
        head: head(0, 0),
        headContent: "a\nb\n",
        previousContent: "a\n",
        now: 1,
        forceAppend: true,
      }).kind,
    ).toBe("append");
  });
});

describe("scriptBetween", () => {
  it("falls back to a whole-file replace over the diff cap", () => {
    const from = Array.from({ length: 2500 }, (_, i) => `a${i}\n`).join("");
    const to = Array.from({ length: 2500 }, (_, i) => `b${i}\n`).join("");
    const script = scriptBetween(from, to);
    expect(script.ops.map((op) => op[0])).toEqual(["d", "i"]);
    expect(applyEditScript(from, script)).toBe(to);
  });

  it("replays a run from its base", () => {
    const texts = ["a\n", "a\nb\n", "b\n"];
    let previous = "";
    const rows = texts.map((text) => {
      const row = { script: scriptBetween(previous, text) };
      previous = text;
      return row;
    });
    expect(replayCheckpoints("", rows)).toEqual(texts);
  });
});

function planned(id: string, content: string, base = ""): PlannedCheckpoint {
  const script = scriptBetween(base, content);
  const row: VersionCheckpointRow = {
    checkpointId: id,
    runId: "run",
    nodeId: "fn-x",
    seq: 0,
    openedAt: 0,
    lastWriteAt: Date.UTC(2026, 11, 1),
    name: null,
    restoredFrom: null,
    sha256: "0".repeat(64),
    script,
    sizeBytes: content.length,
  };
  return { row, content, script };
}

describe("planCheckpointBatches", () => {
  it("cuts batches by JSON size and by count, in order", () => {
    const list = Array.from({ length: 7 }, (_, i) => planned(`c${i}`, `${"x".repeat(300)}${i}\n`));
    const bySize = planCheckpointBatches(list, { batchBytes: 512 + 800 });
    expect(bySize.flat().map((p) => p.row.checkpointId)).toEqual(
      list.map((p) => p.row.checkpointId),
    );
    expect(bySize.every((batch) => batch.length <= 2)).toBe(true);
    const byCount = planCheckpointBatches(list, { maxPerRequest: 3 });
    expect(byCount.map((batch) => batch.length)).toEqual([3, 3, 1]);
  });

  it("sends a checkpoint whose script alone does not fit as a blob", () => {
    const big = planned("big", `${"y".repeat(5000)}\n`);
    const [batch] = planCheckpointBatches([big], { batchBytes: 2048 });
    expect(batch![0]!.script).toBeNull();
    expect(wireCheckpoint(batch![0]!, "blob-1")).toMatchObject({ blobId: "blob-1" });
    expect(wireCheckpoint(planned("small", "a\n"), null)).toMatchObject({
      checkpointId: "small",
      clientTime: "2026-12-01T00:00:00.000Z",
      script: { v: 1 },
    });
  });
});
