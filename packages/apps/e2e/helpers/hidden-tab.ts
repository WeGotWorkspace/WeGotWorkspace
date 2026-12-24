import type { BrowserContext, Page } from "@playwright/test";

type HideableWindow = { __setHidden: (hidden: boolean) => void };

/** Every Playwright page counts as visible; this lets a spec put tabs in the background. */
export async function allowHiding(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    let hidden = false;
    Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    (window as unknown as HideableWindow).__setHidden = (value) => {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
}

export const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => (window as unknown as HideableWindow).__setHidden(value), hidden);
