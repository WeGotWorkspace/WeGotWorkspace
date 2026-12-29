import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AccountRead } from "@/lib/api/wgw/shared-account-read";
import { ProjectsSync } from "@/lib/projects/projects-sync";
import type { ProjectsStore } from "@/lib/projects/projects-store";

function fakeSettings(groups: unknown[]) {
  const listeners = new Set<(json: Record<string, unknown>) => void>();
  return {
    read: vi.fn(async (): Promise<AccountRead> => ({ ok: true, status: 200, json: { groups } })),
    subscribe(listener: (json: Record<string, unknown>) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(json: Record<string, unknown>) {
      for (const listener of listeners) listener(json);
    },
  };
}

const team = { id: "principals/groups/team", displayName: "Team" };

async function mount(groups: unknown[]) {
  const settings = fakeSettings(groups);
  const load = vi.fn(async () => true);
  const store = { load } as unknown as ProjectsStore;
  render(<ProjectsSync store={store} settings={settings} />);
  await act(async () => {
    await Promise.resolve();
  });
  load.mockClear();
  return { settings, load };
}

describe("ProjectsSync", () => {
  it("does not reload the Projects for a profile-only settings change", async () => {
    const { settings, load } = await mount([team]);
    act(() => settings.emit({ groups: [team], displayName: "Alice Writer" }));
    expect(load).not.toHaveBeenCalled();
  });

  it("reloads the Projects once when the Teams change", async () => {
    const { settings, load } = await mount([team]);
    const joined = [team, { id: "principals/groups/design", displayName: "Design" }];
    act(() => settings.emit({ groups: joined }));
    act(() => settings.emit({ groups: joined, displayName: "Alice Writer" }));
    expect(load).toHaveBeenCalledTimes(1);
  });
});
