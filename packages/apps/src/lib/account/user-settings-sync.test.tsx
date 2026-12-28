import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UserSettingsSync } from "@/lib/account/user-settings-sync";
import type { AccountRead } from "@/lib/api/wgw/shared-account-read";

function fakeHub() {
  const rings = new Set<(states: Record<string, string>, accountId: string) => unknown>();
  return {
    connected: true,
    types: [] as string[],
    subscribe(types: string[], listener: (states: Record<string, string>, id: string) => unknown) {
      this.types = types;
      rings.add(listener);
      return () => rings.delete(listener);
    },
    subscribeStatus: () => () => undefined,
    async ring(states: Record<string, string>) {
      const results: unknown[] = [];
      for (const listener of rings) results.push(await listener(states, "alice"));
      return results;
    },
  };
}

describe("UserSettingsSync", () => {
  it("reads UserSettings again for the state a ring brings", async () => {
    const hub = fakeHub();
    const read = {
      refreshForState: vi.fn(async (_state: string): Promise<AccountRead> => ({
        ok: true,
        status: 200,
        json: {},
      })),
    };
    render(<UserSettingsSync read={read} enabled hub={hub} />);
    expect(hub.types).toEqual(["UserSettings"]);
    expect(await hub.ring({ UserSettings: "s2" })).toEqual([true]);
    expect(read.refreshForState).toHaveBeenCalledWith("s2");
  });

  it("reports a failed read so the hub can try again", async () => {
    const hub = fakeHub();
    const read = {
      refreshForState: vi.fn(async (_state: string): Promise<AccountRead> => ({
        ok: false,
        status: 503,
      })),
    };
    render(<UserSettingsSync read={read} enabled hub={hub} />);
    expect(await hub.ring({ UserSettings: "s3" })).toEqual([false]);
  });

  it("subscribes to nothing while signed out", () => {
    const hub = fakeHub();
    const read = { refreshForState: vi.fn() };
    render(<UserSettingsSync read={read} enabled={false} hub={hub} />);
    expect(hub.types).toEqual([]);
    expect(read.refreshForState).not.toHaveBeenCalled();
  });
});
