/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { emptyMailDraft } from "@/mail-core/src/mail-compose-model";
import {
  createMailComposeStore,
  useMailComposeSession,
  useMailComposeView,
} from "@/mail-core/src/mail-compose-store";

function openStore() {
  const store = createMailComposeStore();
  store.set({
    draft: emptyMailDraft("me"),
    draftThreadId: null,
    saveState: "idle",
    saveError: null,
    sessionKey: "s1",
  });
  return store;
}

describe("mail compose store", () => {
  it("keeps the window's view when only the text changes, and the store has the latest text", () => {
    const store = openStore();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useMailComposeView(store);
    });
    const first = result.current;
    act(() =>
      store.set(
        (prev) => prev && { ...prev, draft: { ...prev.draft, html: "<p>a</p>", text: "a" } },
      ),
    );
    expect(result.current).toBe(first);
    expect(renders).toBe(1);
    expect(store.current?.draft.text).toBe("a");

    act(() => store.set((prev) => prev && { ...prev, draft: { ...prev.draft, subject: "Hi" } }));
    expect(result.current?.draft.subject).toBe("Hi");
    expect(result.current?.draft.text).toBe("a");

    act(() =>
      store.set((prev) => prev && { ...prev, saveState: "failed", saveError: "No room" }),
    );
    expect(result.current?.saveError).toBe("No room");
  });

  it("gives the workspace a new session only when a draft opens, closes or changes From", () => {
    const store = openStore();
    const { result } = renderHook(() => useMailComposeSession(store));
    const first = result.current;
    act(() =>
      store.set(
        (prev) => prev && { ...prev, saveState: "saving", draft: { ...prev.draft, text: "x" } },
      ),
    );
    expect(result.current).toBe(first);
    act(() =>
      store.set((prev) => prev && { ...prev, draft: { ...prev.draft, accountId: "team" } }),
    );
    expect(result.current).toEqual({ sessionKey: "s1", accountId: "team" });
    act(() => store.set(null));
    expect(result.current).toBeNull();
  });
});
