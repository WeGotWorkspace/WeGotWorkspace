import { expect, waitFor } from "storybook/test";

/** The grid's ⌘ on a Mac, Ctrl elsewhere (user-event key name). */
export const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control";

/** Play-test helpers for the spike grid (ported from the spike's Playwright helpers). */

export function gridIn(root: HTMLElement): HTMLElement {
  const grid = root.querySelector<HTMLElement>('[data-testid="grid"]');
  if (!grid) throw new Error("no grid");
  return grid;
}

export function cellAt(root: HTMLElement, r: number, c: number): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[role="gridcell"][id$="-cell-${r}-${c}"]`);
}

/** Shown text: the focused cell (cell focus model) draws its text from data-text. */
export function cellText(root: HTMLElement, r: number, c: number): string {
  const el = cellAt(root, r, c);
  return el?.getAttribute("data-text") ?? el?.textContent ?? "";
}

export async function expectCellText(
  root: HTMLElement,
  r: number,
  c: number,
  text: string | RegExp,
) {
  await waitFor(() =>
    typeof text === "string"
      ? expect(cellText(root, r, c)).toBe(text)
      : expect(cellText(root, r, c)).toMatch(text),
  );
}

function centre(el: Element) {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

function pointer(target: Element, type: string, x: number, y: number, init: PointerEventInit = {}) {
  const down = type === "pointerdown" || type === "pointermove";
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: type === "pointermove" ? -1 : 0,
      buttons: down ? 1 : 0,
      ...init,
    }),
  );
}

/** A real-coordinates click (the grid hit-tests client x/y). */
export async function clickCell(
  root: HTMLElement,
  r: number,
  c: number,
  init: PointerEventInit = {},
) {
  const el = await waitFor(() => {
    const found = cellAt(root, r, c);
    if (!found) throw new Error(`cell ${r},${c} not rendered`);
    return found;
  });
  const { x, y } = centre(el);
  pointer(el, "pointerdown", x, y, init);
  pointer(el, "pointerup", x, y, init);
  el.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      detail: 1,
      ...init,
    }),
  );
}

/** Press and release on one element (a checkbox, say) like a finger or mouse; `init` sets the pointer type. */
export function pressOn(el: Element, init: PointerEventInit = {}) {
  const { x, y } = centre(el);
  pointer(el, "pointerdown", x, y, init);
  pointer(el, "pointerup", x, y, init);
  el.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }),
  );
}

/** Press, move in steps, release: drag from one element's centre to a point. */
export async function drag(
  from: Element,
  to: { x: number; y: number },
  init: PointerEventInit = {},
) {
  const a = centre(from);
  pointer(from, "pointerdown", a.x, a.y, init);
  const steps = 4;
  for (let i = 1; i <= steps; i += 1) {
    const x = a.x + ((to.x - a.x) * i) / steps;
    const y = a.y + ((to.y - a.y) * i) / steps;
    pointer(from, "pointermove", x, y, init);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  pointer(from, "pointerup", to.x, to.y, init);
}

export function centreOf(el: Element) {
  return centre(el);
}

export function nameBox(root: HTMLElement): HTMLInputElement {
  const box = root.querySelector<HTMLInputElement>('[data-testid="namebox"]');
  if (!box) throw new Error("no name box");
  return box;
}

/** What has focus while navigating: the active gridcell (cell model) or the grid input. */
export function focusHolder(root: HTMLElement): HTMLElement {
  return (
    root.querySelector<HTMLElement>('[data-testid="focus-cell"]') ??
    (root.querySelector<HTMLElement>('[data-testid="cell-input"]') as HTMLElement)
  );
}
