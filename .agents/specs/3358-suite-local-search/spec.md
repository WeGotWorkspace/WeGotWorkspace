Source: #3358 (body-hash: 6744666c)

# Suite search on the device: Drive, Docs, Sheets, Notes and Tasks on the shared search engine

Technical translation of Task #3358 under Epic #3030 (less readable customer content on our servers). The engine this builds on is designed in the Mail search plan, Task #3290 (`.agents/specs/3290-mail-search/` in PR #3291, not yet on `main`), and built by Tasks #3319 (worker and one meaning of "match") and #3320 (local SQLite WASM index).

Decisions this plan starts from (Epic #401, Decisions):

- **2026-12-29:** Mail search keeps no index of message text on our server, in line with #3030. Full-text search runs on the device.
- **2026-12-31:** Phones get the same local index as desktop. A shared device or `off` mode keeps no local index; there, search goes through the server and slow is acceptable.
- **2026-12-31 (asked by the product lead for this plan):** the device search engine is built so other apps can share it later, without landing it for them now. Mail is its first adapter.

This document is a plan. Nothing in it is built yet, and nothing lands for the apps below until the Mail engine has landed.

## Goal

Notes, Docs, Sheets and Tasks answer their search box from a word index on the user's own device, built by the engine Mail search builds: SQLite WASM + FTS5 in OPFS, one leader tab, a worker, streamed results, one meaning of "match". Each app adds an adapter that feeds the engine its items (id, title, path or container, dates, text) from data the device already syncs, plus a text pass for items it does not keep. Drive keeps searching names only for now. When the last app has moved, the server's unified index keeps names and metadata only, and no copy of document text. The server never searches inside documents, also not for a shared device (decided 2026-12-31).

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
- Vault folders (#3031, #3042, #3047): their files are opaque to the server, and #3047 requires that vault content is never stored readable on a device. Neither the device index nor the server fingerprint index includes vault files; names only, if the vault design (#3040) does not hide names. The vault's own plan decides whether and how a vault can be searched.

## Affected packages

- packages/apps: one adapter per app in its offline domain (`lib/offline/<app>/`), wired to the shared engine; the search hooks of `docs-core`, `sheets-core`, `drive-core`, `notes-core`, `tasks-core`; Settings → storage lines per app.
- packages/api: the last chunk only. The indexer stops writing body text, a migration clears it, the snippet goes, `carddav` rows shrink, and the MCP search tools search names and titles only (decision E). No new server search path: the server never reads documents to answer a search (decision D).
- docs: this spec folder; `packages/api/docs/` search section in the last chunk.

## Technical constraints

- **One engine, one database per user per browser.** Each app is an adapter on the engine Mail builds, not a second engine. Requirements to check against the engine when #3320 lands:
  - The index schema has a document kind (app) column or one FTS table per app, so an app can be wiped, rebuilt and counted alone.
  - The query API takes the app (or a list of apps) and returns ids with their app, so per-app boxes work now and one box across apps is a UI change later (decision F).
  - The coverage idea (what is indexed, what is not yet) is per app and per container (Drive root, Team drive, notebook, task list), not only per mail account.
  - One meaning of "match" (`match-cases.json`, #3319) holds for every app: word starts, implicit AND, quoted phrases. Today's substring filters in Notes and Tasks change to word starts; each chunk says so in its PR.
- **Sources of text on the device.** Adapters index from what the offline domains already keep and only fetch what is missing:
  - Docs and text files: the y-indexeddb collab rooms the device keeps for md, markdown, txt (Docs body sync) and for every collab text file Drive syncs (md, txt, csv, ycsv, json and others).
  - Sheets: the cells' text from the ycsv room (Y document), not the raw file.
  - Drive: no adapter for now. Drive searches names only (decided 2026-12-31): on the server online, in the device tree offline, as today. Full text for Drive files is kept as a later option (see Later).
  - Notes and Tasks: the Dexie rows of `notes_notes` and `tasks_items` (JSON `data`).
- **Text pass.** For items the device does not keep (lean mode, files outside the body window), an adapter fetches the text once, indexes it and drops it, through the background sync pacer (Epic #2284), the same way Mail's body-text pass works. Notes reaches every note (decided); Docs and Sheets per decision B. Text per item is capped (today's server cap is 512 KB); words past the cap are not found, and the docs say so.
- **Change feed.** Each adapter indexes on the same events its offline domain already handles (JMAP `/changes`, collab room updates, local edits), so an edit is searchable on the next keystroke on the device that made it, and after the next sync elsewhere.
- **Access.** The device index only ever holds items the user could read when they were synced. Losing access (left Team, revoked share, archived project) must remove rows: the adapter deletes rows when the domain's sync removes the item, and drops a whole container (Team drive, shared folder) when its access ends. Today the server checks access on every query (`whereReadable`); on the device the rows themselves must go.
- **Storage gate (#2642).** The engine's OPFS pool is already covered by Mail chunk #3320 (shared device and `off` keep nothing; per-domain wipe deletes it). Each adapter's rows belong to its app's domain: switching one app to `off`, or a per-domain wipe, deletes only that app's rows. Each app's index size gets a line next to its storage line in Settings.
- **Phones.** The same rules as Mail (decision (d) of #3290): visible-tab, battery- and network-aware pacing, about 50 ms of CPU per batch, resumable.
- **Skipping nothing while an app's index builds.** Until an app's adapter covers a container, its search box still asks what it asks today (server index for Docs and Sheets, `FileNode/query` names for Drive, the loaded-data filter for Notes and Tasks), and shows when the device index is still building. Once an app's text has left the server (decision A), the fallback is names only: the server answers names, and the search box says that searching inside documents needs this device's index, which is still building.
- **File size and hooks.** No counted source file over 800 lines; adapters live in `lib/offline/<app>/` or `lib/search/adapters/`, not in `*-core` hooks.

## Edge cases

- A Team drive with many files shared with 30 members: each member's device indexes it (decision C).
- A file renamed or moved: its row keeps its id and gets the new name and path; Drive search finds it by the new name at once on the device that moved it.
- A file deleted, or a share revoked, while the device was offline: the next sync removes the row; until then the device may show a hit it can no longer open, and opening it fails with the existing "no access" state.
- A ycsv sheet with 100k cells: text is capped like any item.
- A PDF or Office file: found by name only (Drive is names only for now).
- A shared device or `off` mode: no device index and no search in document text on the server (decision D). Notes, Tasks, Contacts and Calendar search what the tab has loaded, bodies included, as today; Drive, Docs and Sheets search names.
- Switching a device from shared to own: the index starts building from empty; until it covers an app, that app searches as on a shared device (decision D). From own to shared: the OPFS pool is deleted with the rest (#3320).
- The device question is still open: treated as shared until answered.
- Two tabs of different apps: one leader holds the pool for all apps; the Docs tab and the Mail tab both query through it.
- A stolen or lost own device: the index, like all offline data, is protected by the device's disk encryption (FileVault, BitLocker, phones encrypted by default) and by the wipe when an account is disabled or removed (#3046). The index stores no readable body (contentless FTS5), but its word list and positions reveal which words a message or document contains. Fingerprints on the device would not help: the key must sit on the same device to search, and the mail bodies, notes and documents the device keeps offline are readable next to it anyway (#3047: "encrypting it in the browser would add little, because the key would live in the same profile"). A real gain needs all offline data encrypted with a key behind an unlock step (a passkey or a PIN); that is one measure for all offline storage, not for the index alone, and is outside this plan. It is planned for vault content only, under the milestone "E2EE vault v1" (#3031, ISMS ACT-85); for ordinary data, disk encryption is the accepted control (#3047).
- An evicted OPFS pool: every app's rows are gone; each app falls back to today's behaviour until the rebuild catches up.

## Open product decisions

None. Every decision for this plan was made by the product lead on 2026-12-31; they are under Decided below with the options that were weighed.

## Decided

Decided by the product lead on 2026-12-31.

### D. Shared device and `off` mode

**The server never searches inside documents, also not on a shared device and not as a fallback.** It does not read files or notes to answer a search. Options "a slow search on the server that stores nothing" and "keep the server's text copy for shared devices" are rejected. What the server still answers is names and metadata, from what stays in the index (decision A). Name and metadata search on the server stays (confirmed by the product lead on 2026-12-31). One exception: when a workspace turns on the server fingerprint index (decision H), searches may use it; this table describes the default, with the index off.

A shared device (and a device whose "is this your own device?" question is still open) puts every app in `off` mode: nothing is written to device storage, no sync pass runs, and each app works from a copy in the tab's memory that is gone when the tab closes or the user signs out. So there is no device index.

| App | On a shared device or in `off` mode |
|-----|-------------------------------------|
| Notes | Names and bodies, as today: the notes the app loads on open, bodies included, filtered in the tab's memory |
| Tasks | Titles, descriptions and categories of the loaded tasks, in memory, as today |
| Contacts | The loaded cards, in memory, as today |
| Calendar | The loaded window (12 months back, 24 ahead), in memory, as today |
| Drive | Names, on the server, as today |
| Docs, Sheets | Names, on the server. Searching inside documents needs a device index, so it is not available here once the server's text copy is gone (decision A) |
| Mail | Unchanged from the Mail plan (#3290): no local index; the provider's own search through our server. Our server reads and stores no message text for it |

The same rule covers an own device without a finished index: the first hours after sign-in while the index builds, a private window or a plain `http://` install (no OPFS), a browser that evicted OPFS, a failed WASM load. There, each app searches as in the table for what its index does not cover yet, and the search box says the index is still building.

### B. Docs and Sheets: search inside documents on own devices, or names only

Drive files are searched by name only for now (decided 2026-12-31). Docs and Sheets files are also Drive files, but their search box searches inside documents today (Docs through the server's text copy; Sheets only for csv). When that copy goes, they need a device index or they become names only.

- **B1. Names only, like Drive.** No adapter. Docs loses the content search it has today on every device.
- **B2. Index the text the device already keeps.** Docs body sync and Drive content sync already put md, txt, csv and ycsv text on an own device (all of it in `full` mode, the last 30 days in `lean`). The adapter indexes that text and fetches nothing extra. In `lean` mode older documents are found by name only.
- **B3. B2 plus a text pass, like Mail.** Documents the device does not keep are fetched once, indexed and dropped, so every document is searchable on an own device. New background traffic per device and per Team member (decision C).

**Decided: B2** (product lead, 2026-12-31). Docs and Sheets search inside the documents an own device already keeps, with no extra traffic. On a shared device they search names. B3 can follow if `lean` users miss older documents.

### Drive: names only for now

Drive files are searched by name, path and tags only, on the server online and in the device tree offline, as today. No Drive adapter and no PDF or Office text extraction now. Full text for Drive files stays a later option (see Later).

### Notes and Mail: bodies are searchable

Searching inside the body is the point of search in Mail and Notes. Mail: the Mail plan (#3290), unchanged. Notes: the device index covers every note's title, body, notebook and tags on an own device (all notes in `full` mode; in `lean` mode the adapter indexes all notes, fetching the bodies it does not keep and dropping them after indexing, as Mail's text pass does). On a shared device, Notes keeps searching bodies in the tab's memory. Notes is the first app chunk.

### H. An opt-in server index for assistants and shared devices

Agents (Claude, ChatGPT and others, connected over MCP) are becoming a main way to use the workspace, and they need fast search inside mail, notes and documents. The device index cannot serve them: they run on the server. Decided: a workspace may turn on a search index on the server, under these conditions.

- **Off by default.** A workspace admin turns it on in the admin Search pane ("Server search index for assistants"). Workspaces that care most about privacy, and often use no assistant, leave it off and keep everything on the device.
- **Fingerprints, not text.** The index holds no readable text: no `body_text`, no frontmatter, no snippets. Each word is stored as a keyed fingerprint (an HMAC of the normalized word with a key of the workspace), so a copy of the database shows no words or sentences. A search turns the query words into fingerprints the same way. Prefix search ("meet" finds "meeting") stores fingerprints of word starts too, which costs space; how many is a design point for the chunk. What a fingerprint index still reveals: which items share a word and how often a fingerprint occurs, not the word.
- **Encrypted at rest.** The database volumes are encrypted and each tenant has its own key, so deleting the key makes the index unreadable for good (#3030 slice `saas-infra#37`, and the per-customer key service of Epic #3195 with `saas-infra#38`, both still open on 2026-12-31). The fingerprint key is derived from that per-customer key, so deleting a customer's key also makes their index unreadable in backups. On our hosting the switch is offered only once both are in place. A self-hosted install can turn it on; the admin page says that disk encryption is then the operator's job.
- **What it covers.** Notes, Docs and Sheets text, contacts, and mail. For mail this is an exception to the decision of 2026-12-29 (no message text on our server), accepted by the product lead under these conditions; it needs its own Task under Epic #401 and does not change the Mail search plan (#3290) for workspaces with the index off.
- **Who uses it.** The assistant's MCP search tools; and the search boxes on a shared device or in `off` mode, which then search inside documents instead of names only. Whether an own, online device uses it too is decision I.
- **Turning it off** deletes every fingerprint row and the index key. Turning it on builds the index with the existing admin rebuild job.
- **Read with care.** The fingerprints still let the running server find which items contain a word; that is the point. The protection is against a leaked disk, backup or database copy, not against someone controlling the running server. The admin page says this in plain words.

The switch is a workspace admin setting only; users do not opt out one by one (product lead, 2026-12-31).

### E. MCP and the AI assistant

The assistant must be able to search inside mail and notes (product lead, 2026-12-31): without that it can do too little. With the server fingerprint index on (decision H), the assistant searches mail, notes and documents through it, fast. The options below are for a workspace that leaves the index off. MCP tools run on the server, without a device, so they cannot use a device index.

- **Mail is already covered.** The MCP mail search tool asks `Email/query`: the server's header and preview index plus the mail provider's own full-text search. A word deep in a body is found by the provider; our server keeps no message text. Nothing changes for Mail.
- **Drive, Docs and Sheets** search names, as their MCP tools already do. The assistant can open a file it found and read it.
- **Notes is the open question.** Notes has no provider. The assistant can already list and read every note the user can see (the notes query tool), so it can see their text; only searching is missing.

Options for Notes:

- **E1. Titles only.** In line with "the server never searches inside documents". The assistant cannot find a note by a word in its body. Too little, by the product lead's own words.
- **E2. An exception for the assistant: the server reads the user's notes when the assistant searches, and keeps nothing.** Notes are small, and the server already does this for tasks (`Task/query` `text` reads the tasks, there is no index). Nothing is stored or logged, so #3030 is not affected: #3030 is about stored copies, not about reading data to answer a request. It does go against the 2026-12-31 rule for this one case, and only when the assistant asks.
- **E3. The assistant runs next to the device index.** An assistant inside the app (in the browser) gets the device index as a tool, and searches notes, mail and documents like the user does. Needs an in-app assistant, which we do not have yet. External assistants (connected over MCP) still need E2.
- **E4. The assistant asks one of the user's devices to search.** Needs a device online and reachable; fragile and complex.

**Decided: E1** (product lead, 2026-12-31), for a workspace with the server fingerprint index off. The assistant searches names and titles only. The notes search tool matches note titles and says plainly in its answer that it did not search inside notes, and that a workspace admin can turn on the server search index (decision H) for that. E3 stays the direction for an assistant inside the app later.

### I. An own device that is online: device index or server index first

Only for a workspace with the server fingerprint index on (decision H). An own device then has two ways to search: its own index, which works offline and costs no request, and the server's index, which is complete at once but costs a request per search. This is a balance between speed of results and the number of server requests (Epic #2284).

- **I1. Device first; the server index only for what the device does not cover.** While the device index builds, for items outside a `lean` window, and for containers not yet covered. A fully covered app sends no search request.
- **I2. Both at once, results merged.** The first results show sooner on a new device; every search costs a request.
- **I3. Server first whenever online.** Simplest; a request per keystroke pause, and offline search depends on the device index anyway.

**Decided: I1** (product lead, 2026-12-31). It is the pattern Mail uses with the provider search (only what the device does not cover), it keeps requests low, and it gives a new device complete results from the start.

### A. What happens to the server index, and when

Today `search_documents` keeps names, paths, metadata and `body_text`, and `search_terms` keeps title, meta and body words. Docs, Sheets, Drive All Files, the dashboard and the MCP notes and contacts tools use it.

- **A1. Drop body text now, for all apps at once.** Fastest for #3030. Docs and Sheets lose content search everywhere until their device index ships.
- **A2. Drop body text per app, in the same release where that app's device search ships; drop the column and the body words in a last chunk.** Nobody with an own device loses content search on the way. On a shared device, and on an own device whose index is still building, the app's content search becomes names only from that release (decision D).
- **A3. Keep body text on the server.** Against #3030 and against decision D.

What stays in every option except A3: names, paths, extension, category, size, dates, owner and Team (the "metadata" that Drive search, Drive All Files, the dashboard, browse mode and name search on shared devices need). Markdown frontmatter in `metadata_json` and the `meta` words built from it are document text and go with the body. Contacts' `carddav` rows keep the display name only; the rest of a card's text (organisation, note, emails, phones, address) goes. `card_search_text` (for `ContactCard/query` `text`, used by CardDAV and JMAP clients) is a separate copy and gets its own decision under #3030, not here.

**Decided: A2** (product lead, 2026-12-31). Write the server's stop-writing switch per source in the first app chunk, so each app chunk only flips its own extensions. Readable body text leaves the index in every workspace; where a workspace turns on the fingerprint index (decision H), body words come back as fingerprints, never as text.

### C. Team-shared content: every member's device indexes it

A Team notebook or task list (and, under B2 or B3, a Team drive's documents) is indexed separately on each member's device. That is the price of keeping no text on the server: N members means N copies on devices.

- **C1. Every member indexes everything they can read.** Simple, complete, works offline. Costs device space per member, and traffic per member under B3.
- **C2. Text only for containers the member opened in the last N days or pinned.** Less traffic. Content search misses Team items the member never opened, which is often the point of searching.
- **C3. A shared server index only for Team content.** Against #3030 and against decision D.

**Decided: C1** (product lead, 2026-12-31). Under B2 it adds no traffic: the device already syncs what it indexes.

### F. One search box across apps, or per-app search first

- **F1. Per-app search first; one engine and one database underneath.** Each app's box searches its own rows. A box across apps later is a UI change on the same index.
- **F2. One box across apps from the start.** Needs a shared results UI, routing into each app, and every app's adapter before it is useful.

**Decided: F1** (product lead, 2026-12-31). Today there is no box across apps (no command palette or global search in the apps), and Mail search ships per app. Revisit a box across apps once Notes and Docs have moved.

### G. Contacts and Calendar

Both already filter over loaded data in the browser and the server keeps no text for their search boxes (Calendar) or only a copy for other clients (Contacts).

- **G1. No device index for now.** Contacts' in-memory filter is fast for thousands of cards; Calendar searches its loaded window of 36 months.
- **G2. Adapters for both, after Tasks.** Calendar could then search beyond the loaded window; Contacts would match word starts like the rest.

**Decided: G1 for now** (product lead, 2026-12-31). Contacts and Calendar must follow later: they get adapters on the same engine after Tasks (see Later). Chat stays out: it has its own retention rules.

## Later

- **Contacts and Calendar adapters.** Both move onto the device engine after Tasks, so they match word starts like the other apps and Calendar can search beyond its loaded window (decision G). Each gets its own chunk and Task when planned.
- **Full text for Drive files on the device.** Text files (md, txt, csv, ycsv) from what Drive content sync keeps, and PDF and Office text extracted on the device (`mammoth` and `exceljs` already ship for import; PDF needs `pdf.js`, a lazy bundle). Large shared folders and Team drives then follow decision C. Kept as an option, not planned.

## Removed since previous revision

- **A**, **C**, **F** and **G** moved from Open product decisions to Decided (A2, C1, F1, G1 with Contacts and Calendar later).

- **E. MCP and the AI assistant** and **I. An own device that is online: device index or server index first** moved from Open product decisions to Decided (E1, I1).

- **B. Docs and Sheets: search inside documents on own devices, or names only** moved from Open product decisions to Decided (B2).

- **B. How far each app's device index reaches, and what Drive does with PDF and Office files** → renamed **B. Docs and Sheets: search inside documents on own devices, or names only**. Drive is decided (names only); PDF and Office moved to Later; Notes' reach is decided under Notes and Mail.
- **D. Shared device and `off` mode** moved from Open product decisions to Decided. Its options D1 to D4, the sub-questions for D2 and the advice for D2 are dropped: the product lead rejected any search inside documents on the server.
