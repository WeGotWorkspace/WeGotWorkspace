/**
 * Rebuilds a Blob from a `data:` URL without the network: production CSP is
 * `connect-src 'self'`, which refuses `fetch()` of `data:` URLs.
 */
export function dataUrlToBlob(dataUrl: string, fallbackType: string): Blob {
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:") || comma < 0) throw new Error("Invalid data URL");
  const params = dataUrl.slice(5, comma).split(";");
  const isBase64 = params.includes("base64");
  const payload = dataUrl.slice(comma + 1);
  const raw = isBase64 ? atob(payload) : decodeURIComponent(payload);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: params[0] || fallbackType });
}
