/**
 * The tag view in a file app's URL (#2402), the same in Drive, Docs and Sheets: the tag rides
 * in `path`, as in `?view=tag&path=client-a`.
 */
export type TagViewSearch = { view?: string; path?: string };

/** The tag a URL's search names, or null when it is not a tag view (or names no tag). */
export function tagFromViewSearch(search: TagViewSearch): string | null {
  if (search.view?.trim() !== "tag") return null;
  return search.path?.trim() || null;
}

/** The URL search for a tag view. */
export function tagViewSearch(tag: string): { view: "tag"; path: string } {
  return { view: "tag", path: tag };
}
