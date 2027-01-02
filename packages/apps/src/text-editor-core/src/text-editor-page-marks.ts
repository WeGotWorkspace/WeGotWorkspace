/**
 * The attributes the page engine puts on the editor's DOM, and removing its drawing for print.
 * Kept apart from the engine so print and other code can read them without loading it: the
 * engine itself loads only where pages are drawn (`text-editor-pagination.ts`).
 */

/** A float the engine puts before a line it moves to the next page. */
export const PAGE_SPACER_ATTR = "data-page-engine-spacer";
/** On a box the engine moved to the next page with a margin: the px it added. */
export const PAGE_PUSH_ATTR = "data-page-push";
/** On a block whose first box the engine moved down with top padding: the px it added. */
export const PAGE_PAD_ATTR = "data-page-pad";
/** On a forced break: the px it is pulled up against the block before it. */
export const PAGE_PULL_ATTR = "data-page-pull";
/** Any element the engine adds to the editor (spacers, page chrome): not a block. */
export const PAGE_WIDGET_ATTR = "data-page-engine-widget";

/**
 * A print copy of a page view without the engine's drawing: print paginates by itself
 * (`@page`), so the page ends, the line spacers and the pushes go. The decorations' styles are
 * inline and `!important`, which no print stylesheet can override.
 */
export function stripPageEngineDrawing(root: ParentNode): void {
  root.querySelectorAll(`[${PAGE_WIDGET_ATTR}]`).forEach((el) => el.remove());
  root.querySelectorAll<HTMLElement>(`[${PAGE_PUSH_ATTR}]`).forEach((el) => {
    el.style.removeProperty("margin-top");
    el.removeAttribute(PAGE_PUSH_ATTR);
  });
  root.querySelectorAll<HTMLElement>(`[${PAGE_PAD_ATTR}]`).forEach((el) => {
    el.style.removeProperty("padding-top");
    el.style.removeProperty("margin-top");
    el.removeAttribute(PAGE_PAD_ATTR);
  });
  root.querySelectorAll<HTMLElement>(`[${PAGE_PULL_ATTR}]`).forEach((el) => {
    for (const name of ["--page-break-fill", "--page-break-pull", "--page-break-label-shift"]) {
      el.style.removeProperty(name);
    }
    el.removeAttribute(PAGE_PULL_ATTR);
  });
}
