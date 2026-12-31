Source: #3358 (body-hash: 715383f5)

# Suite search on the device: Drive, Docs, Sheets, Notes and Tasks on the shared search engine

Technical translation of Task #3358 under Epic #3030 (less readable customer content on our servers). The engine this builds on is designed in the Mail search plan, Task #3290 (`.agents/specs/3290-mail-search/` in PR #3291, not yet on `main`), and built by Tasks #3319 (worker and one meaning of "match") and #3320 (local SQLite WASM index).

Decisions this plan starts from (Epic #401, Decisions):

- **2026-12-29:** Mail search keeps no index of message text on our server, in line with #3030. Full-text search runs on the device.
- **2026-12-31:** Phones get the same local index as desktop. A shared device or `off` mode keeps no local index; there, search goes through the server and slow is acceptable.
- **2026-12-31 (asked by the product lead for this plan):** the device search engine is built so other apps can share it later, without landing it for them now. Mail is its first adapter.

This document is a plan. Nothing in it is built yet, and nothing lands for the apps below until the Mail engine has landed.

## Goal

Every app's search box answers from a word index on the user's own device, built by the engine Mail search builds: SQLite WASM + FTS5 in OPFS, one leader tab, a worker, streamed results, one meaning of "match". Each app adds an adapter that feeds the engine its items (id, title, path or container, dates, text) from data the device already syncs, plus a text pass for items it does not keep. When the last app has moved, the server's unified index keeps names and metadata only, and no copy of document text.

## Today, per app

What each search box does now, what it reads, and what text the server keeps for it. Line references are in plan.md, What exists.

| App | Search box asks | Matches | Server keeps text for it |
|-----|-----------------|---------|--------------------------|
| Docs | Server unified index (`/search/results`, `sources: file`, md/txt/docx/gdoc), online; device tree by name, offline | Title, path and body text of md/txt files (server `LIKE` and term prefix) | Yes: `search_documents.body_text` and body `search_terms` for md, txt, csv, wtc up to 512 KB, plus Markdown frontmatter in `metadata_json` |
| Sheets | Same component as Docs, extensions ycsv and csv | Title and path; body only for csv (ycsv is not read by the indexer) | csv bodies only |
| Drive | JMAP `FileNode/query nameMatch`, online; device tree by name, offline | File name only | None for the search box; All Files and the dashboard list files through the index's browse mode (no query) |
| Notes | Nothing: browser filter over loaded notes | Title, excerpt, body, notebook, tags (substring) | Notes are calendar objects, no longer indexed (#3035). The `note` source only holds legacy `.notes` files on Drive |
| Tasks | Nothing: browser filter over loaded tasks | Title, description, categories (substring) | None. `Task/query` `text` reads the tasks; no index |
| Contacts | Nothing: browser filter over loaded cards | Name, subtitle, emails, phones (substring) | Yes: `carddav` rows with name, organisation, title, note, emails, phones, address in `body_text`; and `card_search_text` for `ContactCard/query` `text` (#3087) |
| Calendar | Nothing: browser filter over the loaded window (12 months back, 24 ahead) | Title, description, locations (substring) | None (#3035 dropped `caldav`) |
| MCP tools | Drive, Docs, Sheets: a name walk over the disk (`DriveService::search`), not the index. Notes: index source `note`. Contacts: index source `carddav`. Mail: `Email/query` | Names; legacy note files; contact text | Same rows as above |
| Admin | Search pane rebuilds the index (`admin/search/jobs`) | — | — |

So the server's document text serves two screens (Docs and Sheets content search), two MCP tools (notes, contacts) and the snippet line in results. Everything else either searches names or filters in the browser over loaded data, which misses whatever the device has not loaded (lean windows: Drive 14 days, Docs, Notes, Tasks and Calendar 30 days, Contacts 200 cards).

## Non-goals

- Building anything now. Each chunk gets its own Task once Mail's engine chunks (#3319, #3320) have landed and its decisions below are made.
- Changing the Mail search plan or the engine's design. Where this plan needs something from the engine, it is listed under Technical constraints as a requirement to check when #3320 lands, not as a change to #3290.
- Changing the server index now. The index itself changes only in the last chunk.
- Relevance ranking beyond FTS5's own, highlighting inside documents, search inside attachments of Mail.
- Meet chat and calendar events in the device index (see decision G).
- Vault folders (#3031, #3042): their files are opaque to the server; the device index may include their text later, under the vault's own plan.

## Affected packages

- packages/apps: one adapter per app in its offline domain (`lib/offline/<app>/`), wired to the shared engine; the search hooks of `docs-core`, `sheets-core`, `drive-core`, `notes-core`, `tasks-core`; Settings → storage lines per app.
- packages/api: two chunks. First a search path that reads documents for a query and stores nothing, for shared devices, own devices whose index is still building, and MCP tools (decisions D and E). Last, the indexer stops writing body text, a migration clears it, the snippet goes and `carddav` rows shrink.
- docs: this spec folder; `packages/api/docs/` search section in the last chunk.

## Technical constraints

- **One engine, one database per user per browser.** Each app is an adapter on the engine Mail builds, not a second engine. Requirements to check against the engine when #3320 lands:
  - The index schema has a document kind (app) column or one FTS table per app, so an app can be wiped, rebuilt and counted alone.
  - The query API takes the app (or a list of apps) and returns ids with their app, so per-app boxes work now and one box across apps is a UI change later (decision F).
  - The coverage idea (what is indexed, what is not yet) is per app and per container (Drive root, Team drive, notebook, task list), not only per mail account.
  - One meaning of "match" (`match-cases.json`, #3319) holds for every app: word starts, implicit AND, quoted phrases. Today's substring filters in Notes, Tasks and Drive change to word starts; each chunk says so in its PR.
- **Sources of text on the device.** Adapters index from what the offline domains already keep and only fetch what is missing:
  - Docs and text files: the y-indexeddb collab rooms the device keeps for md, markdown, txt (Docs body sync) and for every collab text file Drive syncs (md, txt, csv, ycsv, json and others).
  - Sheets: the cells' text from the ycsv room (Y document), not the raw file.
  - Drive: names, paths, extension, size, dates and tags from `drive_entries`; text from the rooms above; text from PDF and Office files only per decision B.
  - Notes and Tasks: the Dexie rows of `notes_notes` and `tasks_items` (JSON `data`).
- **Text pass.** For items the device does not keep (lean mode, files outside the body window), an adapter fetches the text once, indexes it and drops it, through the background sync pacer (Epic #2284), the same way Mail's body-text pass works. Its reach per app is decision B. Text per item is capped (today's server cap is 512 KB); words past the cap are not found, and the docs say so.
- **Change feed.** Each adapter indexes on the same events its offline domain already handles (JMAP `/changes`, collab room updates, local edits), so an edit is searchable on the next keystroke on the device that made it, and after the next sync elsewhere.
- **Access.** The device index only ever holds items the user could read when they were synced. Losing access (left Team, revoked share, archived project) must remove rows: the adapter deletes rows when the domain's sync removes the item, and drops a whole container (Team drive, shared folder) when its access ends. Today the server checks access on every query (`whereReadable`); on the device the rows themselves must go.
- **Storage gate (#2642).** The engine's OPFS pool is already covered by Mail chunk #3320 (shared device and `off` keep nothing; per-domain wipe deletes it). Each adapter's rows belong to its app's domain: switching one app to `off`, or a per-domain wipe, deletes only that app's rows. Each app's index size gets a line next to its storage line in Settings.
- **Phones.** The same rules as Mail (decision (d) of #3290): visible-tab, battery- and network-aware pacing, about 50 ms of CPU per batch, resumable.
- **Skipping nothing while an app's index builds.** Until an app's adapter covers a container, its search box still asks what it asks today (server index for Docs and Sheets, `FileNode/query` names for Drive, the loaded-data filter for Notes and Tasks), and shows when the device index is still building. Once an app's text has left the server (decision A), the server part of that fallback is decision D's path.
- **File size and hooks.** No counted source file over 800 lines; adapters live in `lib/offline/<app>/` or `lib/search/adapters/`, not in `*-core` hooks.

## Edge cases

- A Team drive with many files shared with 30 members: each member's device indexes it (decision C).
- A file renamed or moved: its row keeps its id and gets the new name and path; Drive search finds it by the new name at once on the device that moved it.
- A file deleted, or a share revoked, while the device was offline: the next sync removes the row; until then the device may show a hit it can no longer open, and opening it fails with the existing "no access" state.
- A ycsv sheet with 100k cells: text is capped like any item.
- A PDF or Office file larger than the content sync limit (8 MB default): not on the device; under decision B option B2 it is not indexed by content.
- A shared device or `off` mode: no device index; search per decision D. Notes, Tasks, Contacts and Calendar search what the tab has loaded, as today.
- Switching a device from shared to own: the index starts building from empty, and decision D's path answers until it covers each app. From own to shared: the OPFS pool is deleted with the rest (#3320).
- The device question is still open: treated as shared until answered.
- Two tabs of different apps: one leader holds the pool for all apps; the Docs tab and the Mail tab both query through it.
- An evicted OPFS pool: every app's rows are gone; each app falls back to today's behaviour until the rebuild catches up.

## Open product decisions

Each decision has options and our advice. No chunk that depends on an open decision starts until it is made. Decisions are recorded in Epic #3030's Decisions (or the new Epic, if one is filed) and then here under Decided.

### A. What happens to the server index, and when

Today `search_documents` keeps names, paths, metadata and `body_text`, and `search_terms` keeps title, meta and body words. Docs, Sheets, Drive All Files, the dashboard and the MCP notes and contacts tools use it.

- **A1. Drop body text now, for all apps at once.** Fastest for #3030. Docs and Sheets lose content search until their device index ships.
- **A2. Drop body text per app, in the same release where that app's device search ships; drop the column and the body words in a last chunk.** Nobody loses content search on an own device. The copy stays a little longer.
- **A3. Keep body text on the server.** Against #3030; the device index would only be a speed-up.

What stays in every option except A3: names, paths, extension, category, size, dates, owner and Team (the "metadata" that Drive All Files, the dashboard, browse mode and name search on shared devices need). Markdown frontmatter in `metadata_json` and the `meta` words built from it are document text and go with the body. Contacts' `carddav` rows keep the display name only; the rest of a card's text (organisation, note, emails, phones, address) goes. `card_search_text` (for `ContactCard/query` `text`, used by CardDAV and JMAP clients) is a separate copy and gets its own decision under #3030, not here.

**Advice: A2.** It matches how Mail moved: no user loses search on the way. Write the server's stop-writing switch per source in the first app chunk, so each app chunk only flips its own extensions.

### B. How far each app's device index reaches, and what Drive does with PDF and Office files

Mail's index reaches all mail, through a text pass that fetches and drops (decision (e) of #3290). The same question per app:

- **B1. Only what the device already keeps.** No new traffic. In lean mode, Docs and Notes older than 30 days are not searchable by content. Drive's PDF and Office files are searchable by name only.
- **B2. All text files and items the user can read, through a text pass (fetch, index, drop); PDF and Office only when the file is already on the device.** md, txt, csv, ycsv and Notes and Tasks text reach everything. PDF and Office text is extracted on the device (Word with `mammoth` and Excel with `exceljs`, which the app already ships for import; PDF needs `pdf.js`, a new lazy bundle of about 1 MB) only for files Drive content sync has already downloaded (8 MB default limit).
- **B3. Everything, PDF and Office included, fetched for indexing.** Full-text search of every file. Downloads every file a user can read to every device, which for large shared folders means gigabytes per member, on phones too.

Today's server never reads PDF or Office contents (the indexer reads md, txt, csv and wtc only), so B1 and B2 lose nothing for those files. **Advice: B2**, and ship PDF and Office extraction as its own chunk after Drive, so the first Drive chunk does not wait on `pdf.js`.

Large shared folders: names and metadata for every file the Drive tree lists are small (a few hundred bytes per file) and always indexed. Text follows B. The text pass is paced per user, and the index size has its own line in Settings → Drive, so a user sees what a big Team drive costs.

### C. Team-shared content: every member's device indexes it

A Team drive, a shared folder, a Team notebook or task list is indexed separately on each member's device. That is the price of keeping no text on the server: N members means N downloads of the text pass and N copies on devices.

- **C1. Every member indexes everything they can read (names and text, per B).** Simple, complete, works offline. Costs traffic and device space per member.
- **C2. Names for everything; text only for containers the member opened in the last N days or pinned.** Less traffic. Content search misses Team files the member never opened, which is often the point of searching.
- **C3. A shared server index only for Team content.** Against #3030 for exactly the content with the most readers.

**Advice: C1**, with B's per-item caps and the pacer. Measure the text pass on the largest Team drive we host before the Drive chunk ships, and come back to C2 only if the numbers are bad.

### D. Shared device and `off` mode

A shared device (and a device whose "is this your own device?" question is still open) puts every app in `off` mode: nothing is written to device storage, no sync pass runs, and each app works from a copy in the tab's memory that is gone when the tab closes or the user signs out. So there is no device index, and the engine's text pass does not run. Mail's answer (decided 2026-12-31) is: no local index, search goes through our server to the provider, slow is fine. The other apps have no provider: our server is the only place the documents live.

**What each app can still search on a shared device:**

| App | Names | Text | Where the text comes from |
|-----|-------|------|---------------------------|
| Notes | Yes | Yes, as today | The notes the app loads on open, bodies included, held in memory. Same substring filter as today |
| Tasks | Yes | Yes, as today | The loaded tasks in memory; the server's `Task/query` `text` also reads tasks without an index |
| Contacts | Yes | Yes, as today | The loaded cards in memory |
| Calendar | Yes | Yes, as today | The loaded window (12 months back, 24 ahead) in memory |
| Drive | Yes (server name search) | No, as today | — |
| Docs, Sheets | Yes (server name search) | Today: the server's text index. After that copy is gone: only through decision D | The server, which has the files |

So the real question is Docs and Sheets (and Drive, if Drive gains content search through decision B): how do they search inside documents on a device that keeps nothing?

**The same path serves more than shared devices.** An own device also has no device index, or only part of one, in these cases: the first hours after sign-in while the index builds; a private window or a plain `http://` install, which has no OPFS; a browser that evicted OPFS; a failed WASM load. Mail covers those with the provider search. Without a server path, these users would also lose content search in Docs as soon as the server's text copy goes. Whatever we pick here is also the fallback for those cases and for MCP (decision E).

**Options:**

- **D1. Names only.** Docs, Sheets and Drive search names, paths and metadata on the server (what stays in the index under A). The search box says that searching inside documents needs this device to keep data, with a link to the device setting. Cheapest. Shared-device users and own devices still building their index lose content search in Docs and Sheets, which they have today.
- **D2. A slow search on the server that stores nothing.** For a query, the server reads the user's readable text files (md, txt, csv; ycsv cells) newest first, checks them with the shared meaning of "match", and streams hits back. It stops after a time budget (for example 20 seconds, as Mail's provider search) and then says "not every document was searched", with a "search further" action that continues from where it stopped. Nothing with text is written: no index, no cache of text, no query in the logs (#3032). Only the ids of hits may be kept for a short time so paging does not scan again, as Mail keeps its provider hits for 120 seconds. Access is checked per file, as when a file is opened. Vault folders are skipped (#3042). Costs server time per query, growing with the size of the user's Drive.
- **D3. A session index in the tab's memory.** The engine runs with an in-memory database (no OPFS) for the session and indexes what the session has loaded. Gone when the tab closes. It gives Notes, Tasks, Contacts and Calendar word-start matching like own devices, but adds no Docs content: a shared device does not download all documents. Useful only together with D1 or D2.
- **D4. Keep the server's text index for shared devices.** The copy stays for every user, because the server cannot know in advance who will sign in on a shared device. This is what #3030 removes, so it is not really an option; listed for completeness.

**Sub-questions for D2:**

- **How slow is acceptable?** Mail accepts slow on a shared device. Advice: the same 20-second budget, first hits shown as they come.
- **What is searched first?** Advice: the drive or folder the user is in, then everything else, newest first. Most searches look for something recent.
- **Load on shared hosting (Epic #2284).** Advice: one scan per user at a time (a new query cancels the old one), counted in the existing search rate-limit bucket, and text files over 512 KB skipped as today.
- **What does the user see?** Advice: one plain line under the search box on a shared device or while the index builds: "Searching inside documents is slower on this device." No setting to change it on a shared device.

**Advice: D2, with D3 left out for now.** D2 keeps the promise Mail makes on a shared device (slow but complete, nothing stored), it is the fallback own devices need while their index builds, and the same code serves MCP (E). Notes, Tasks, Contacts and Calendar keep today's in-memory filter on a shared device, which already searches their text. If a measurement shows D2 does not fit the shared-hosting budget, fall back to D1 for shared devices and keep D2 only for MCP and building indexes. Build D2 before any app's text leaves the server (plan.md, chunk 1), so no user loses content search on the way.

### E. MCP and the AI assistant

MCP tools run on the server, without a device. Today Drive, Docs and Sheets tools already search names only (a disk walk, not the index); the notes tool reads index source `note` (legacy `.notes` files only, since Notes moved to calendar objects); the contacts tool reads `carddav` body text.

- **E1. MCP uses the same no-store path as a shared device (D).** Names from the index, plus the bounded text scan for content. Slow is fine for an assistant.
- **E2. MCP asks one of the user's devices to search.** Needs a device online and reachable; fragile and complex.
- **E3. MCP keeps a server text index for users who turn on the assistant.** Against #3030 for those users.

**Advice: E1.** Also fix the notes tool to search Notes app notes (calendar objects, read per query like `Task/query`), and keep the contacts tool on `ContactCard/query` `text` instead of the `carddav` index.

### F. One search box across apps, or per-app search first

- **F1. Per-app search first; one engine and one database underneath.** Each app's box searches its own rows. A box across apps later is a UI change on the same index.
- **F2. One box across apps from the start.** Needs a shared results UI, routing into each app, and every app's adapter before it is useful.

**Advice: F1.** Today there is no box across apps (no command palette or global search in the apps), and Mail search ships per app. Revisit a box across apps once Docs, Drive and Notes have moved.

### G. Contacts and Calendar

Both already filter over loaded data in the browser and the server keeps no text for their search boxes (Calendar) or only a copy for other clients (Contacts).

- **G1. No device index for now.** Contacts' in-memory filter is fast for thousands of cards; Calendar searches its loaded window of 36 months.
- **G2. Adapters for both, after Tasks.** Calendar could then search beyond the loaded window; Contacts would match word starts like the rest.

**Advice: G1.** Revisit Calendar when someone asks to search events older than a year. Chat stays out: it has its own retention rules.

## Decided

None yet. Decisions move here, with their date, once the product lead makes them.
