import type { BrowserContext, Page, Request } from "@playwright/test";

/**
 * #2546: every connection of a browser in one room uses the one certificate whose fingerprint
 * the join sent (`fp`). This probe keeps every `RTCPeerConnection` of the page so a spec can read
 * the `a=fingerprint` of its local and remote descriptions.
 */

type CertProbeWindow = Window & { __wgwCertPcs?: RTCPeerConnection[] };

export async function installCertFingerprintProbe(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as CertProbeWindow;
    w.__wgwCertPcs = [];
    const Native = window.RTCPeerConnection;
    const Probe = function (this: unknown, config?: RTCConfiguration) {
      const pc = new Native(config);
      w.__wgwCertPcs?.push(pc);
      return pc;
    } as unknown as typeof RTCPeerConnection;
    Probe.prototype = Native.prototype;
    Object.assign(Probe, { generateCertificate: Native.generateCertificate.bind(Native) });
    window.RTCPeerConnection = Probe;
  });
}

export type ConnectionFingerprints = { local: string | null; remote: string | null };

/** The fingerprints of every connected peer connection on the page, upper-cased. */
export async function connectedFingerprints(page: Page): Promise<ConnectionFingerprints[]> {
  return page.evaluate(() => {
    const read = (sdp: string | undefined) => {
      const match = /^a=fingerprint:(\S+) (\S+)\s*$/im.exec(sdp ?? "");
      return match ? `${match[1]!.toLowerCase()} ${match[2]!.toUpperCase()}` : null;
    };
    const pcs = (window as CertProbeWindow).__wgwCertPcs ?? [];
    return pcs
      .filter((pc) => pc.connectionState === "connected")
      .map((pc) => ({
        local: read(pc.localDescription?.sdp),
        remote: read(pc.remoteDescription?.sdp),
      }));
  });
}

const everyFpByPage = new WeakMap<Page, Set<string>>();

function joinFingerprint(request: Request): string | null {
  if (request.method() !== "POST") return null;
  if (!/\/api\/v1\/rooms\/[^/]+\/participants\/?$/.test(request.url())) return null;
  try {
    const body = JSON.parse(request.postData() ?? "{}") as { fp?: string };
    return typeof body.fp === "string" ? body.fp : null;
  } catch {
    return null; // Not JSON: not a join.
  }
}

/**
 * The `fp` of each join this page posts to `room`, in order. The array fills as they go. It also
 * starts recording the joins of every room on the page, for `everyJoinFingerprint`.
 */
export function trackJoinFingerprints(page: Page, room: string): string[] {
  if (!everyFpByPage.has(page)) {
    const every = new Set<string>();
    everyFpByPage.set(page, every);
    page.on("request", (request: Request) => {
      const fp = joinFingerprint(request);
      if (fp) every.add(fp);
    });
  }
  const fps: string[] = [];
  page.on("request", (request: Request) => {
    const fp = joinFingerprint(request);
    if (fp && request.url().includes(`/rooms/${room}/`)) fps.push(fp);
  });
  return fps;
}

/** Every `fp` this page's joins sent, in any room (presence, Meet, collab). */
export function everyJoinFingerprint(page: Page): ReadonlySet<string> {
  return everyFpByPage.get(page) ?? new Set();
}
