import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  mergeAvailabilityRows,
  useFetchedAvailabilityWeeks,
} from "@/calendar-core/src/use-fetched-availability-weeks";
import type { AvailabilityWeek } from "@/lib/offline/calendars/availability-cache";

const WEEK = "2026-11-09T00:00:00Z";
const week = (username: string, fetchedAt: number, version = "v1"): AvailabilityWeek => ({
  username,
  weekStart: WEEK,
  periods: [],
  complete: true,
  version,
  fetchedAt,
});
const member = (id: string, version = "v1") => ({ id, name: id, isSelf: false, version });

describe("mergeAvailabilityRows", () => {
  it("keeps the later fetch per person and week, and only what was asked for", () => {
    const fetched = new Map([
      [`alice\u0000${WEEK}`, week("alice", 20)],
      [`bob\u0000${WEEK}`, week("bob", 5)],
      [`carol\u0000${WEEK}`, week("carol", 1)],
    ]);
    const rows = mergeAvailabilityRows(
      [week("alice", 10), week("bob", 10)],
      fetched,
      ["alice", "bob"],
      [WEEK],
    );
    expect(rows.map((row) => [row.username, row.fetchedAt])).toEqual([
      ["alice", 20],
      ["bob", 10],
    ]);
  });
});

describe("useFetchedAvailabilityWeeks", () => {
  it("paints remembered weeks with nothing cached", () => {
    const { result } = renderHook(() => useFetchedAvailabilityWeeks("viewer"));
    result.current.remember([week("alice", 1)], [member("alice")]);
    expect(result.current.overlay([], ["alice"], [WEEK])).toHaveLength(1);
  });

  it("drops a late answer made at an older version, and weeks of a changed version", () => {
    const { result } = renderHook(() => useFetchedAvailabilityWeeks("viewer"));
    result.current.remember([week("alice", 1, "v1")], [member("alice", "v2")]);
    expect(result.current.overlay([], ["alice"], [WEEK])).toHaveLength(0);

    result.current.remember(
      [week("alice", 2, "v2"), week("bob", 2)],
      [member("alice", "v2"), member("bob")],
    );
    result.current.keepCurrent([member("alice", "v3"), member("bob")]);
    expect(result.current.overlay([], ["alice", "bob"], [WEEK]).map((row) => row.username)).toEqual(
      ["bob"],
    );
    result.current.forget(["bob"]);
    expect(result.current.overlay([], ["alice", "bob"], [WEEK])).toHaveLength(0);
  });

  it("forgets everything when another account signs in", () => {
    const { result, rerender } = renderHook(({ viewer }) => useFetchedAvailabilityWeeks(viewer), {
      initialProps: { viewer: "one" },
    });
    result.current.remember([week("alice", 1)], [member("alice")]);
    rerender({ viewer: "two" });
    expect(result.current.overlay([], ["alice"], [WEEK])).toHaveLength(0);
  });
});
