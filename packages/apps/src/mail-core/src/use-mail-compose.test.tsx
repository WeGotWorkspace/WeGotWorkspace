/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MAIL_PREFS_DEFAULT } from "@/lib/mail-prefs";
import { MailError } from "@/lib/offline/mail/mail-error";
import { defaultMailLabels } from "@/mail-core/src/mail-labels";
import { useMailCompose } from "@/mail-core/src/use-mail-compose";

describe("useMailCompose without an account", () => {
  it("does not open a new draft or throw when the filter keeps no mailbox", () => {
    const shell = {
      L: {},
      prefs: {},
      signatures: [],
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

describe("useMailCompose: a draft that cannot be saved", () => {
  const account = {
    id: "me",
    kind: "personal",
    name: "Me",
    address: "me@example.test",
  };
  function opened(saveDraft: () => Promise<void>) {
    let threads: unknown[] = [];
    const setThreads = vi.fn((next: unknown) => {
      threads =
        typeof next === "function"
          ? (next as (prev: unknown[]) => unknown[])(threads)
          : (next as unknown[]);
    });
    const show = vi.fn();
    const shell = {
      L: defaultMailLabels,
      prefs: { ...MAIL_PREFS_DEFAULT, signReplies: false },
      signatures: [],
      data: { accounts: [account], mailboxes: [], threads: [] },
      mailboxes: [],
      session: { user: { displayName: "Me", email: "me@example.test" } },
      threads: [],
      setThreads,
      myEmails: [],
      show,
      showMutationError: vi.fn(),
      view: "mb:me:inbox",
      operations: { saveDraft: vi.fn(saveDraft) },
      clock: () => new Date("2026-12-24T08:00:00Z"),
    };
    const hook = renderHook(() =>
      useMailCompose({ shell: shell as never, list: { queueMutation: vi.fn() } as never }),
    );
    act(() => hook.result.current.openNew("me"));
    act(() =>
      hook.result.current.changeDraft({
        ...hook.result.current.composeStore.current!.draft,
        subject: "Written on the train",
        text: "Hello",
      }),
    );
    return { ...hook, show, threads: () => threads };
  }

  it("closing keeps the window open and says why when the save fails", async () => {
    const reason = "Saving a draft needs a connection on a shared device.";
    const { result, show, threads } = opened(() =>
      Promise.reject(new MailError("offline", reason)),
    );
    await act(() => result.current.closeCompose());
    expect(result.current.compose).not.toBeNull();
    expect(result.current.composeStore.current).toMatchObject({
      saveState: "failed",
      saveError: reason,
    });
    expect(show).not.toHaveBeenCalledWith(defaultMailLabels.toastDraftSaved);
    // The draft never reached Drafts: it does not stay listed there.
    expect(threads()).toEqual([]);
  });

  it("any other failure gets the general sentence", async () => {
    const { result } = opened(() => Promise.reject(new MailError("serverFail", "boom")));
    await act(() => result.current.closeCompose());
    expect(result.current.composeStore.current?.saveError).toBe(
      defaultMailLabels.composeSaveFailed,
    );
  });

  it("an autosave that went through says Draft saved, not Saving", async () => {
    vi.useFakeTimers();
    try {
      const { result } = opened(() => Promise.resolve());
      expect(result.current.composeStore.current?.saveState).toBe("saving");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      expect(result.current.composeStore.current?.saveState).toBe("saved");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save that ends after a newer change keeps saying Saving", async () => {
    vi.useFakeTimers();
    try {
      let finish: () => void = () => undefined;
      const { result } = opened(() => new Promise<void>((resolve) => (finish = resolve)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      act(() =>
        result.current.changeDraft({
          ...result.current.composeStore.current!.draft,
          text: "Hello again",
        }),
      );
      await act(async () => finish());
      expect(result.current.composeStore.current?.saveState).toBe("saving");
    } finally {
      vi.useRealTimers();
    }
  });

  it("text typed while the close-save runs is saved before the window closes", async () => {
    const finishers: Array<() => void> = [];
    const { result, show } = opened(() => new Promise<void>((resolve) => finishers.push(resolve)));
    let closing: Promise<void> = Promise.resolve();
    act(() => {
      closing = result.current.closeCompose();
    });
    act(() =>
      result.current.changeDraft({
        ...result.current.composeStore.current!.draft,
        text: "Typed meanwhile",
      }),
    );
    await act(async () => finishers[0]!());
    await act(async () => finishers[1]?.());
    await act(() => closing);
    expect(finishers).toHaveLength(2);
    expect(result.current.compose).toBeNull();
    expect(show).toHaveBeenCalledWith(defaultMailLabels.toastDraftSaved);
  });

  it("closing after a save that went through closes and says Draft saved", async () => {
    const { result, show } = opened(() => Promise.resolve());
    await act(() => result.current.closeCompose());
    expect(result.current.compose).toBeNull();
    expect(show).toHaveBeenCalledWith(defaultMailLabels.toastDraftSaved);
  });
});

describe("useMailCompose: reopening a stored draft", () => {
  it("keeps its Bcc, so the next save does not drop the recipients", () => {
    const shell = {
      L: defaultMailLabels,
      prefs: { ...MAIL_PREFS_DEFAULT, signReplies: false },
      signatures: [],
      data: { accounts: [], mailboxes: [], threads: [] },
      mailboxes: [],
      session: { user: { displayName: "Me", email: "me@example.test" } },
      threads: [],
      setThreads: vi.fn(),
      myEmails: [],
      show: vi.fn(),
      showMutationError: vi.fn(),
      view: "mb:me:drafts",
      operations: {},
      clock: () => new Date("2026-12-24T08:00:00Z"),
    };
    const { result } = renderHook(() =>
      useMailCompose({ shell: shell as never, list: { queueMutation: vi.fn() } as never }),
    );
    const thread = {
      id: "t1",
      accountId: "me",
      subject: "Plan",
      messages: [
        {
          id: "m1",
          from: { name: "Me", email: "me@example.test" },
          to: [{ name: "Ann", email: "ann@example.test" }],
          cc: [],
          bcc: [{ name: "Boss", email: "boss@example.test" }],
          date: "2026-12-24T07:00:00Z",
          body: ["Draft text"],
          attachments: [],
          unread: false,
          draft: true,
        },
      ],
    };
    act(() => result.current.editDraft(thread as never));
    expect(result.current.composeStore.current?.draft.bcc).toEqual([
      { name: "Boss", email: "boss@example.test" },
    ]);
  });
});
