// Spike only: shared helpers for the book-scale harnesses (local dev stack, never a live host).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");

export const APP = process.env.WGW_SPIKE_APP ?? "http://127.0.0.1:4174";
export const API = process.env.WGW_SPIKE_API ?? "http://127.0.0.1:9080";
export const PASSWORD = "storybook-dev";
export const HERE = import.meta.dirname;
export const RESULTS = process.env.SPIKE_OUT ?? path.join(HERE, "results");
export const BOOK_DIR = "/groups/team/Book Spike";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const PROBE = fs.readFileSync(path.join(HERE, "probe.js"), "utf8");

export const bookPath = (pages) => `${BOOK_DIR}/book-${pages}.md`;
export const docsUrl = (apiPath) => `/docs?file=${encodeURIComponent(apiPath.replace(/^\/+/, ""))}`;
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

export async function token(user) {
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`${API}/api/v1/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, password: PASSWORD }),
    });
    if (res.status === 429) { await sleep(3000); continue; }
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
  if (!res.ok && !(method === "MKCOL" && res.status === 405)) throw new Error(`${method} ${apiPath}: ${res.status}`);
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

/** A signed-in browser context for `user`, with the probe (and optionally the render counter). */
export async function newUserContext(browser, user, { renders = false, viewport = { width: 1280, height: 900 } } = {}) {
  const { access, refresh } = await token(user);
  const context = await browser.newContext({ baseURL: APP, viewport });
  if (refresh) {
    await context.addCookies([{ name: "wgw_refresh", value: refresh, domain: new URL(APP).hostname,
      path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
  }
  // SPIKE_BODY_SYNC=0 turns off the background offline download of other documents (the device
  // storage policy a person can set in settings), so one book's numbers are not mixed with the
  // client reading the other books in the same folder. Default: on, as shipped.
  const bodySync = process.env.SPIKE_BODY_SYNC !== "0";
  await context.addInitScript(({ a, r, sync, paper }) => {
    localStorage.setItem("wgw.api.access_token", a);
    localStorage.setItem("wgw.api.session_kind", "member");
    if (!sync && !localStorage.getItem("wgw.device.storagePolicy")) {
      const off = { autoBodySync: false, maxFileSizeBytes: 8 * 1024 * 1024 };
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify({ version: 1, profile: null, modes: {}, budgets: { drive: off, docs: off } }));
    }
    if (r) window.__SPIKE_RENDERS = true;
    // SPIKE_PAPER=a4|none: the device's default page setup (paper "None" = one long sheet, no pages).
    if (paper) localStorage.setItem("wgw.ui.docs.pageSetup", JSON.stringify({ format: paper, orientation: "portrait" }));
  }, { a: access, r: renders, sync: bodySync, paper: process.env.SPIKE_PAPER ?? null });
  await context.addInitScript(PROBE);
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

/** In-page: the live TipTap editor and its Y.Doc. */
export const PAGE_HELPERS = () => {
  window.__book = {
    editor: () => document.querySelector(".ProseMirror")?.editor ?? null,
    ydoc: () => {
      const ed = window.__book.editor();
      const ext = ed?.extensionManager.extensions.find((e) => e.name === "collaboration");
      return ext?.options.document ?? null;
    },
  };
};

/**
 * A fresh copy of a seeded book for one run: the master's Markdown and Yjs state, saved under a
 * new name through the same `PUT files/collaboration` call the editor's save makes. Runs never
 * edit the masters, so every run starts from the same stored document.
 */
export async function copyBook(pages, tag) {
  const { access } = await token("admin");
  const src = bookPath(pages);
  const dst = `${BOOK_DIR}/run-${tag}-${pages}.md`;
  const get = async (fmt) => {
    let res;
    // The API rate-limits large reads (429): wait as told and try again.
    for (let i = 0; i < 10; i++) {
      res = await fetch(`${API}/api/v1/files/collaboration?path=${encodeURIComponent(src)}${fmt}`, { headers: { Authorization: `Bearer ${access}` } });
      if (res.status !== 429) break;
      await sleep(1000 * Math.min(120, Number(res.headers.get("retry-after")) || 30));
    }
    if (!res.ok) throw new Error(`read ${src}${fmt}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const md = await get("");
  const yjs = await get("&format=yjs");
  await dav("PUT", dst, Buffer.from(md), "text/markdown; charset=utf-8");
  const header = Buffer.from(JSON.stringify({ documentLen: md.byteLength, yjsLen: yjs.byteLength }));
  const len = Buffer.alloc(2);
  len.writeUInt16BE(header.byteLength);
  const res = await fetch(`${API}/api/v1/files/collaboration?path=${encodeURIComponent(dst)}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/octet-stream", Accept: "application/json" },
    body: Buffer.concat([len, header, Buffer.from(md), Buffer.from(yjs)]),
  });
  if (!res.ok) throw new Error(`copy ${dst}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  // The comment threads (JMAP ThreadEntry since #3224; before that REST files/threads), same anchors
  // as the marks in the copied text. Thread ids are global: the copy's threads get new ids, and the
  // editor re-anchors them on open.
  const THREADS = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:threads"];
  const [[, q], [, g]] = await jmap(access, [
    ["ThreadEntry/query", { accountId: "admin", filter: { subjectType: "file", subjectId: src } }, "q"],
    ["ThreadEntry/get", { accountId: "admin", "#ids": { resultOf: "q", name: "ThreadEntry/query", path: "/ids" } }, "g"],
  ], THREADS);
  if (!q?.ids) throw new Error(`threads of ${src}: ${JSON.stringify(q).slice(0, 200)}`);
  const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const ulid = () => "01JC" + Array.from({ length: 22 }, () => B32[Math.floor(Math.random() * 32)]).join("");
  const create = {};
  for (const t of g.list ?? []) {
    if (t.kind !== "comment" || t.archived || t.deletedAt) continue;
    create[ulid()] = { subjectType: "file", subjectId: dst, kind: "comment", body: t.body ?? "Check this.", anchorText: t.anchorText, anchorFrom: t.anchorFrom ?? null, anchorTo: t.anchorTo ?? null };
  }
  if (Object.keys(create).length) {
    const [[name, set]] = await jmap(access, [["ThreadEntry/set", { accountId: "admin", create }, "s"]], THREADS);
    const failed = Object.entries(set?.notCreated ?? {});
    if (name !== "ThreadEntry/set" || failed.length) throw new Error(`copy threads: ${JSON.stringify(failed[0] ?? set).slice(0, 300)}`);
  }
  return dst;
}
