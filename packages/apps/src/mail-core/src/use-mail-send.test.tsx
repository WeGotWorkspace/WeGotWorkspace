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
  it("brings back the opened draft and reopens the composer attached to it", () => {
    let threads: MailThread[] = [draftThread];
    const setThreads = vi.fn((update: (prev: MailThread[]) => MailThread[]) => {
      threads = update(threads);
    });
    const startCompose = vi.fn();
    let queued: { undo: () => void } | undefined;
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
        list: { queueMutation: (mutation: { undo: () => void }) => (queued = mutation) } as never,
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
    act(() => queued?.undo());
    expect(sendMessage).not.toHaveBeenCalled();
    expect(threads.some((t) => t.id === "d1")).toBe(true);
    expect(startCompose).toHaveBeenCalledWith(draft, "dialog", "d1");
  });
});
