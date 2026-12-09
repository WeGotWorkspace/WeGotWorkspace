// Which sheets are listed, hidden or open (#2657), kept out of the workspace component.
import type { SheetsNavItem } from "./sheets-sheet-nav";

type BookLike = {
  sheetIds(): string[];
  view(id: string): { hidden?: boolean; name?: string; tabColor?: string } | null | undefined;
};

/**
 * Hidden sheets (YCSV `hidden`) are left out of the list and cannot be the open sheet. When a
 * file has every sheet hidden, the first one is mounted as a view (so the shell works) but is
 * not listed as a visible tab; all of them stay in the Hidden list to show again.
 */
export function splitSheets(book: BookLike) {
  const allIds = book.sheetIds();
  const ids = allIds.filter((id) => !book.view(id)?.hidden);
  const hiddenIds = allIds.filter((id) => book.view(id)?.hidden);
  const mountIds = ids.length > 0 ? ids : allIds;
  const navItems = navItemsOf(book, ids);
  return {
    allIds,
    ids,
    hiddenIds,
    mountIds,
    navItems,
    hiddenNavItems: navItemsOf(book, hiddenIds),
  };
}

function navItemsOf(book: BookLike, ids: string[]): SheetsNavItem[] {
  return ids.map((id) => {
    const sheetView = book.view(id);
    return { id, name: sheetView?.name ?? id, tabColor: sheetView?.tabColor };
  });
}
