import { useStableItems } from "@/lib/use-stable-items";
import type { MenuItemProps } from "@/menu-item/src/menu-item";

/**
 * Sidebar rows as props that stay the same object while the row looks the same, so a memoised
 * row renders again only when its label, icon, badge, selection or drop state changes.
 */
export function useStableMenuItems(
  items: readonly MenuItemProps[] | undefined,
  keyOf: (item: MenuItemProps, index: number) => string,
): MenuItemProps[] | undefined {
  return useStableItems(items, keyOf);
}
