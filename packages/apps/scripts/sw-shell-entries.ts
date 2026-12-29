/**
 * Which precache entries the service worker installs first (#3275): the app
 * shell, so a first visit paints and runs its route without waiting for every
 * other app's code. Everything else is fetched later by the worker's paced
 * background fill (`src/lib/offline/core/sw-shell-fill.ts`).
 *
 * The set is read from the build itself, never from a hand-kept list:
 *
 * - `index.html` and every local file it links (`theme-boot.js`, font preloads,
 *   the entry script and its stylesheet);
 * - the entry chunk and every chunk it imports statically, with their CSS
 *   (lazy routes are dynamic imports, so they stay out);
 * - every local file the shell CSS points at with `url(...)` (the fonts);
 * - `app-icons/`: the shell draws every app's icon (home grid, app switcher,
 *   tab favicon) from there.
 *
 * `shellPrecachePlugin()` records the set once Vite has written the app bundle;
 * `markShellEntries` is the Workbox `manifestTransforms` step that flags those
 * entries with `shell: true` in `self.__WB_MANIFEST`.
 */

import type { Plugin, Rollup } from "vite";

type OutputAsset = Rollup.OutputAsset;
type OutputBundle = Rollup.OutputBundle;
type OutputChunk = Rollup.OutputChunk;

/** Directories whose every file is part of the shell. */
export const SHELL_DIRECTORIES = ["app-icons/"];

/** A precache manifest entry as Workbox's `manifestTransforms` see it. */
export type ManifestEntry = { url: string; revision: string | null; size: number; shell?: boolean };

/** Paths (no leading slash) of local files an HTML or CSS text references. */
export function localReferences(text: string, kind: "html" | "css"): Set<string> {
  const found = new Set<string>();
  const pattern =
    kind === "css" ? /url\(\s*["']?([^"')]+)["']?\s*\)/g : /\s(?:src|href)\s*=\s*["']([^"']+)["']/g;
  for (const match of text.matchAll(pattern)) {
    const raw = match[1].trim();
    if (/^(?:data:|https?:|\/\/|#|mailto:)/i.test(raw)) continue;
    const path = raw.replace(/^\.?\//, "").replace(/[?#].*$/, "");
    if (path) found.add(path);
  }
  return found;
}

type ViteChunk = OutputChunk & { viteMetadata?: { importedCss: Set<string> } };

/**
 * Shell file names (relative to the build output, no leading slash) from a
 * Rollup output bundle. Returns null when the bundle has no `index.html`
 * (a worker or service-worker build), so the caller keeps its last answer.
 */
export function shellFilesFromBundle(bundle: OutputBundle): Set<string> | null {
  const items = Object.values(bundle);
  const html = items.find(
    (item): item is OutputAsset => item.type === "asset" && item.fileName === "index.html",
  );
  if (!html) return null;
  const shell = new Set(["index.html"]);
  const chunks = items.filter((item): item is ViteChunk => item.type === "chunk");
  const chunksByFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const pending = chunks.filter((chunk) => chunk.isEntry);
  for (const ref of localReferences(String(html.source), "html")) {
    shell.add(ref);
    const chunk = chunksByFile.get(ref);
    if (chunk) pending.push(chunk);
  }
  // The entry and its static imports; lazy routes are dynamic imports and stay out.
  const seen = new Set<string>();
  const css = new Set<string>();
  for (let chunk = pending.pop(); chunk; chunk = pending.pop()) {
    if (seen.has(chunk.fileName)) continue;
    seen.add(chunk.fileName);
    shell.add(chunk.fileName);
    for (const file of chunk.viteMetadata?.importedCss ?? []) css.add(file);
    for (const file of chunk.imports) {
      const next = chunksByFile.get(file);
      if (next) pending.push(next);
    }
  }
  for (const ref of shell) if (ref.endsWith(".css")) css.add(ref);
  for (const file of css) {
    shell.add(file);
    const asset = bundle[file];
    if (asset?.type !== "asset") continue;
    for (const ref of localReferences(String(asset.source), "css")) shell.add(ref);
  }
  return shell;
}

/** True when a precache URL belongs to the shell. */
export function isShellUrl(url: string, shellFiles: ReadonlySet<string>): boolean {
  const path = url.replace(/^\.?\//, "");
  return shellFiles.has(path) || SHELL_DIRECTORIES.some((dir) => path.startsWith(dir));
}

/**
 * Workbox `manifestTransforms` step: flag shell entries, shell first.
 *
 * Without an app bundle (`shellFiles` null) it changes nothing: `vite.config.ts`
 * is also the base of builds that have no `index.html`, such as
 * `storybook build`, and the dev worker has an empty precache. A worker with no
 * entry flagged installs its whole precache, as before #3275 (see `src/sw.ts`).
 */
export function markShellEntries(
  entries: ManifestEntry[],
  shellFiles: ReadonlySet<string> | null,
): ManifestEntry[] {
  if (!shellFiles) return entries;
  const marked = entries.map((entry) =>
    isShellUrl(entry.url, shellFiles) ? { ...entry, shell: true } : entry,
  );
  marked.sort((a, b) => Number(Boolean(b.shell)) - Number(Boolean(a.shell)));
  return marked;
}

/**
 * Vite plugin + Workbox transform pair. Add `plugin` to the app's plugins and
 * `transform` to `injectManifest.manifestTransforms`.
 */
export function shellPrecachePlugin(): {
  plugin: Plugin;
  transform: (entries: ManifestEntry[]) => Promise<{ manifest: ManifestEntry[] }>;
} {
  let shellFiles: Set<string> | null = null;
  return {
    plugin: {
      name: "wgw-sw-shell-entries",
      apply: "build",
      // After every plugin emitted its files: Vite writes `index.html` late.
      writeBundle(_options, bundle) {
        shellFiles = shellFilesFromBundle(bundle) ?? shellFiles;
      },
    },
    transform: async (entries) => ({ manifest: markShellEntries(entries, shellFiles) }),
  };
}
