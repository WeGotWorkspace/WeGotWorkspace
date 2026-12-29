import { describe, expect, it } from "vitest";
import {
  isShellUrl,
  localReferences,
  markShellEntries,
  shellFilesFromBundle,
  shellPrecachePlugin,
} from "./sw-shell-entries.ts";

const asset = (fileName, source) => ({ type: "asset", fileName, source });
const chunk = (fileName, { isEntry = false, imports = [], css = [] } = {}) => ({
  type: "chunk",
  fileName,
  isEntry,
  imports,
  dynamicImports: [],
  viteMetadata: { importedCss: new Set(css) },
});

function bundleOf(...items) {
  return Object.fromEntries(items.map((item) => [item.fileName, item]));
}

const HTML = `<!doctype html><html><head>
<script src="/assets/theme-boot.js"></script>
<link rel="preload" href="./fonts/Sans.woff2" as="font" crossorigin="anonymous" />
<script type="module" crossorigin src="/assets/index-a1.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-c1.css">
<a href="https://example.test/x">x</a>
</head></html>`;

const APP_BUNDLE = bundleOf(
  asset("index.html", HTML),
  asset("assets/theme-boot.js", ""),
  chunk("assets/index-a1.js", { isEntry: true, imports: ["assets/vendor-v1.js"] }),
  chunk("assets/vendor-v1.js", { css: ["assets/vendor-c2.css"] }),
  chunk("assets/calendar-app-x.js", { imports: ["assets/vendor-v1.js"], css: ["assets/cal.css"] }),
  asset(
    "assets/index-c1.css",
    `@font-face{src:url(/fonts/Sans.woff2)} .a{background:url("data:image/svg+xml,%3C")}`,
  ),
  asset("assets/vendor-c2.css", `@font-face{src:url('/fonts/Mono.woff2?x=1')}`),
  asset("assets/cal.css", `.c{background:url(/img/cal.png)}`),
);

describe("localReferences", () => {
  it("finds local src/href links in HTML and skips other hosts", () => {
    expect([...localReferences(HTML, "html")].sort()).toEqual([
      "assets/index-a1.js",
      "assets/index-c1.css",
      "assets/theme-boot.js",
      "fonts/Sans.woff2",
    ]);
  });

  it("finds url() files in CSS, without data URLs or queries", () => {
    expect([
      ...localReferences(`url(/a.woff2) url("b.png?v=1") url(data:x) url(https://x/y)`, "css"),
    ]).toEqual(["a.woff2", "b.png"]);
  });
});

describe("shellFilesFromBundle", () => {
  it("takes the page, the entry with its static imports and CSS, and the fonts they use", () => {
    expect([...shellFilesFromBundle(APP_BUNDLE)].sort()).toEqual([
      "assets/index-a1.js",
      "assets/index-c1.css",
      "assets/theme-boot.js",
      "assets/vendor-c2.css",
      "assets/vendor-v1.js",
      "fonts/Mono.woff2",
      "fonts/Sans.woff2",
      "index.html",
    ]);
  });

  it("leaves lazy route chunks and their CSS out", () => {
    const shell = shellFilesFromBundle(APP_BUNDLE);
    expect(shell.has("assets/calendar-app-x.js")).toBe(false);
    expect(shell.has("assets/cal.css")).toBe(false);
    expect(shell.has("img/cal.png")).toBe(false);
  });

  it("returns null for a bundle without index.html (the worker builds)", () => {
    expect(shellFilesFromBundle(bundleOf(chunk("sw.mjs", { isEntry: true })))).toBeNull();
  });
});

describe("markShellEntries", () => {
  const shell = new Set(["index.html", "assets/index-a1.js"]);
  const entries = [
    { url: "assets/calendar-app-x.js", revision: null, size: 1 },
    { url: "app-icons/home.svg", revision: "r1", size: 1 },
    { url: "assets/index-a1.js", revision: null, size: 1 },
    { url: "index.html", revision: "r2", size: 1 },
    { url: "pwa-icons/home-512.png", revision: "r3", size: 1 },
  ];

  it("flags the shell and the app icons, shell first", () => {
    const marked = markShellEntries(entries, shell);
    expect(marked.map((e) => [e.url, Boolean(e.shell)])).toEqual([
      ["app-icons/home.svg", true],
      ["assets/index-a1.js", true],
      ["index.html", true],
      ["assets/calendar-app-x.js", false],
      ["pwa-icons/home-512.png", false],
    ]);
  });

  it("changes nothing when no app bundle was seen (Storybook, the dev worker)", () => {
    expect(markShellEntries(entries, null)).toEqual(entries);
    expect(markShellEntries([], null)).toEqual([]);
  });

  it("matches URLs with a leading ./ or /", () => {
    expect(isShellUrl("./index.html", shell)).toBe(true);
    expect(isShellUrl("/app-icons/x.svg", shell)).toBe(true);
    expect(isShellUrl("sounds/chime.mp3", shell)).toBe(false);
  });
});

describe("shellPrecachePlugin", () => {
  it("remembers the app bundle across later worker builds", async () => {
    const { plugin, transform } = shellPrecachePlugin();
    plugin.writeBundle({}, APP_BUNDLE);
    plugin.writeBundle({}, bundleOf(chunk("sw.mjs", { isEntry: true })));
    const { manifest } = await transform([
      { url: "assets/calendar-app-x.js", revision: null, size: 1 },
      { url: "index.html", revision: "r", size: 1 },
    ]);
    expect(manifest[0]).toEqual({ url: "index.html", revision: "r", size: 1, shell: true });
    expect(manifest[1].shell).toBeUndefined();
  });

  it("leaves a Storybook build alone: iframe.html, no index.html", async () => {
    const { plugin, transform } = shellPrecachePlugin();
    plugin.writeBundle(
      {},
      bundleOf(
        asset("iframe.html", `<script type="module" src="./assets/iframe-a.js"></script>`),
        chunk("assets/iframe-a.js", { isEntry: true }),
      ),
    );
    const entries = [
      { url: "iframe.html", revision: "r", size: 1 },
      { url: "assets/iframe-a.js", revision: null, size: 1 },
    ];
    await expect(transform(entries)).resolves.toEqual({ manifest: entries });
  });
});
