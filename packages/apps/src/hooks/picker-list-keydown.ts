/**
 * Folder-picker keymap, kept apart from `list-item-focus` so the list apps that load that
 * module do not carry it: only the pickers (Drive's Move to dialog, Mail) import this.
 */
import { adjacentListItem, listItemFocusTarget, listItemIdOf } from "@/hooks/list-item-focus";

export type PickerListKeyHandlers = {
  /** Alt+↑: go up one level. Return false when there is no level above (the key is left alone). */
  goUp: () => boolean;
  /** ↑/↓ moved focus to this item. */
  choose: (id: string) => void;
  /** Enter on the focused item. */
  open: (id: string) => void;
};

/**
 * The suite keymap on a folder picker's listing (Drive, Mail): ↑/↓ move focus and choose,
 * Enter opens, Alt+↑ goes up one level. Attach to the element that holds the items.
 */
export function handlePickerListKeyDown(
  event: Pick<
    KeyboardEvent,
    "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "target" | "preventDefault"
  > & { currentTarget: Element },
  { goUp, choose, open }: PickerListKeyHandlers,
): void {
  if (event.key === "ArrowUp" && event.altKey) {
    if (goUp()) event.preventDefault();
    return;
  }
  const focusedId = listItemIdOf(event.target);
  const plain = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
  if (!focusedId || !plain) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = adjacentListItem(
      event.currentTarget,
      focusedId,
      event.key === "ArrowDown" ? 1 : -1,
    );
    const nextId = next?.getAttribute("data-list-item-id");
    if (!next || !nextId) return;
    listItemFocusTarget(next)?.focus();
    next.scrollIntoView({ block: "nearest" });
    choose(nextId);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    open(focusedId);
  }
}
