// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { lastPageEnds } from "./text-editor-page-break-fill";

const PAGE_END_SELECTOR = "[data-rm-pagination] > .rm-page-break > .breaker";

/** An editor root like the library's: a page widget of `pages` pages, then the text. */
function editorDom(pages: number, extras: { stray?: boolean; emptyPage?: boolean } = {}) {
  const dom = document.createElement("div");
  dom.className = "rm-with-pagination";
  const pagination = document.createElement("div");
  pagination.dataset.rmPagination = "true";
  for (let i = 0; i < pages; i += 1) {
    const page = document.createElement("div");
    page.className = "rm-page-break";
    if (!(extras.emptyPage && i === pages - 2)) {
      const breaker = document.createElement("div");
      breaker.className = "breaker";
      breaker.dataset.page = String(i + 1);
      page.appendChild(breaker);
    }
    pagination.appendChild(page);
  }
  if (extras.stray) pagination.appendChild(document.createElement("span"));
  dom.appendChild(pagination);
  dom.appendChild(document.createElement("p"));
  return dom;
}

const tail = (dom: HTMLElement, count: number) =>
  Array.from(dom.querySelectorAll(PAGE_END_SELECTOR)).slice(-count);

describe("lastPageEnds", () => {
  it.each([
    ["one page", editorDom(1)],
    ["two pages", editorDom(2)],
    ["many pages", editorDom(1440)],
    ["something after the last page", editorDom(5, { stray: true })],
    ["a page without a page end", editorDom(5, { emptyPage: true })],
    ["no pages", editorDom(0)],
  ])("finds the same last two page ends as reading them all: %s", (_label, dom) => {
    expect(lastPageEnds(dom, 2)).toEqual(tail(dom, 2));
  });
});
