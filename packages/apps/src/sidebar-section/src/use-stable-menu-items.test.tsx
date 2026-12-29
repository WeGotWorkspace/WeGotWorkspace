/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import { useStableMenuItems } from "@/sidebar-section/src/use-stable-menu-items";

const keyOf = (item: MenuItemProps, index: number) => `${index}:${String(item.label)}`;

describe("useStableMenuItems", () => {
  it("keeps a row's props while it looks the same, and its click calls the latest handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(
      ({ items }: { items: MenuItemProps[] }) => useStableMenuItems(items, keyOf),
      {
        initialProps: {
          items: [
            { label: "Inbox", selected: true, onClick: first, style: { "--d": 1 } as never },
            { label: "Sent", selected: false, onClick: first },
          ],
        },
      },
    );
    const [inbox, sent] = result.current!;

    rerender({
      items: [
        { label: "Inbox", selected: true, onClick: second, style: { "--d": 1 } as never },
        { label: "Sent", selected: true, onClick: second },
      ],
    });
    const [inboxAgain, sentAgain] = result.current!;
    expect(inboxAgain).toBe(inbox);
    expect(sentAgain).not.toBe(sent);
    expect(sentAgain.selected).toBe(true);

    inboxAgain.onClick?.();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
