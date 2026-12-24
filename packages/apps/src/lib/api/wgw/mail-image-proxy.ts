import { wgwApiBaseUrl } from "@/lib/api/wgw/http";
import type { MailRemoteImage } from "@/lib/models/mail-types";

/** A remote image of a message as `Email/get` lists it (`remoteImages`): signed for this user. */
export type JmapRemoteImage = { url: string; sig: string };

/**
 * The image-proxy URL for a remote image the server signed in `Email/get` (`remoteImages`).
 * Absolute, so it resolves the same inside the message's `srcdoc` frame.
 */
export function mailImageProxyUrl(url: string, sig: string): string {
  const query = new URLSearchParams({ url, sig }).toString();
  const base = `${wgwApiBaseUrl()}/mail/images?${query}`;
  if (typeof window === "undefined") return base;
  return new URL(base, window.location.origin).toString();
}

/** The signed images of a message, each with the proxy URL it loads through. */
export function mailRemoteImages(list: readonly JmapRemoteImage[] | undefined): MailRemoteImage[] {
  return (list ?? [])
    .filter((image) => typeof image?.url === "string" && typeof image.sig === "string")
    .map((image) => ({ url: image.url, proxyUrl: mailImageProxyUrl(image.url, image.sig) }));
}
