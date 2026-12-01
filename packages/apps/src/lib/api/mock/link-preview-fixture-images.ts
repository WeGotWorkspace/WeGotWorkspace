// Mock tier (#2492): in the app the site icon and page image come from our own origin
// (`/link-previews/images/…`). Fixtures use inline SVG so stories and mock mode need no network.

function fixtureSvg(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const LINK_PREVIEW_FIXTURE_ICON = fixtureSvg(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#f4f4f5"/><circle cx="16" cy="16" r="7" fill="#18181b"/></svg>`,
);

export const LINK_PREVIEW_FIXTURE_IMAGE = fixtureSvg(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f2a30"/><stop offset="1" stop-color="#0b0f12"/></linearGradient></defs><rect width="1200" height="630" fill="url(#g)"/><rect x="420" y="250" width="360" height="200" rx="10" fill="#2f4a52"/><rect x="440" y="270" width="320" height="160" rx="6" fill="#6fa3a8" opacity=".55"/><rect x="250" y="470" width="700" height="18" rx="4" fill="#3a4448"/><rect x="560" y="450" width="80" height="20" fill="#3a4448"/></svg>`,
);
