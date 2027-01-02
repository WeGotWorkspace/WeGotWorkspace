import {
  type PageBox,
  type PageGeometry,
  contentHeight,
  pageGeometry,
} from "@/text-editor-core/src/text-editor-page-flow";
import { textEditorPageBox, type TextEditorPageSetup } from "@/lib/page-format";

/** The page engine's setup (`text-editor-page-engine.ts`): the page, its geometry, the root. */

/** Space between two pages on screen, in CSS px, and the 1px border drawn on each side of it. */
export const TEXT_EDITOR_PAGE_GAP_PX = 24;
export const TEXT_EDITOR_PAGE_GAP_BORDERS_PX = 2;

export const PAGINATION_CLASS = "rm-with-pagination";
const ENGINE_CLASS = "text-editor-page-engine";
/** Images are capped below one page of content, as the library does (`- 10`). */
const MAX_CHILD_SLACK_PX = 10;

export type PageEngineConfig = { setup: TextEditorPageSetup; enabled: boolean };

/**
 * The page for a page setup. Today every side has the same margin and there is no header or
 * footer; per-document margins, headers and footers (spec, "Later") only change this.
 */
export function textEditorPageLayout(setup: TextEditorPageSetup): PageBox {
  const { width, height, margin } = textEditorPageBox(setup);
  return {
    width,
    height,
    margins: { top: margin, right: margin, bottom: margin, left: margin },
    header: 0,
    footer: 0,
  };
}

export function textEditorPageGeometry(setup: TextEditorPageSetup): PageGeometry {
  return pageGeometry(
    textEditorPageLayout(setup),
    TEXT_EDITOR_PAGE_GAP_PX + TEXT_EDITOR_PAGE_GAP_BORDERS_PX,
  );
}

/**
 * The page box on the editor root: the same variables the library sets, which the page view's
 * CSS reads (`text-editor.css`). The class stays only while pages are on.
 */
function pageEngineVars(config: PageEngineConfig): Record<string, string> {
  const box = textEditorPageLayout(config.setup);
  const geometry = textEditorPageGeometry(config.setup);
  // The top padding holds the first header; the bottom one the last footer.
  const vars: Record<string, number> = {
    "--rm-page-width": box.width,
    "--rm-page-height": box.height,
    "--rm-margin-top": box.margins.top + box.header,
    "--rm-margin-bottom": box.margins.bottom + box.footer,
    "--rm-margin-left": box.margins.left,
    "--rm-margin-right": box.margins.right,
    "--rm-max-content-child-height": contentHeight(geometry) - MAX_CHILD_SLACK_PX,
    // The root ends at the last page's bottom: pages × period less one gap.
    "--page-engine-period": geometry.period,
    "--page-engine-gap": TEXT_EDITOR_PAGE_GAP_PX + TEXT_EDITOR_PAGE_GAP_BORDERS_PX,
  };
  return Object.fromEntries(Object.entries(vars).map(([name, px]) => [name, `${px}px`]));
}

/**
 * The root's page classes and variables as view attributes: on the root from its first render,
 * so the book is not restyled whole when the engine starts (a second on 1,000 pages).
 */
export function pageEngineRootAttributes(config: PageEngineConfig): Record<string, string> {
  if (!config.enabled) return {};
  const style = Object.entries(pageEngineVars(config))
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
  return { class: `${PAGINATION_CLASS} ${ENGINE_CLASS}`, style };
}

export function syncPageEngineRoot(dom: HTMLElement, config: PageEngineConfig): void {
  dom.classList.toggle(PAGINATION_CLASS, config.enabled);
  dom.classList.toggle(ENGINE_CLASS, config.enabled);
  // Only what differs: every write to a custom property on the root restyles the whole book.
  for (const [name, value] of Object.entries(pageEngineVars(config))) {
    if (dom.style.getPropertyValue(name) !== value) dom.style.setProperty(name, value);
  }
}

/** The content-box width, as a ResizeObserver reports it (`contentRect.width`). */
export function contentWidth(el: HTMLElement): number {
  if (typeof getComputedStyle !== "function") return 0;
  const style = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  return (
    el.getBoundingClientRect().width -
    px(style.paddingLeft) -
    px(style.paddingRight) -
    px(style.borderLeftWidth) -
    px(style.borderRightWidth)
  );
}
