/**
 * A single-resource answer from the API carries its old `{ data: … }` copy for
 * one release (#3138). Readers take the fields at the top and drop that copy,
 * so nothing in the app comes to depend on it before #3146 removes it.
 */
export function withoutLegacyData<T extends { data?: unknown }>(body: T): Omit<T, "data"> {
  const { data: _legacy, ...resource } = body;
  return resource;
}
