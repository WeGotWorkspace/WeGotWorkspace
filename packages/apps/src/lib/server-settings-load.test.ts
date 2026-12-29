import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/offline/core/browser-online", () => ({ getConnectivitySnapshot: () => true }));

import { loadServerSettings } from "@/lib/server-settings-load";

function run(read: () => Promise<string[]>, quiet = true) {
  const apply = vi.fn();
  const setPhase = vi.fn();
  const result = loadServerSettings({
    quiet,
    requestRef: { current: 0 },
    read,
    isDirty: () => false,
    isOffline: () => false,
    setPhase,
    apply,
  });
  return { result, apply, setPhase };
}

describe("loadServerSettings", () => {
  it("resolves true and applies the value when the read succeeds", async () => {
    const { result, apply } = run(async () => ["a"]);
    await expect(result).resolves.toBe(true);
    expect(apply).toHaveBeenCalledWith(["a"]);
  });

  it("resolves false on a failed quiet read, without showing an error (#3229)", async () => {
    const { result, apply, setPhase } = run(async () => {
      throw new Error("down");
    });
    await expect(result).resolves.toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(setPhase).not.toHaveBeenCalled();
  });

  it("resolves false and shows the error on a failed loud read", async () => {
    const { result, setPhase } = run(async () => {
      throw new Error("down");
    }, false);
    await expect(result).resolves.toBe(false);
    expect(setPhase).toHaveBeenLastCalledWith("error");
  });
});
