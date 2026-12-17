// Shared by the live sync matrices (Notes, Tasks): users, API calls as a
// user, a signed-in browser context per user, and per-tab offline.
import { randomInt } from "node:crypto";
import type { Browser, BrowserContext, CDPSession, Page } from "@playwright/test";

import { noteTeamCreated, noteTeamDeleted } from "./created-teams";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";

export const OWNER = process.env.WGW_E2E_USERNAME ?? "admin";
export const TEAMMATE = process.env.WGW_E2E_TEAMMATE ?? "member";
const DEFAULT_PASSWORD = process.env.WGW_E2E_PASSWORD ?? "storybook-dev";
const PASSWORDS: Record<string, string> = {
  [OWNER]: DEFAULT_PASSWORD,
  [TEAMMATE]: process.env.WGW_E2E_TEAMMATE_PASSWORD ?? DEFAULT_PASSWORD,
};

/** A user a spec creates itself signs in with the dev install's default password. */
export function passwordFor(user: string): string {
  return PASSWORDS[user] ?? DEFAULT_PASSWORD;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// --- API ----------------------------------------------------------------------------------------

export type Login = { accessToken: string; refreshCookie: string | null; at: number };
const logins = new Map<string, Login>();

/** A fresh sign-in: an access token and the refresh cookie's value (for a browser of its own). */
export async function login(user: string): Promise<Login> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const res = await fetch(`${API}/api/v1/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, password: passwordFor(user) }),
    });
    if (res.status === 429) {
      await sleep(10_000);
      continue;
    }
    if (!res.ok) throw new Error(`Login ${user} failed: ${res.status} ${await res.text()}`);
    const tokens = (await res.json()) as { access_token: string };
    const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
    return {
      accessToken: tokens.access_token,
      refreshCookie: cookie ? cookie.split(";")[0]!.slice("wgw_refresh=".length) : null,
      at: Date.now(),
    };
  }
  throw new Error(`Login ${user} kept hitting the rate limit`);
}

/** A cached token for API calls from the test (not for a browser, which needs its own login). */
export async function apiToken(user: string): Promise<string> {
  const hit = logins.get(user);
  if (hit && Date.now() - hit.at < 300_000) return hit.accessToken;
  const fresh = await login(user);
  logins.set(user, fresh);
  return fresh.accessToken;
}

export async function api(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: unknown }> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${await apiToken(user)}`,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 429) {
      await sleep(10_000);
      continue;
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    recordTeamChange(method, path, body, res.status);
    return { status: res.status, json };
  }
  throw new Error(`${method} ${path} kept hitting the rate limit`);
}

/** A Team this test made (200; a taken slug is 400) is deleted after it; one it deleted itself is forgotten. */
function recordTeamChange(method: string, path: string, body: unknown, status: number): void {
  if (method === "POST" && path === "/admin/groups" && status >= 200 && status < 300) {
    const slug = (body as { slug?: unknown } | undefined)?.slug;
    if (typeof slug === "string") noteTeamCreated(slug);
    return;
  }
  const deleted = /^\/admin\/groups\/([a-z0-9_-]+)$/.exec(path);
  if (method === "DELETE" && deleted && status < 300) noteTeamDeleted(deleted[1]!);
}

// --- browser ------------------------------------------------------------------------------------

export type Tab = Page & { tag: string; user: string; cdp?: CDPSession };

/**
 * One isolated browser context (own IndexedDB) signed in as `user`. `baseURL`
 * points it at another app build on the same API (a mixed-version call).
 */
export async function openUser(
  browser: Browser,
  user: string,
  options: {
    baseURL?: string;
    viewport?: { width: number; height: number };
    deviceScaleFactor?: number;
    timezoneId?: string;
  } = {},
): Promise<BrowserContext> {
  const { accessToken, refreshCookie } = await login(user);
  const baseURL = options.baseURL ?? APP;
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    viewport: options.viewport ?? { width: 1400, height: 900 },
    deviceScaleFactor: options.deviceScaleFactor,
    timezoneId: options.timezoneId,
  });
  if (refreshCookie) {
    const app = new URL(baseURL);
    await context.addCookies([
      {
        name: "wgw_refresh",
        value: refreshCookie,
        domain: app.hostname,
        path: "/api/v1/auth",
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  }
  await context.addInitScript(
    ({ access }) => {
      localStorage.setItem("wgw.api.access_token", access);
      localStorage.setItem("wgw.api.session_kind", "member");
    },
    { access: accessToken },
  );
  return context;
}

/** DevTools "Offline" for this tab only. */
export async function setTabOffline(tab: Tab, offline: boolean): Promise<void> {
  if (!tab.cdp) {
    tab.cdp = await tab.context().newCDPSession(tab);
    await tab.cdp.send("Network.enable");
  }
  await tab.cdp.send("Network.emulateNetworkConditions", {
    offline,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await tab
    .evaluate((off) => window.dispatchEvent(new Event(off ? "offline" : "online")), offline)
    .catch(() => undefined);
}

/** A client message id for the chat API: 26 characters of Crockford base32, time first. */
export function chatMessageId(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 10; i += 1) {
    head = alphabet[time % 32] + head;
    time = Math.floor(time / 32);
  }
  let tail = "";
  for (let i = 0; i < 16; i += 1) tail += alphabet[randomInt(32)];
  return head + tail;
}
