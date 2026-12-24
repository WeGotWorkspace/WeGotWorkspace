// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mailImageProxySources, rewriteMailRemoteImages } from "@/mail-core/src/mail-remote-images";

const PROXY = "https://suite.example/api/v1/mail/images";
const proxied = (name: string) => `${PROXY}?url=${name}&sig=s`;
const images = [
  { url: "https://t.example/a.png", proxyUrl: proxied("a") },
  { url: "https://t.example/b.png", proxyUrl: proxied("b") },
  { url: "https://t.example/bg.gif", proxyUrl: proxied("bg") },
];

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

describe("rewriteMailRemoteImages", () => {
  it("points the listed images at the proxy and leaves the rest as written", () => {
    const doc = parse(
      rewriteMailRemoteImages(
        '<img id="a" src="https://t.example/a.png"><img id="x" src="https://tracker.example/p.gif">',
        images,
      ),
    );
    expect(doc.getElementById("a")?.getAttribute("src")).toBe(proxied("a"));
    expect(doc.getElementById("x")?.getAttribute("src")).toBe("https://tracker.example/p.gif");
  });

  it("reads //host as https, and rewrites srcset, background and CSS url()", () => {
    const html =
      '<img id="p" src="//t.example/a.png" srcset="https://t.example/a.png 1x, https://t.example/b.png 2x">' +
      '<td id="t" background="https://t.example/bg.gif"></td>' +
      '<p id="s" style="background:url(&quot;https://t.example/bg.gif&quot;)">x</p>' +
      "<style>.h{background:url(https://t.example/bg.gif)}</style>";
    const out = rewriteMailRemoteImages(`<table><tr>${html}</tr></table>`, images);
    const doc = parse(out);
    expect(doc.getElementById("p")?.getAttribute("src")).toBe(proxied("a"));
    expect(doc.getElementById("p")?.getAttribute("srcset")).toBe(
      `${proxied("a")} 1x, ${proxied("b")} 2x`,
    );
    expect(doc.getElementById("s")?.getAttribute("style")).toContain(proxied("bg"));
    expect(doc.querySelector("style")?.textContent).toBe(`.h{background:url("${proxied("bg")}")}`);
    expect(out).not.toContain("https://t.example/");
  });

  it("returns the markup untouched when nothing is signed", () => {
    expect(rewriteMailRemoteImages('<img src="https://t.example/a.png">', [])).toBe(
      '<img src="https://t.example/a.png">',
    );
  });
});

describe("mailImageProxySources", () => {
  it("allows the proxy path only, once", () => {
    expect(mailImageProxySources(images)).toEqual([PROXY]);
    expect(mailImageProxySources([{ url: "x", proxyUrl: "/relative" }])).toEqual([]);
  });
});
