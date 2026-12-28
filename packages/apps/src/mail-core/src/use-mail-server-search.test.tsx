import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailSearchPage } from "@/lib/models/mail-types";
import { parseMailSearch } from "@/mail-core/src/mail-search";
import {
  MAIL_SERVER_SEARCH_DELAY_MS,
  serverSearchOf,
  useMailServerSearch,
} from "@/mail-core/src/use-mail-server-search";

const page = (threadIds: string[], more = false): MailSearchPage => ({
  threadIds,
  cursor: more ? { me: threadIds.length } : null,
  incomplete: false,
  offline: false,
});

describe("useMailServerSearch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("searches the server once typing stops, not on every key", async () => {
    const searchMail = vi.fn(async () => page(["t1"]));
    const { result, rerender } = renderHook(
      ({ text }) => useMailServerSearch({ searchMail }, parseMailSearch(text)),
      { initialProps: { text: "q" } },
    );
    for (const text of ["qu", "quo", "quokka"]) {
      rerender({ text });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(searchMail).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAIL_SERVER_SEARCH_DELAY_MS);
    });
    expect(searchMail).toHaveBeenCalledTimes(1);
    expect(searchMail).toHaveBeenCalledWith(serverSearchOf(parseMailSearch("quokka")), null);
    expect([...result.current.hits]).toEqual(["t1"]);
    expect(result.current.pending).toBe(false);
  });

  it("asks for the rest on its own, and again a bounded number of times while incomplete", async () => {
    const incomplete = { ...page(["t3"]), incomplete: true };
    const searchMail = vi
      .fn()
      .mockResolvedValueOnce({ ...page(["t1"], true), incomplete: true })
      .mockResolvedValue(incomplete);
    const { result } = renderHook(() =>
      useMailServerSearch({ searchMail }, parseMailSearch("plan")),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAIL_SERVER_SEARCH_DELAY_MS + 100);
    });
    // First page, the next page, then two re-queries; never more.
    expect(searchMail).toHaveBeenCalledTimes(4);
    expect([...result.current.hits].sort()).toEqual(["t1", "t3"]);
    expect(result.current.pending).toBe(false);
  });

  it("asks for more and adds it; a new search starts over", async () => {
    const searchMail = vi
      .fn()
      .mockResolvedValueOnce(page(["t1"], true))
      .mockResolvedValueOnce(page(["t2"]))
      .mockResolvedValueOnce(page(["t9"]));
    const { result, rerender } = renderHook(
      ({ text }) => useMailServerSearch({ searchMail }, parseMailSearch(text)),
      { initialProps: { text: "plan" } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAIL_SERVER_SEARCH_DELAY_MS);
    });
    // The next page follows on its own.
    expect(searchMail).toHaveBeenLastCalledWith(expect.anything(), { me: 1 });
    expect([...result.current.hits].sort()).toEqual(["t1", "t2"]);
    expect(result.current.hasMore).toBe(false);

    rerender({ text: "budget" });
    expect(result.current.hits.size).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAIL_SERVER_SEARCH_DELAY_MS);
    });
    expect([...result.current.hits]).toEqual(["t9"]);
  });

  it("does not ask the server for a search only this device can check", async () => {
    const searchMail = vi.fn(async () => page([]));
    const { result } = renderHook(() =>
      useMailServerSearch({ searchMail }, parseMailSearch("tag:travel")),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAIL_SERVER_SEARCH_DELAY_MS * 2);
    });
    expect(searchMail).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);
  });
});

describe("serverSearchOf scopes", () => {
  it("sends Body words as text, the server has no body-only condition", () => {
    expect(serverSearchOf(parseMailSearch("wombat", "body"))?.terms).toEqual(["wombat"]);
    expect(serverSearchOf(parseMailSearch("priya", "from"))).toMatchObject({
      terms: [],
      from: ["priya"],
    });
  });
});
