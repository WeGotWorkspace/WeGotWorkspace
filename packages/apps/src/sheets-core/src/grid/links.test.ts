import { describe, expect, it, vi } from "vitest";
import { cellLink, linkDraft, linkKey, safeHref } from "./links";

describe("safeHref", () => {
  it("allows http, https, mailto and tel", () => {
    for (const u of ["http://a.nl", "https://a.nl/x?y=1", "mailto:a@b.nl", "tel:+31201234567"])
      expect(safeHref(u)).toBe(u);
  });
  it("refuses every other scheme and hidden ones", () => {
    for (const u of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      " javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "vbscript:x",
      "example.org",
      "https:/api/x",
      "https:evil.com",
      "",
    ])
      expect(safeHref(u)).toBeNull();
  });
});

describe("cellLink", () => {
  it("reads a plain URL typed or pasted", () => {
    expect(cellLink("https://example.org/a")).toMatchObject({ href: "https://example.org/a" });
    expect(cellLink("  mailto:a@b.nl ")).toMatchObject({ href: "mailto:a@b.nl" });
  });
  it("does not read text around a URL, or a bare domain", () => {
    expect(cellLink("see https://example.org")).toBeNull();
    expect(cellLink("example.org")).toBeNull();
  });
  it("reads a HYPERLINK formula with a text URL", () => {
    expect(cellLink('=HYPERLINK("https://example.org/","Site")')).toMatchObject({
      href: "https://example.org/",
    });
    expect(cellLink('=HYPERLINK("https://example.org/")')).toMatchObject({
      href: "https://example.org/",
    });
  });
  it("shows a formula with an unsafe or computed address as text", () => {
    expect(cellLink('=HYPERLINK("javascript:alert(1)","x")')).toBeNull();
    expect(cellLink('=HYPERLINK(A1,"x")')).toBeNull();
    expect(cellLink('=HYPERLINK("https://a.nl"&B1)')).toBeNull();
  });
});

describe("linkDraft", () => {
  it("wraps a URL, labels other text, keeps an existing link", () => {
    expect(linkDraft("https://a.nl")).toBe('=HYPERLINK("https://a.nl")');
    expect(linkDraft("Docs")).toBe('=HYPERLINK("https://","Docs")');
    expect(linkDraft("=SUM(A1:A2)")).toBe("=SUM(A1:A2)");
    expect(linkDraft("")).toBe('=HYPERLINK("https://")');
    expect(linkDraft('=HYPERLINK("https://a.nl","x")')).toBe('=HYPERLINK("https://a.nl","x")');
  });
});

describe("linkKey", () => {
  const key = (k: string, extra = {}) => ({
    key: k,
    shiftKey: false,
    altKey: false,
    preventDefault: () => {},
    ...extra,
  });
  it("K writes the formula, Enter on a link cell opens it, Enter elsewhere is not ours", () => {
    const edits: string[] = [];
    expect(linkKey(key("k"), "https://a.nl", (_, d) => edits.push(d))).toBe(true);
    expect(edits).toEqual(['=HYPERLINK("https://a.nl")']);
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    expect(linkKey(key("Enter"), "https://a.nl", () => {})).toBe(true);
    expect(open).toHaveBeenCalledWith("https://a.nl", "_blank", "noopener,noreferrer");
    vi.unstubAllGlobals();
    expect(linkKey(key("Enter"), "plain", () => {})).toBe(false);
    expect(linkKey(key("k", { shiftKey: true }), "", () => {})).toBe(false);
  });
});
