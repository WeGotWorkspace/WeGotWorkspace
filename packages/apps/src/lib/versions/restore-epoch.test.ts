import { CollabHttpError, isServerDivergenceError } from "@/lib/collab/docs-collab-utils";
import { describe, expect, it, vi } from "vitest";
import { isEpochChangedError, RestoreBusyError, runRestoreWithEpochGuard } from "./restore-epoch";

const epochError = Object.assign(new Error("epoch_changed"), { status: 409 });

describe("restore epoch guard", () => {
  it("re-reads and recomputes once on 409 epoch_changed", async () => {
    const apply = vi.fn();
    const reread = vi.fn(async () => undefined);
    const save = vi.fn().mockRejectedValueOnce(epochError).mockResolvedValueOnce(undefined);
    await runRestoreWithEpochGuard({ apply, save, reread });
    expect(apply).toHaveBeenCalledTimes(2);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("throws other errors and a second refusal", async () => {
    const other = Object.assign(new Error("boom"), { status: 500 });
    await expect(
      runRestoreWithEpochGuard({
        apply: vi.fn(),
        save: vi.fn().mockRejectedValue(other),
        reread: vi.fn(),
      }),
    ).rejects.toBe(other);
    await expect(
      runRestoreWithEpochGuard({
        apply: vi.fn(),
        save: vi.fn().mockRejectedValue(epochError),
        reread: vi.fn(async () => undefined),
      }),
    ).rejects.toBe(epochError);
  });

  it("never runs during a compaction", async () => {
    const apply = vi.fn();
    await expect(
      runRestoreWithEpochGuard({ apply, save: vi.fn(), reread: vi.fn(), isCompacting: () => true }),
    ).rejects.toBeInstanceOf(RestoreBusyError);
    expect(apply).not.toHaveBeenCalled();
  });

  it("recognises the code", () => {
    expect(isEpochChangedError({ status: 409, code: "epoch_changed" })).toBe(true);
    expect(
      isEpochChangedError(new CollabHttpError("Stale epoch", 409, null, "epoch_changed")),
    ).toBe(true);
    expect(
      isServerDivergenceError(new CollabHttpError("Stale epoch", 409, null, "epoch_changed")),
    ).toBe(false);
    expect(isEpochChangedError({ status: 412, message: "epoch_changed" })).toBe(false);
  });
});
