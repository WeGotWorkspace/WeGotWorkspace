// Docs page engine bench (#3308): shared helpers. Local dev stack only, never a live host.
// From the spikes `spike/docs-book-scale` and `spike/docs-pagination-rebuild`.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");

export const APP = process.env.WGW_BENCH_APP ?? "http://127.0.0.1:4174";
export const API = process.env.WGW_BENCH_API ?? "http://127.0.0.1:9080";
export const PASSWORD = "storybook-dev";
export const HERE = import.meta.dirname;
export const RESULTS = process.env.BENCH_OUT ?? path.join(HERE, "results");
export const BOOK_DIR = "/groups/team/Book Bench";
export const SIZES = [100, 500, 1000];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const bookPath = (pages) => `${BOOK_DIR}/book-${pages}.md`;
export const SHAPES_PATH = `${BOOK_DIR}/shapes.md`;
export const docsUrl = (apiPath) => `/docs?file=${encodeURIComponent(apiPath.replace(/^\/+/, ""))}`;
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

export async function token(user) {
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`${API}/api/v1/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, password: PASSWORD }),
    });
    if (res.status === 429) {
      await sleep(3000);
      continue;
    }
    if (!res.ok) throw new Error(`login ${user}: ${res.status}`);
    const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
    return { access: (await res.json()).access_token, refresh: cookie?.split(";")[0].slice(12) ?? null };
  }
  throw new Error("login rate limited");
}

export async function dav(method, apiPath, body, type, user = "admin") {
  const res = await fetch(`${API}/files${enc(apiPath)}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${user}:${PASSWORD}`).toString("base64")}`,
      ...(type ? { "Content-Type": type } : {}),
    },
    body,
  });
  if (!res.ok && !(method === "MKCOL" && res.status === 405)) {
    throw new Error(`${method} ${apiPath}: ${res.status}`);
  }
  return res;
}

export async function jmap(access, calls, using = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode"]) {
  const res = await fetch(`${API}/api/v1/jmap`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
    body: JSON.stringify({ using, methodCalls: calls }),
  });
  return (await res.json()).methodResponses;
}

/**
 * A signed-in browser context. `engine`: "library" | "engine", the page engine flag of builds
 * before #3308 removed the library (newer builds always run the engine and ignore it);
 * `paper`: "a4" | "letter" | "none" (the device's default page setup).
 */
export async function newUserContext(browser, user, { engine = "engine", paper = "a4", width = 1280 } = {}) {
  const { access, refresh } = await token(user);
  const context = await browser.newContext({ baseURL: APP, viewport: { width, height: 900 } });
  if (refresh) {
    await context.addCookies([
      { name: "wgw_refresh", value: refresh, domain: new URL(APP).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" },
    ]);
  }
  await context.addInitScript(
    ({ a, engine, paper }) => {
      localStorage.setItem("wgw.api.access_token", a);
      localStorage.setItem("wgw.api.session_kind", "member");
      // No background download of the other books in the folder: one book's numbers only.
      const off = { autoBodySync: false, maxFileSizeBytes: 8 * 1024 * 1024 };
      localStorage.setItem(
        "wgw.device.storagePolicy",
        JSON.stringify({ version: 1, profile: null, modes: {}, budgets: { drive: off, docs: off } }),
      );
      localStorage.setItem("wgw.docs.pageEngine", engine);
      localStorage.setItem("wgw.ui.docs.pageSetup", JSON.stringify({ format: paper, orientation: "portrait" }));
    },
    { a: access, engine, paper },
  );
  return context;
}

export function pct(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(1);
}

export function writeJson(name, data) {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, name), JSON.stringify(data, null, 2));
}

/** A fresh copy of a seeded document for one run (WebDAV COPY), so runs never edit the masters. */
export async function copyDoc(src, tag) {
  const dst = src.replace(/\.md$/, `-run-${tag}.md`);
  const res = await fetch(`${API}/files${enc(src)}`, {
    method: "COPY",
    headers: {
      Authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`,
      Destination: `${API}/files${enc(dst)}`,
      Overwrite: "T",
    },
  });
  if (!res.ok) throw new Error(`copy ${src}: ${res.status}`);
  return dst;
}

/** In-page reads of the pages, for both engines. Installed with `page.evaluate`. */
export const PAGE_READERS = () => {
  const editorOf = () => document.querySelector(".ProseMirror")?.editor ?? null;
  window.__pages = {
    editor: editorOf,
    /** Library: the page count it draws; engine: its snapshot's page count. */
    count() {
      const lib = document.querySelector("[data-rm-pagination]");
      if (lib) return lib.children.length;
      return editorOf()?.storage?.textEditorPageEngine?.snapshot?.pageCount ?? 0;
    },
    engineStats() {
      return editorOf()?.storage?.textEditorPageEngine?.snapshot?.last ?? null;
    },
    /** The engine's running totals (measure, reflow, render ms and passes); null for the library. */
    engineTotals() {
      const totals = editorOf()?.storage?.textEditorPageEngine?.totals;
      return totals ? { ...totals } : null;
    },
    /**
     * [page of the block's top, page of its bottom] per top-level block. The engine's breaks as
     * data, or with `rendered` (and always for the library) as drawn: from the page ends' places.
     */
    blocks(rendered = false) {
      const editor = editorOf();
      const snapshot = editor?.storage?.textEditorPageEngine?.snapshot;
      if (snapshot && !rendered) {
        return {
          pageCount: snapshot.pageCount,
          blocks: Array.from({ length: snapshot.blockCount }, (_, i) => snapshot.pagesOf(i)),
        };
      }
      const dom = document.querySelector(".ProseMirror");
      const ends = Array.from(dom.querySelectorAll(":is([data-rm-pagination], .text-editor-page-chrome) .breaker"))
        .map((b) => b.getBoundingClientRect().bottom)
        .sort((a, b) => a - b);
      const pageOf = (y) => {
        let lo = 0;
        let hi = ends.length;
        while (lo < hi) {
          const m = (lo + hi) >> 1;
          if (ends[m] <= y + 0.5) lo = m + 1;
          else hi = m;
        }
        return lo;
      };
      const blocks = [];
      for (const el of dom.children) {
        if (el.matches("[data-rm-pagination], .rm-first-page-header, [data-page-engine-widget]")) continue;
        const r = el.getBoundingClientRect();
        blocks.push([pageOf(r.top), pageOf(r.bottom - 1)]);
      }
      return { pageCount: ends.length, blocks };
    },
  };
};

/** Open a document and wait until its page count has not changed for `quietMs`. */
export async function openAndSettle(page, apiPath, { paper = "a4", quietMs = 4000, timeoutMs = 900_000 } = {}) {
  const t0 = Date.now();
  await page.goto(docsUrl(apiPath));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: timeoutMs });
  const editableMs = Date.now() - t0;
  await page.evaluate(PAGE_READERS);
  let last = -1;
  let changedAt = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const n = await page.evaluate(() => window.__pages.count());
    if (n !== last) {
      last = n;
      changedAt = Date.now();
    }
    if ((n > 0 || paper === "none") && Date.now() - changedAt > quietMs) break;
    await sleep(200);
  }
  return { editableMs, pagesDoneMs: changedAt - t0, pageCount: last };
}
