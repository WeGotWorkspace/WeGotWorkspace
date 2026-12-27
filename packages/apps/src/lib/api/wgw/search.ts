import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";

export type WgwUnifiedSearchResult = {
  id: number;
  sourceType: "file" | "note" | "caldav" | "carddav" | string;
  sourceSubtype?: string | null;
  sourceKey: string;
  title: string;
  extension?: string | null;
  category?: string | null;
  contentType?: string | null;
  size: number;
  /** When the source last changed (ISO 8601, UTC); null when unknown. */
  modifiedAt: string | null;
  snippet?: string | null;
  tokenScore?: number;
  metadata?: Record<string, unknown>;
  /** FileNode id for a file result the server has indexed (#1976). */
  nodeId?: string;
};

export type WgwUnifiedSearchData = {
  query: string;
  limit: number;
  offset: number;
  hasMore: boolean;
  sources: string[];
  filters?: {
    categories?: string[];
    extensions?: string[];
    /** ISO 8601 (#3139). */
    modifiedFrom?: string | null;
    modifiedTo?: string | null;
    pathPrefix?: string | null;
  };
  results: WgwUnifiedSearchResult[];
};

/** The wire shape (#3120): the results in `list`, the paging fields beside it. */
type WgwUnifiedSearchResponse = Omit<WgwUnifiedSearchData, "results"> & {
  list: WgwUnifiedSearchResult[];
};

export type WgwUnifiedSearchParams = {
  /** Search query; omit (or leave empty) for browse mode over the filtered set. */
  q?: string;
  limit?: number;
  offset?: number;
  sources?: string[];
  categories?: string[];
  extensions?: string[];
  modifiedFrom?: string | Date;
  modifiedTo?: string | Date;
  /** Scope file/note results to a storage-key prefix (e.g. `users/alice` or `groups/team`). */
  pathPrefix?: string;
  signal?: AbortSignal;
};

export async function fetchWgwUnifiedSearch(
  params: WgwUnifiedSearchParams,
): Promise<WgwUnifiedSearchData> {
  const query = params.q?.trim() ?? "";
  const qs = new URLSearchParams();
  if (query) qs.set("q", query);
  if (typeof params.limit === "number") qs.set("limit", String(params.limit));
  if (typeof params.offset === "number") qs.set("offset", String(params.offset));
  for (const source of params.sources ?? []) qs.append("sources[]", source);
  for (const category of params.categories ?? []) qs.append("categories[]", category);
  for (const extension of params.extensions ?? []) qs.append("extensions[]", extension);
  if (params.modifiedFrom) {
    qs.set(
      "modifiedFrom",
      params.modifiedFrom instanceof Date ? params.modifiedFrom.toISOString() : params.modifiedFrom,
    );
  }
  if (params.modifiedTo) {
    qs.set(
      "modifiedTo",
      params.modifiedTo instanceof Date ? params.modifiedTo.toISOString() : params.modifiedTo,
    );
  }
  if (params.pathPrefix && params.pathPrefix.trim() !== "") {
    qs.set("pathPrefix", params.pathPrefix.trim());
  }

  const res = await wgwFetch(`/search/results?${qs.toString()}`, {
    method: "GET",
    signal: params.signal,
  });
  if (!res.ok) throw new WgwRequestError(`GET /search/results failed (${res.status})`, res.status);
  const {
    list,
    query: echoedQuery,
    limit,
    offset,
    hasMore,
    sources,
    filters,
  } = (await wgwReadJson(res)) as WgwUnifiedSearchResponse;
  return {
    query: echoedQuery,
    limit,
    offset,
    hasMore,
    sources,
    ...(filters ? { filters } : {}),
    results: list,
  };
}
