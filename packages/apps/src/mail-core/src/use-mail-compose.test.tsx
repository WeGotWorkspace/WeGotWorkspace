/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMailCompose } from "@/mail-core/src/use-mail-compose";

describe("useMailCompose without an account", () => {
  it("does not open a new draft or throw when the filter keeps no mailbox", () => {
    const shell = {
      L: {},
      prefs: {},
      data: { accounts: [], mailboxes: [], threads: [] },
      mailboxes: [],
      session: { user: { displayName: "Me", email: "me@example.test" } },
      threads: [],
      setThreads: vi.fn(),
      myEmails: [],
      show: vi.fn(),
      showMutationError: vi.fn(),
      view: "mb:me:inbox",
      operations: {},
      clock: () => new Date("2026-12-24T08:00:00Z"),
    };
    const { result } = renderHook(() =>
      useMailCompose({ shell: shell as never, list: { queueMutation: vi.fn() } as never }),
    );
    expect(() => act(() => result.current.openNew())).not.toThrow();
    expect(result.current.compose).toBeNull();
  });
});
