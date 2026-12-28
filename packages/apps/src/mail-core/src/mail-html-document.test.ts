// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  buildMailHtmlDocument,
  MAIL_FRAME_SANDBOX,
  mailHtmlForQuote,
  mailHtmlHasRemoteContent,
  resolveMailInlineImages,
  markUnloadedMailImages,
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

describe("resolveMailInlineImages", () => {
  const inline = new Map([["Logo.1@Example", "blob:http://app/1"]]);

  it("points cid: references at the part, in any case and URL-encoded", () => {
    const html =
      '<img src="cid:logo.1@example"><td background=cid:Logo.1%40Example>' +
      '<div style="background:url(cid:logo.1@example)">';
    expect(resolveMailInlineImages(html, inline)).toBe(
      '<img src="blob:http://app/1"><td background=blob:http://app/1>' +
        '<div style="background:url(blob:http://app/1)">',
    );
  });

  it("leaves a link to a cid: as written", () => {
    const html = '<a href="cid:logo.1@example">x</a><img src="cid:logo.1@example">';
    expect(resolveMailInlineImages(html, inline)).toBe(
      '<a href="cid:logo.1@example">x</a><img src="blob:http://app/1">',
    );
  });

  it("leaves a cid: the message does not have", () => {
    expect(resolveMailInlineImages('<img src="cid:other@x">', inline)).toBe(
      '<img src="cid:other@x">',
    );
  });
});

describe("buildMailHtmlDocument", () => {
  it("shows the message's own images without allowing remote ones", () => {
    const doc = buildMailHtmlDocument('<img src="cid:a@b">', {
      inline: new Map([["a@b", "blob:http://app/2"]]),
    });
    expect(doc).toContain('<img loading="lazy" decoding="async" src="blob:http://app/2">');
    expect(doc).toContain("img-src data: blob: cid:");
    expect(doc).not.toContain("https:");
  });

  it("blocks scripts and remote images by default", () => {
    const doc = buildMailHtmlDocument("<p>hi</p>");
    expect(doc).toContain("script-src 'none'");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("img-src data: blob: cid:");
    expect(doc).not.toContain("https:");
  });
  it("never allows any network host for images, the image proxy included", () => {
    const doc = buildMailHtmlDocument('<img src="https://suite.example/api/v1/mail/images">');
    expect(doc).toContain('img-src data: blob: cid:">');
    expect(doc).not.toMatch(/img-src[^"]*(https?:|suite\.example)/);
  });
  it("opens links outside the frame", () => {
    expect(buildMailHtmlDocument("")).toContain('<base target="_blank">');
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

describe("markUnloadedMailImages", () => {
  it("marks images that will not load and drops their source; loaded copies stay", () => {
    const out = markUnloadedMailImages(
      '<img src="https://x.example/a.png" srcset="https://x.example/a2.png 2x" width="600" height="200">' +
        '<img src="cid:logo@x"><img src="blob:http://app/1"><img src="data:image/png;base64,AA">',
    );
    const doc = new DOMParser().parseFromString(out, "text/html");
    const [remote, cid, blob, data] = Array.from(doc.querySelectorAll("img"));
    expect(remote.getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);
    expect(remote.hasAttribute("srcset")).toBe(false);
    expect(remote.hasAttribute("data-unloaded")).toBe(true);
    expect(remote.getAttribute("width")).toBe("600");
    expect(remote.style.aspectRatio).toBe("600 / 200");
    expect(cid.hasAttribute("data-unloaded")).toBe(true);
    expect(blob.getAttribute("src")).toBe("blob:http://app/1");
    expect(data.hasAttribute("data-unloaded")).toBe(false);
  });

  it("leaves markup without images untouched", () => {
    expect(markUnloadedMailImages("<p>Hi</p>")).toBe("<p>Hi</p>");
  });
});
