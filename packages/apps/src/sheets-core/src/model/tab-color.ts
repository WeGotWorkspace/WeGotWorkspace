/** A sheet tab colour (YCSV §3.2) as lower-case `#rrggbb`; anything else is no colour. */
export function normalizeTabColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return undefined;
  const h = m[1].toLowerCase();
  return "#" + (h.length === 3 ? [...h].map((c) => c + c).join("") : h);
}

/** An Excel `FFRRGGBB` colour as `#rrggbb` (the alpha byte is dropped). */
export function tabColorFromArgb(argb: unknown): string | undefined {
  return typeof argb === "string" && /^[0-9a-f]{8}$/i.test(argb)
    ? normalizeTabColor("#" + argb.slice(2))
    : undefined;
}
