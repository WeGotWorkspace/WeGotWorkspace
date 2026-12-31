import type { BrowserContext, Page } from "@playwright/test";

/** What the page looked like when the hidden print frame would have opened the print dialog. */
export type FramePrintSnapshot = {
  theme: string | undefined;
  printing: boolean;
  imagesReady: boolean;
};

declare global {
  interface Window {
    __printedFrames?: HTMLIFrameElement[];
    __printSnapshots?: FramePrintSnapshot[];
  }
}

/**
 * The app prints from a hidden iframe (`lib/print/print-frame.ts`), so the print call is the
 * frame's `window.print()`, not the page's. Replaces it: the dialog would block a headless
 * browser, and each call records the frame (kept alive by the app) and what it looked like.
 * Everything else (frame build, stylesheet copy, image wait) is the app's own code.
 */
export async function stubFramePrint(target: Page | BrowserContext): Promise<void> {
  await target.addInitScript(() => {
    window.__printedFrames = [];
    window.__printSnapshots = [];
    const frameWindow = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      "contentWindow",
    );
    if (!frameWindow?.get) return;
    const read = frameWindow.get;
    const printOf = (frame: HTMLIFrameElement) => () => {
      const doc = frame.contentDocument;
      const images = [...(doc?.querySelectorAll<HTMLImageElement>(".ProseMirror img") ?? [])];
      window.__printedFrames?.push(frame);
      window.__printSnapshots?.push({
        theme: doc?.documentElement.dataset.theme,
        printing: doc?.body.classList.contains("text-editor-print-active") ?? false,
        imagesReady:
          images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0),
      });
    };
    Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
      ...frameWindow,
      get(this: HTMLIFrameElement) {
        const win = read.call(this) as (Window & { __printStubbed?: boolean }) | null;
        if (win && !win.__printStubbed) {
          win.__printStubbed = true;
          win.print = printOf(this);
        }
        return win;
      },
    });
  });
}

export async function printSnapshots(page: Page): Promise<FramePrintSnapshot[]> {
  return page.evaluate(() => window.__printSnapshots ?? []);
}

/**
 * The printed document as a PDF, the way the browser would print the frame: the frame's own
 * document (its copied styles, light theme, `@page` rules) loaded alone in a new tab. Chromium's
 * `page.pdf` cannot print an iframe by itself.
 */
export async function printedFramePdf(page: Page, index = 0): Promise<Buffer> {
  const html = await page.evaluate((at) => {
    const frame = window.__printedFrames?.[at];
    if (!frame?.contentDocument) throw new Error(`no printed frame at ${at}`);
    // The new tab is `about:blank` and cannot load the app's stylesheets: carry the frame's
    // rules over inline, and a base so the rest (images, fonts) resolves against the app.
    const doc = frame.contentDocument;
    const rules = Array.from(doc.styleSheets)
      .map((sheet) => {
        try {
          return Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
        } catch {
          return "";
        }
      })
      .join("\n");
    const copy = doc.documentElement.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("link[rel~='stylesheet'], style").forEach((el) => el.remove());
    const head = copy.querySelector("head");
    const style = document.createElement("style");
    style.textContent = rules;
    head?.prepend(style);
    const base = document.createElement("base");
    base.href = `${location.origin}/`;
    head?.prepend(base);
    return "<!doctype html>" + copy.outerHTML;
  }, index);
  const printTab = await page.context().newPage();
  try {
    await printTab.setContent(html, { waitUntil: "load" });
    await printTab.evaluate(() => document.fonts.ready);
    return await printTab.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally {
    await printTab.close();
  }
}
