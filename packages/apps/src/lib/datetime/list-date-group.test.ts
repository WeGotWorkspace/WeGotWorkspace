import { describe, expect, it } from "vitest";
import { listDateGroup } from "@/lib/datetime/list-date-group";

const now = new Date(2026, 11, 28, 10, 0); // Mon 28 Dec 2026, local time
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const key = (ms: number) => listDateGroup(ms, now).key;

describe("listDateGroup", () => {
  it("names today, yesterday and the five days before as last week", () => {
    expect(key(at(2026, 12, 28, 0))).toBe("today");
    expect(key(at(2026, 12, 29))).toBe("today");
    expect(key(at(2026, 12, 27, 23))).toBe("yesterday");
    expect(key(at(2026, 12, 22))).toBe("last-week");
    expect(key(at(2026, 12, 21))).toBe("month-2026-12");
  });

  it("names a month for twelve months back, then a year", () => {
    expect(key(at(2026, 1, 3))).toBe("month-2026-1");
    expect(key(at(2025, 12, 31))).toBe("year-2025");
    expect(key(at(2019, 6, 1))).toBe("year-2019");
  });

  it("keeps a month of the year before inside the twelve, with its year in the label", () => {
    const march = new Date(2027, 2, 15);
    const group = listDateGroup(at(2026, 4, 10), march);
    expect(group.key).toBe("month-2026-4");
    expect(group.label).toMatch(/2026/);
    expect(listDateGroup(at(2026, 3, 10), march).key).toBe("year-2026");
  });

  it("labels in words, capitalised", () => {
    const today = listDateGroup(at(2026, 12, 28), now).label;
    expect(today.charAt(0)).toBe(today.charAt(0).toLocaleUpperCase());
    expect(listDateGroup(at(2024, 5, 1), now).label).toBe("2024");
  });
});
