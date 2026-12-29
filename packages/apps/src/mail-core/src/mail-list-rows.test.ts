import { describe, expect, it } from "vitest";
import type { MailThread } from "@/lib/models/mail-types";
import { mailListRows } from "@/mail-core/src/mail-list-model";

const now = new Date(2026, 11, 28, 10, 0).getTime();
const thread = (id: string, date: Date, snoozedUntil: string | null = null) =>
  ({ id, snoozedUntil, messages: [{ id: `${id}m`, date: date.toISOString() }] }) as MailThread;

describe("mailListRows", () => {
  it("opens each run of conversations in one date group with a header", () => {
    const rows = mailListRows(
      [
        thread("a", new Date(2026, 11, 28, 9)),
        thread("b", new Date(2026, 11, 28, 8)),
        thread("c", new Date(2026, 11, 27, 9)),
        thread("d", new Date(2026, 10, 3)),
        thread("e", new Date(2024, 4, 1)),
      ],
      now,
    );
    expect(rows.map((row) => row.key)).toEqual([
      "group:today",
      "a",
      "b",
      "group:yesterday",
      "c",
      "group:month-2026-11",
      "d",
      "group:year-2024",
      "e",
    ]);
  });

  it("files a woken snooze under when it came back, as the list sorts it", () => {
    const woken = thread("w", new Date(2026, 9, 1), new Date(2026, 11, 28, 7).toISOString());
    expect(mailListRows([woken], now)[0]).toMatchObject({ kind: "header", key: "group:today" });
  });

  it("gives a reopened group a header key of its own", () => {
    const rows = mailListRows(
      [
        thread("a", new Date(2026, 11, 28, 9)),
        thread("b", new Date(2026, 11, 27, 9)),
        thread("c", new Date(2026, 11, 28, 8)),
      ],
      now,
    );
    const keys = rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("group:today:1");
  });
});
