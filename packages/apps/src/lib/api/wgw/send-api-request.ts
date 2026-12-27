import { isServerOutageResponse, ServerUnavailableError } from "@/lib/api/api-error";
import { withResponseHeadersTimeout } from "@/lib/api/wgw/response-headers-timeout";
import { sendWgwRequest, type WgwRequestInit } from "@/lib/api/wgw/send-with-upload-progress";
import { setReachabilityProbeUrl } from "@/lib/offline/core/reachability-probe-url";
import {
  getConnectivitySnapshot,
  readBrowserOnline,
  reportReachability,
  reportServerOutage,
} from "@/lib/offline/core/browser-online";

export type { WgwRequestInit };

/**
 * The reachability probe asks the API root the app talks to, not the app shell, which
 * the web server or the service worker can still serve while the API is down (#3194).
 * Only live API requests come here, so a mock build keeps probing the app shell.
 */
function rememberApiRoot(url: string, path: string): void {
  if (!url.endsWith(path)) return;
  const root = url.slice(0, url.length - path.length);
  setReachabilityProbeUrl(() => `${root}/health`);
}

/**
 * Reads and JMAP calls get a response-headers timeout; other writes do not, since
 * some (a backup, an import) may take long before the server answers. An upload with
 * progress keeps its own transport.
 */
function hasResponseHeadersTimeout(path: string, init: WgwRequestInit): boolean {
  if (init.onUploadProgress) return false;
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return true;
  return path.split("?")[0] === "/jmap";
}

/**
 * A host answer for a server that is down becomes a {@link ServerUnavailableError}
 * and takes the tab offline; any other answer while offline brings it back (#3194).
 */
function noteServerAnswer(res: Response): Response {
  if (isServerOutageResponse(res)) {
    reportServerOutage();
    throw new ServerUnavailableError(res.status);
  }
  if (!getConnectivitySnapshot() && readBrowserOnline()) reportReachability(true);
  return res;
}

/**
 * Sends one WeGotWorkspace API request (`path` relative to the API root, `url` in
 * full), with the outage handling of #3194 around {@link sendWgwRequest}.
 */
export async function sendWgwApiRequest(
  url: string,
  path: string,
  init: WgwRequestInit,
): Promise<Response> {
  rememberApiRoot(url, path);
  const send = (sendInit: WgwRequestInit) => sendWgwRequest(url, sendInit);
  const res = hasResponseHeadersTimeout(path, init)
    ? await withResponseHeadersTimeout(send, init)
    : await send(init);
  return noteServerAnswer(res);
}
