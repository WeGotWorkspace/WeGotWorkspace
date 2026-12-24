import { tagFromViewSearch, tagViewSearch } from "@/lib/files/tag-view-route";
import { useCallback, useEffect, useMemo } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { DocsHomeView } from "@/docs-core/src/docs-home-shared";
import {
  parseDocsRouteSearch,
  type DocsRouteSearch,
  type FileAppRoute,
} from "@/lib/files/docs-route-search";

/** The home view a `/docs` or `/sheets` URL names: `?view=drive&path=groups/team`. */
export function docsHomeViewFromSearch(search: DocsRouteSearch): DocsHomeView {
  const view = search.view?.trim();
  if (view === "shared" || view === "recent" || view === "starred" || view === "trash") {
    return { type: view };
  }
  const path = search.path?.trim().replace(/^\/+|\/+$/g, "");
  if (view === "drive" && path) return { type: "drive", pathPrefix: path };
  const tag = tagFromViewSearch(search);
  if (tag) return { type: "tag", tag };
  return { type: "all" };
}

/** The URL search for a home view; All is the bare `/docs`. */
export function docsHomeSearchFromView(view: DocsHomeView): DocsRouteSearch {
  if (view.type === "all") return {};
  if (view.type === "drive") return { view: "drive", path: view.pathPrefix };
  if (view.type === "tag") return tagViewSearch(view.tag);
  return { view: view.type };
}

// The home view last shown per app, so "back" from a document returns to it.
const lastHomeSearch = new Map<FileAppRoute, DocsRouteSearch>();

/** Where "back to home" goes from a document: the view it was opened from. */
export function docsHomeReturnSearch(route: FileAppRoute): DocsRouteSearch {
  return lastHomeSearch.get(route) ?? {};
}

/** The home view lives in the URL, like Drive's folder: reload, back and links keep it. */
export function useDocsHomeRouteView(route: FileAppRoute) {
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false });
  const search = useMemo(
    () => parseDocsRouteSearch(rawSearch as Record<string, unknown>),
    [rawSearch],
  );
  const view = useMemo(() => docsHomeViewFromSearch(search), [search]);
  const onDocument = Boolean(search.id || search.file);

  useEffect(() => {
    if (!onDocument) lastHomeSearch.set(route, docsHomeSearchFromView(view));
  }, [onDocument, route, view]);

  const onViewChange = useCallback(
    (next: DocsHomeView) => void navigate({ to: route, search: docsHomeSearchFromView(next) }),
    [navigate, route],
  );
  return { view, onViewChange };
}
