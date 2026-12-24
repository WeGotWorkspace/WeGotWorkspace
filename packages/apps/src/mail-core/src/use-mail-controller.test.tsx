import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMailAppBootstrap } from "@/lib/api/mock/mail-bootstrap";
import type { MailAPIOperations, MailThread, MailUIData } from "@/lib/models/mail-types";
import { useMailController } from "@/mail-core/src/use-mail-controller";

function stubMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

describe("useMailController thread bodies", () => {
  beforeEach(stubMatchMedia);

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
});
