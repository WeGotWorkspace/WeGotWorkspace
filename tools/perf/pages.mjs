/**
 * The pages the perf harness measures (#3276): one table for the Lighthouse runner and the
 * `ready` runner, so both measure the same URL on the same seeded data.
 *
 * `ready` is a Playwright selector for the first piece of the user's own content on that view
 * (seeded data, not the shell). The `ready` time is from the start of the navigation until it
 * is visible. `needs` names a seed feature the page cannot run without (`mail`: the test Dovecot).
 */

/** @typedef {{ channel: string, meeting: string, mail: boolean, doc: string, sheet: string, driveFolder: string, day: string }} Seed */
/** @typedef {{ key: string, label: string, route: (seed: Seed) => string, ready: string, signedOut?: boolean, needs?: "mail" }} Page */

/** @type {readonly Page[]} */
export const PAGES = Object.freeze([
  { key: "login", label: "Sign-in", route: () => "/login", ready: 'input[type="password"]', signedOut: true },
  { key: "home", label: "Home", route: () => "/overview", ready: 'role=region[name=/^Pick up where you left off$/] >> role=link' },
  { key: "mail", label: "Mail", route: () => "/mail", ready: "text=/Big (thread|message) \\d+/", needs: "mail" },
  { key: "calendar", label: "Calendar week", route: (s) => `/calendar/week/${s.day}`, ready: "role=button[name=/Perf /]" },
  { key: "contacts", label: "Contacts", route: () => "/contacts/all", ready: 'role=heading[name=/^Anna Adams$/]' },
  { key: "tasks", label: "Tasks", route: () => "/tasks", ready: "role=heading[name=/ (Inbox|Project|Ops) #\\d+$/]" },
  { key: "notes", label: "Notes", route: () => "/notes/all", ready: "role=heading[name=/^Perf note /]" },
  {
    key: "drive",
    label: "Drive",
    route: (s) => `/drive?view=folder&path=${encodeURIComponent(s.driveFolder)}`,
    ready: "role=button[name=/^file-\\d{4}-/]",
  },
  { key: "docs", label: "Docs editor", route: (s) => `/docs?file=${encodeURIComponent(s.doc)}`, ready: "role=heading[name=/^Section 1:/]" },
  { key: "sheets", label: "Sheets", route: (s) => `/sheets?file=${encodeURIComponent(s.sheet)}`, ready: 'role=gridcell[name=/^2026-02-02$/]' },
  { key: "chat", label: "Chat channel", route: (s) => `/meet/channels/${encodeURIComponent(s.channel)}`, ready: "text=/#149$/" },
  { key: "meet", label: "Meeting page", route: (s) => `/meet/meetings/${encodeURIComponent(s.meeting)}`, ready: "role=heading[name=/^Perf meeting$/]" },
]);

export const PAGE_KEYS = Object.freeze(PAGES.map((p) => p.key));

/**
 * The pages to run: all, or the comma-separated `only` list, minus pages the seed cannot serve.
 * @param {Seed} seed
 * @param {string | undefined} only
 */
export function selectPages(seed, only) {
  const wanted = only ? new Set(only.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  if (wanted) {
    const unknown = [...wanted].filter((k) => !PAGE_KEYS.includes(k));
    if (unknown.length) throw new Error(`unknown page(s): ${unknown.join(", ")}; known: ${PAGE_KEYS.join(", ")}`);
  }
  const skipped = [];
  const pages = PAGES.filter((p) => {
    if (wanted && !wanted.has(p.key)) return false;
    if (p.needs === "mail" && !seed.mail) {
      skipped.push(`${p.key} (no test mailbox: set PERF_IMAP_HOST and seed again)`);
      return false;
    }
    return true;
  });
  return { pages, skipped };
}

/**
 * Browser launch options shared by both runners: PERF_CHROME when set (a local Chromium),
 * otherwise the full Chromium build of the repo's pinned Playwright in new headless mode
 * (channel "chromium", not the headless shell), the build the Lighthouse floors are measured on.
 */
export function chromeOptions(env = process.env) {
  return env.PERF_CHROME ? { executablePath: env.PERF_CHROME } : { channel: "chromium" };
}
