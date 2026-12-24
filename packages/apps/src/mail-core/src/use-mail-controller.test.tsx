/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMailAppBootstrap } from "@/lib/api/mock/mail-bootstrap";
import type { MailAPIOperations, MailThread, MailUIData } from "@/lib/models/mail-types";
import { useMailController } from "@/mail-core/src/use-mail-controller";

vi.mock("@/hooks/use-workspace-list-keyboard-shortcuts", () => ({
  useWorkspaceListKeyboardShortcuts: () => undefined,
}));
vi.mock("@/mail-core/src/use-mail-shortcuts", () => ({ useMailShortcuts: () => undefined }));

vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}));

const thread = {
  id: "t1",
  accountId: "me",
  mailboxId: "me:inbox",
  subject: "Hi",
  messages: [],
  starred: false,
  tags: [],
  snoozedUntil: null,
};
const full = {
  accounts: [{ id: "me", kind: "personal", address: "me@example.test" }],
  mailboxes: [{ id: "me:inbox", accountId: "me", role: "inbox", name: "Inbox" }],
  threads: [thread],
  contacts: [],
} as unknown as MailUIData;
const none = { ...full, accounts: [], mailboxes: [], threads: [] } as unknown as MailUIData;

describe("useMailController through a filter that keeps no mailbox", () => {
  it("keeps the open thread when the mailbox comes back", () => {
    const onThreadChange = vi.fn();
    const session = { user: { displayName: "Me", email: "me@example.test" } } as never;
    const { result, rerender } = renderHook(
      ({ data }: { data: MailUIData }) =>
        useMailController({
          data,
          session,
          initialView: "mb:me:inbox",
          initialThreadId: "t1",
          now: new Date("2026-12-24T08:00:00Z"),
          onThreadChange,
        }),
      { initialProps: { data: full } },
    );
    expect(result.current.list.activeId).toBe("t1");
    rerender({ data: none });
    rerender({ data: full });
    expect(result.current.list.activeId).toBe("t1");
    expect(result.current.shell.view).toBe("mb:me:inbox");
    expect(onThreadChange).not.toHaveBeenCalledWith("");
  });
});

describe("useMailController thread bodies", () => {
  it("asks for an open conversation again once it is in the list (a reload opens it from the URL first)", async () => {
    const { data, session } = createMailAppBootstrap();
    const thread = data.threads[0] as MailThread;
    const loaded: MailThread = { ...thread, subject: `${thread.subject} (loaded)` };
    // Before the backend has its list it knows no conversation: the first answer is empty.
    let ready = false;
    const loadThread = vi.fn(async (id: string) => (ready && id === thread.id ? loaded : null));
    const operations = { loadThread } as unknown as MailAPIOperations;
    const empty: MailUIData = { ...data, threads: [] };

    const { result, rerender } = renderHook(
      ({ current }: { current: MailUIData }) =>
        useMailController({
          data: current,
          session,
          operations,
          initialThreadId: thread.id,
          initialView: "all",
        }),
      { initialProps: { current: empty } },
    );
    expect(result.current.list.activeThreadId).toBe(thread.id);

    ready = true;
    await act(async () => rerender({ current: data }));

    await waitFor(() =>
      expect(result.current.shell.threads.find((item) => item.id === thread.id)?.subject).toBe(
        loaded.subject,
      ),
    );
    expect(loadThread).toHaveBeenCalledWith(thread.id);
  });

  it("asks again when a filter change copies the previews over a loaded body", async () => {
    const { data, session } = createMailAppBootstrap();
    const thread = data.threads[0] as MailThread;
    const loaded: MailThread = { ...thread, messages: thread.messages.map((m) => ({ ...m })) };
    const loadThread = vi.fn(async () => loaded);
    const operations = { loadThread } as unknown as MailAPIOperations;

    const { rerender } = renderHook(
      ({ current }: { current: MailUIData }) =>
        useMailController({
          data: current,
          session,
          operations,
          initialThreadId: thread.id,
          initialView: "all",
        }),
      { initialProps: { current: data } },
    );
    await waitFor(() => expect(loadThread).toHaveBeenCalledTimes(1));

    // The scoped copy carries the list previews again, as a Team/Project filter change does.
    await act(async () =>
      rerender({
        current: {
          ...data,
          threads: data.threads.map((item) => ({ ...item, messages: [...item.messages] })),
        },
      }),
    );
    await waitFor(() => expect(loadThread).toHaveBeenCalledTimes(2));
  });

  it("keeps a local edit to the open conversation without asking again", async () => {
    const { data, session } = createMailAppBootstrap();
    const thread = data.threads[0] as MailThread;
    const loaded: MailThread = { ...thread, messages: thread.messages.map((m) => ({ ...m })) };
    const loadThread = vi.fn(async () => loaded);
    const operations = { loadThread } as unknown as MailAPIOperations;

    const { result } = renderHook(() =>
      useMailController({
        data,
        session,
        operations,
        initialThreadId: thread.id,
        initialView: "all",
      }),
    );
    await waitFor(() => expect(loadThread).toHaveBeenCalledTimes(1));

    const local = { ...thread.messages[0], id: "local-reply" } as MailThread["messages"][number];
    await act(async () =>
      result.current.shell.setThreads((prev) =>
        prev.map((item) =>
          item.id === thread.id ? { ...item, messages: [...item.messages, local] } : item,
        ),
      ),
    );
    await act(async () => {});

    expect(loadThread).toHaveBeenCalledTimes(1);
    const open = result.current.shell.threads.find((item) => item.id === thread.id);
    expect(open?.messages.map((m) => m.id)).toContain("local-reply");
  });
});
