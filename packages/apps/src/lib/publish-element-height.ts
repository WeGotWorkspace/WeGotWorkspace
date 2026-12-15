/**
 * Publish an element's height as a CSS custom property on a host, and keep it
 * current. Chrome that floats over a scroller (frosted bars) uses it so the
 * scroller can reserve that space. Returns a cleanup for `useEffect`.
 *
 * The height is read once at setup; after that it comes from the
 * ResizeObserver entry (border box), so a resize never forces a layout. The
 * value is rounded and only written when it changes: writing the same value
 * still invalidates the host's style.
 */
export function publishElementHeight(
  host: HTMLElement | null | undefined,
  element: HTMLElement | null | undefined,
  property: `--${string}`,
): (() => void) | undefined {
  if (!host || !element) return;
  let published: number | null = null;
  const publish = (height: number) => {
    const rounded = Math.round(height);
    if (rounded === published) return;
    published = rounded;
    host.style.setProperty(property, `${rounded}px`);
  };
  publish(element.offsetHeight);
  if (typeof ResizeObserver === "undefined") return () => host.style.removeProperty(property);
  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    publish(entryBorderBoxHeight(entry) ?? element.offsetHeight);
  });
  observer.observe(element, { box: "border-box" });
  return () => {
    observer.disconnect();
    host.style.removeProperty(property);
  };
}

/** The entry's border-box height, where the browser reports it (all current engines do). */
function entryBorderBoxHeight(entry: ResizeObserverEntry): number | null {
  const box = entry.borderBoxSize as readonly ResizeObserverSize[] | ResizeObserverSize | undefined;
  if (!box) return null;
  // Older Firefox reported a single size instead of an array.
  const size = "blockSize" in box ? box : box[0];
  return size ? size.blockSize : null;
}
