/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MailThread } from "@/lib/models/mail-types";
import type { MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import { useMailSend } from "@/mail-core/src/use-mail-send";

const draft: MailComposeDraft = {
  accountId: "a",
  mode: "new",
  to: [{ email: "bob@example.test" }],
  cc: [],
  bcc: [],
  subject: "Hi",
  html: "<p>Hi</p>",
  text: "Hi",
  attachments: [],
};

const draftThread: MailThread = {
  id: "d1",
  accountId: "a",
  mailboxId: "a:drafts",
  subject: "Hi",
  messages: [],
  starred: false,
  tags: [],
  snoozedUntil: null,
};

describe("useMailSend undo", () => {
  it("brings back the opened draft and reopens the composer attached to it", async () => {
    let threads: MailThread[] = [draftThread];
    const setThreads = vi.fn((update: (prev: MailThread[]) => MailThread[]) => {
      threads = update(threads);
    });
    const startCompose = vi.fn();
    let queued: { undo: () => void | Promise<void> } | undefined;
    const sendMessage = vi.fn();
    const { result } = renderHook(() =>
      useMailSend({
        shell: {
          L: {},
          operations: { sendMessage },
          threads,
          setThreads,
          clock: () => new Date("2026-12-24T08:00:00Z"),
          show: vi.fn(),
          showMutationError: vi.fn(),
        } as never,
        list: {
          queueMutation: (mutation: { undo: () => void | Promise<void> }) => (queued = mutation),
        } as never,
        composeRef: { current: { draft, draftThreadId: "d1" } } as never,
        clearSaveTimer: vi.fn(),
        startCompose,
        endCompose: vi.fn(),
        accountAddress: () => ({ email: "me@example.test" }),
      }),
    );
    act(() => {
      result.current();
    });
    expect(threads.some((t) => t.id === "d1")).toBe(false);
    await act(async () => queued?.undo());
    expect(sendMessage).not.toHaveBeenCalled();
    expect(threads.some((t) => t.id === "d1")).toBe(true);
    expect(startCompose).toHaveBeenCalledWith(draft, "dialog", "d1");
  });
});

describe("useMailSend hold", () => {
  const setup = () => {
    const release = vi.fn(async () => {});
    const cancel = vi.fn(async () => {});
    const holdMessage = vi.fn(() => ({ release, cancel }));
    const sendMessage = vi.fn();
    const startCompose = vi.fn();
    let queued: { execute: () => Promise<void>; undo: () => void | Promise<void> } | undefined;
    const { result } = renderHook(() =>
      useMailSend({
        shell: {
          L: {},
          operations: { sendMessage, holdMessage },
          threads: [],
          setThreads: vi.fn(),
          clock: () => new Date("2026-12-24T08:00:00Z"),
          show: vi.fn(),
          showMutationError: vi.fn(),
        } as never,
        list: { queueMutation: (mutation: typeof queued) => (queued = mutation) } as never,
        composeRef: { current: { draft, draftThreadId: null } } as never,
        clearSaveTimer: vi.fn(),
        startCompose,
        endCompose: vi.fn(),
        accountAddress: () => ({ email: "me@example.test" }),
      }),
    );
    act(() => {
      result.current();
    });
    return { holdMessage, sendMessage, release, cancel, startCompose, queued: () => queued! };
  };

  it("stores the send when Send is pressed, before Undo ends", () => {
    const { holdMessage, sendMessage, release } = setup();
    expect(holdMessage).toHaveBeenCalledTimes(1);
    expect(holdMessage.mock.calls[0]).toEqual([expect.objectContaining({ subject: "Hi" })]);
    expect(release).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("releases the held send when Undo ends", async () => {
    const { release, cancel, sendMessage, queued } = setup();
    await act(() => queued().execute());
    expect(release).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("removes the held send on Undo", async () => {
    const { release, cancel, queued } = setup();
    await act(async () => queued().undo());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });

  it("reopens the composer only once the cancel has settled", async () => {
    const { cancel, startCompose, queued } = setup();
    let settle = () => {};
    cancel.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    let undone: Promise<void> | void;
    await act(async () => {
      undone = queued().undo();
    });
    expect(startCompose).not.toHaveBeenCalled();
    await act(async () => {
      settle();
      await undone;
    });
    expect(startCompose).toHaveBeenCalledTimes(1);
  });
});
