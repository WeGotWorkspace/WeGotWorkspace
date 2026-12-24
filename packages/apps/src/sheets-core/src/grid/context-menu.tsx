import { useEffect, useRef } from "react";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";

export type MenuItem =
  | { id: string; label: string; shortcut?: string; disabled?: boolean; onSelect: () => void }
  | "sep";

const CONTENT_CLASS = "sheet-grid-context-menu";

/**
 * The grid's cell / row / column menu on the suite `DropdownMenu`, opened at a point
 * (right click, long-press, Shift+F10 or the Menu key). The spike's own menu is gone;
 * its long-press guard stays: lifting the finger after a long-press can land as a click
 * on the item that opened under it, so a pointer choice counts only once a press started
 * inside the menu. Keyboard choices always count.
 */
export function ContextMenu({
  x,
  y,
  items,
  onClose,
  label,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: (refocus: boolean) => void;
  label: string;
}) {
  const pressedInside = useRef(false);
  const pressedOutside = useRef(false);
  const keyAt = useRef(0);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const inside = (event.target as Element | null)?.closest?.(`.${CONTENT_CLASS}`);
      if (inside) pressedInside.current = true;
      else pressedOutside.current = true;
    };
    const onKeyDown = () => {
      keyAt.current = performance.now();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  const entries: DropdownMenuEntry[] = items.map((item, index) =>
    item === "sep"
      ? { type: "separator", id: `sep${index}` }
      : ({
          id: item.id,
          label: item.label,
          disabled: item.disabled,
          badge: item.shortcut ? (
            <kbd className="sheet-grid-context-menu__kbd">{item.shortcut}</kbd>
          ) : undefined,
          "data-menu-id": item.id,
          onClick: () => {
            const byKey = performance.now() - keyAt.current < 600;
            if (!pressedInside.current && !byKey) return;
            onClose(true);
            item.onSelect();
          },
        } as DropdownMenuEntry),
  );

  return (
    <DropdownMenu
      open
      align="start"
      sideOffset={2}
      contentClassName={CONTENT_CLASS}
      items={entries}
      onOpenChange={(open) => {
        if (!open) onClose(!pressedOutside.current);
      }}
      // The grid puts focus back itself (onClose → focusGrid); Radix would aim at the hidden anchor.
      onCloseAutoFocus={(event) => event.preventDefault()}
      trigger={
        <button
          type="button"
          tabIndex={-1}
          aria-label={label}
          className="sheet-grid-context-menu__anchor"
          style={{
            position: "fixed",
            left: x,
            top: y,
            width: 1,
            height: 1,
            padding: 0,
            border: 0,
            opacity: 0,
          }}
        />
      }
    />
  );
}
