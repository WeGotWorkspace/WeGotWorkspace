/** The share of a tile that must be on screen for it to count as shown. */
export const MEET_SHOWN_RATIO = 0.01;

/**
 * The share of `element` that is on screen: inside the window and every
 * ancestor that clips overflow (and, with `bottomInset`, above that band at
 * the bottom of `root`). 0 for an element with no size, one not in the
 * document, or one inside a hidden ancestor.
 */
export function meetVisibleShare(
  element: Element,
  root: Element | null = null,
  bottomInset = 0,
): number {
  if (!element.isConnected) return 0;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return 0;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, 0);
  let right = Math.min(rect.right, window.innerWidth);
  let bottom = Math.min(rect.bottom, window.innerHeight);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden") return 0;
    if (style.contentVisibility === "hidden") return 0;
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = parent.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom - (parent === root ? bottomInset : 0));
  }
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return (width * height) / (rect.width * rect.height);
}

/** The attribute a tile that reports its view carries: the remote's id. */
export const MEET_VIEW_TILE_ATTR = "data-meet-view";

/** A tile of `remoteId` on the page, as the registry's DOM check sees it. */
export type MeetViewTile = { node: Element; share: number; w: number; h: number };

/** Every tile on the page that shows `remoteId`'s video, with its share on screen. */
export function meetViewTiles(remoteId: string): MeetViewTile[] {
  if (typeof document === "undefined") return [];
  const tiles: MeetViewTile[] = [];
  for (const node of document.querySelectorAll(`[${MEET_VIEW_TILE_ATTR}]`)) {
    if (node.getAttribute(MEET_VIEW_TILE_ATTR) !== remoteId) continue;
    const rect = node.getBoundingClientRect();
    tiles.push({ node, share: meetVisibleShare(node), w: rect.width, h: rect.height });
  }
  return tiles;
}
