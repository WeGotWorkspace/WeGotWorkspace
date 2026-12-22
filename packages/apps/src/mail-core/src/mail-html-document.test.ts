// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  buildMailHtmlDocument,
  MAIL_FRAME_SANDBOX,
  mailHtmlForQuote,
  mailHtmlHasRemoteContent,
} from "@/mail-core/src/mail-html-document";

describe("mailHtmlHasRemoteContent", () => {
  it("finds remote images, CSS urls and imports", () => {
    expect(mailHtmlHasRemoteContent('<img src="https://x.example/a.png">')).toBe(true);
    expect(mailHtmlHasRemoteContent("<img src='//x.example/a.png'>")).toBe(true);
    expect(mailHtmlHasRemoteContent('<p style="background:url(https://x.example/a.gif)">')).toBe(
      true,
    );
    expect(mailHtmlHasRemoteContent('<style>@import url("https://x.example/a.css")</style>')).toBe(
      true,
    );
  });
  it("ignores inline images and plain links", () => {
    expect(mailHtmlHasRemoteContent('<img src="data:image/png;base64,AAAA">')).toBe(false);
    expect(mailHtmlHasRemoteContent('<a href="https://x.example/">link</a>')).toBe(false);
  });
});

describe("buildMailHtmlDocument", () => {
  it("blocks scripts and remote images by default", () => {
    const doc = buildMailHtmlDocument("<p>hi</p>", { allowRemote: false });
    expect(doc).toContain("script-src 'none'");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("img-src data: cid:");
    expect(doc).not.toContain("https:");
  });
  it("allows https images only when asked, and still no scripts", () => {
    const doc = buildMailHtmlDocument("<p>hi</p>", { allowRemote: true });
    expect(doc).toContain("img-src data: https: cid:");
    expect(doc).toContain("script-src 'none'");
  });
  it("opens links outside the frame", () => {
    expect(buildMailHtmlDocument("", { allowRemote: false })).toContain('<base target="_blank">');
  });
});

describe("MAIL_FRAME_SANDBOX", () => {
  it("never allows scripts, forms or top navigation", () => {
    expect(MAIL_FRAME_SANDBOX).not.toMatch(/allow-(scripts|forms|top-navigation|modals)/);
  });
});

describe("mailHtmlForQuote", () => {
  it("keeps text structure and drops what loads or runs", () => {
    const quoted = mailHtmlForQuote(
      '<p onclick="x()">Hi <b>there</b></p><img src="https://t.example/p.gif"><script>alert(1)</script>' +
        '<a href="https://ok.example">ok</a><a href="javascript:alert(1)">bad</a><style>p{}</style>',
    );
    expect(quoted).toBe('<p>Hi <b>there</b></p><a href="https://ok.example">ok</a><a>bad</a>');
  });
});
