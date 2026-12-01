# Rich previews for outside links in Meet chat

Derived from [spec.md](./spec.md). Three build chunks and one verify chunk.

## Goal

When someone pastes an outside link in Meet chat, the server fetches the page once, safely. It keeps plain text and a locally stored copy of the image, and embeds a server-issued snapshot in the message. Readers never contact the outside site. Details are in [spec.md](./spec.md).

## Budget

**Draws from:**

- The traffic budget: at most one extra API request per paste, rate-limited to 10 a minute per user.
- The `wgw_data` disk: at most 1 GB of cached images, enforced on every write.

**Displaces:** nothing. The composer does no extra work when nobody pastes a link.

## Non-goals

- The same list as [spec.md](./spec.md#non-goals): no typed or edited links, no other comment threads, no image re-encoding, no embeds, no guest previews, no per-user setting.

## What exists

- Chat already renders preview cards. Internal Docs and Drive links get a thumbnail; external links get text only. `path: packages/apps/src/chat-ui/src/chat-link-preview.tsx:49`
- The preview model already has `url`, `kind: "external"`, `title`, `description` and `siteName`, but no image. `path: packages/apps/src/lib/models/chat-types.ts:24`
- The live wire mapper always returns `previews: []`. `path: packages/apps/src/lib/api/wgw/meet-chat.ts:154`
- The #701 spec lists the outside unfurl as a non-goal. `path: .agents/specs/701-meet-chat-backend/spec.md:80`
- Message create already normalizes extra metadata (mentions) and writes it to the journal. `path: packages/api/app/Services/Chat/ChatMessageRepository.php:187`
- Mentions are stored as `X-WGW-MENTIONS` JSON on the VJOURNAL; previews will follow the same pattern. `path: packages/api/app/Services/Chat/Conversion/ChatMessageJournalConverter.php:29`
- An SSRF-safe fetcher already does the public-IP check, DNS pin, redirect re-check and capped sink. `path: packages/api/app/Services/Calendars/SsrfSafeIcsFetcher.php:99` and `path: packages/api/app/Services/Calendars/SsrfSafeIcsFetcher.php:170`
- The public-IP check is shared. `path: packages/api/app/Support/Net/PublicIp.php:9`
- The data disk exists. `path: packages/api/config/filesystems.php:19`
- Docker images do not install GD. `path: docker/apache/Dockerfile:16`
- Admin settings keys live in one class. `path: packages/api/app/Services/Settings/SettingKeys.php:9`
- A shared tooltip and a dialog close button exist. `path: packages/apps/src/ui/tooltip.tsx:42` and `path: packages/apps/src/ui/dialog-close-button.tsx:13`
- The message body goes through a markdown pass that already highlights mentions; the inline link hooks in there. `path: packages/apps/src/chat-ui/src/chat-message.tsx:80`
- Named API rate limiters live in one class. A named `throttle:` middleware for a second budget fails at runtime, so search calls `RateLimiter::hit()` from its service. `path: packages/api/app/Http/RateLimiting/WgwApiRateLimiters.php:22`
- Chat collections answer 404 on DAV, so `X-WGW-PREVIEWS` can only be written through the REST API. `path: packages/api/app/Dav/Server/WgwCalendarBackend.php:40`
- The instance base URI is a stored setting. `path: packages/api/app/Services/Settings/SettingKeys.php:11`

## Considered

- **Fetch in the reader's browser.** Rejected: CORS blocks it, and every reader would leak their IP to the outside site.
- **Fetch in the sender's browser through a proxy.** Rejected: it needs the same server fetch anyway, and the client could forge a card.
- **Fetch when the message is sent instead of on paste.** Rejected: the sender could not see or remove the card first.
- **Hotlink `og:image`.** Rejected: it works as a tracking pixel. The user decided on 2026-11-30 to download images.
- **Hotlink favicons.** Rejected for the same reason: icons go through the same image store.
- **Inline link only, no card under the message.** Rejected: on 2026-12-01 the user chose the inline link plus the card under the message.
- **Inline link with icon, title and a visible domain.** Built first, then dropped on 2026-12-01 at Wouter's call: inline is icon and title only. The domain stays in the card under the message (which every previewed link has) and in the URL tooltip.
- **The site icon in the card's domain line as well.** Built, then dropped on 2026-12-01 at Wouter's call: the icon already sits on the inline link, so the card shows the domain as text only.
- **A remove button laid over the thumbnail, like the composer's image tray.** Rejected after review in Storybook: on a card it reads as a stain. `DialogCloseButton` has its own column instead.
- **Re-encode images with GD.** Rejected for v1: GD is missing in Docker and on many shared hosts. Checking magic bytes, serving with `nosniff` and a sandboxing CSP, and never accepting SVG covers the parser-confusion risk.
- **A separate table for previews per message.** Rejected: `X-WGW-PREVIEWS` next to `X-WGW-MENTIONS` keeps one source of truth, and JMAP `ChatMessage/get` reads it for free. Chat is not on DAV and JMAP has no `set`, so the REST create path is the only writer.
- **Match the preview URL to the body by substring.** Rejected after review: `https://a.com` would match `https://a.com/other`. Chosen: the URL as pasted, compared normalized against URLs extracted with the client's rules.
- **Store the final URL after redirects.** Rejected after review: shortened and redirected links would fail the body match and lose their card.
- **One 6-hour cache for every miss.** Rejected after review: a site that is down for a minute would get no card for 6 hours. Temporary failures are cached for 5 minutes.
- **Refuse every host that shares an IP with us.** Rejected after the second review: on shared hosting and behind a CDN, our IPs front unrelated sites, so popular links would lose their card. The host check stays.
- **Exact match on token-like query keys.** Rejected after the second review: it let `access_token`, `api_key` and `X-Amz-Signature` through. Long markers match as substrings; short words stay exact.
- **`throttle:link-previews` middleware.** Rejected: the limiter class documents that a named second budget fails at runtime. This follows the search pattern.
- **Trust previews sent by the client.** Rejected: only server-issued ids are accepted.
- **Reuse `SsrfSafeIcsFetcher` as it is.** Rejected: its errors and size cap are ICS-specific. Chosen: move the guards into a shared `SsrfSafeHttpFetcher` and keep the ICS fetcher as a thin wrapper.

## Affected packages

- packages/api
- packages/apps
- .agents/specs/701-meet-chat-backend

## Dependencies

1. Chunk A lands first. It owns the OpenAPI contract for both endpoints and the `previews` / `previewIds` message fields.
2. Chunks B and C start after A is merged and run in parallel.
3. Chunk V runs after B and C.

## Open decisions

None — every choice for this work is made. The user chose to download images (2026-11-30). The admin switch defaults to on.

## Invariants

- **Chat messages without previews keep the same round trip.** A wrong change drops or rejects messages that carry no `previewIds`. Proof: `path: packages/api/tests/Feature/Chat/ChatMessagesTest.php` assertion `test_send_and_list_round_trip`.
- **Create validation stays the same for existing fields.** A wrong change makes `previewIds` errors fail the whole message. Proof: `path: packages/api/tests/Feature/Chat/ChatMessagesTest.php` assertion `test_create_validation_matrix`.
- **Every mutation still reaches the changes feed.** A wrong change leaves edits that only touch previews out of the feed. Proof: `path: packages/api/tests/Feature/Chat/ChatMessagesTest.php` assertion `test_every_mutation_surfaces_in_the_changes_feed`.
- **The ICS subscribe fetch still refuses private hosts after the guards move.** A wrong change reopens SSRF on calendar subscriptions. Proof: `path: packages/api/tests/Unit/Calendars/SsrfSafeIcsFetcherTest.php` assertion `test_rejects_private_loopback_and_metadata_hosts`.
- **The DNS pin survives the move.** A wrong change lets a second lookup rebind to a private IP. Proof: `path: packages/api/tests/Unit/Calendars/SsrfSafeIcsFetcherTest.php` assertion `test_pins_http_client_to_first_validated_ip_and_does_not_resolve_again`.
- **The composer still sends when the preview request fails or never starts.** A wrong change blocks Send on a slow outside site. Proof: `path: packages/apps/src/chat-ui/src/chat-composer.test.tsx` assertion `still sends from the Send button`.
- **After chunk A, main still works without B and C.** The endpoints exist and messages are unchanged. Proof: `cmd: pnpm test:api-done-gate`.
- **After chunk B, old clients keep working.** Clients that ignore `previews` keep working. Proof: `cmd: pnpm test:apps-done-gate`.

## Chunks

### Chunk A: Fetch service and endpoints

- **id:** `chunk-a-link-preview-api`
- **Skill:** api, security
- **Inputs:**
  - The guards to extract. `path: packages/api/app/Services/Calendars/SsrfSafeIcsFetcher.php:170`
  - The public-IP helper. `path: packages/api/app/Support/Net/PublicIp.php:9`
  - The limiter class. `path: packages/api/app/Http/RateLimiting/WgwApiRateLimiters.php:32`
  - The setting keys. `path: packages/api/app/Services/Settings/SettingKeys.php:9`
- **Done when:**
  - OpenAPI has `POST /link-previews` and `GET /link-previews/images/{imageId}`, and `WgwChatMessage.previews` / `previewIds`.
  - `SsrfSafeHttpFetcher` is extracted, and the ICS fetcher uses it.
  - The link-preview fetch refuses our own instance's hosts (`BASE_URI`, `APP_URL`, request host) on every hop, compared after URL normalization (lowercase, default port, trailing dot, punycode), with no IP-overlap rule.
  - `LinkPreviewService` covers fetch, parse, token skip, URL cache and issued cache.
  - The service also fetches the site icon (link rel icon, else `/favicon.ico`) with the icon rules in the spec.
  - `LinkPreviewImageStore` checks magic bytes and size and writes to the data disk and the `link_preview_images` table. Before each write, under a cache lock, it reads `SUM(bytes)` from the table and evicts images no message embeds first, then the oldest `last_used_at`, until the new one fits under 1 GB.
  - The image route only accepts a 64-character lowercase hex id and looks it up in the table before building a path.
  - The image endpoint sends the spec headers.
  - `consumeLinkPreview()` in `WgwApiRateLimiters` allows 10 a minute, called from the service like search.
  - The URL cache keeps previews and permanent misses for 6 hours and temporary failures (timeout, connection error, 429, 5xx) for 5 minutes; other 4xx answers are permanent misses.
  - The parser detects the charset (header, then meta, then UTF-8) and converts before `DOMDocument`.
  - `SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED` exists and the endpoint answers 404 when it is off.
  - `wgw:link-previews:prune` handles the 180-day rule and is scheduled daily.
  - Unit tests cover: private, loopback, link-local, metadata, IPv4-mapped IPv6, port 8080, user info, a redirect to a private IP, more than 3 redirects, non-HTML, more than 512 KB, token query keys, SVG and fake-PNG bytes, an image that is too large or too small, stripping control and bidi characters, our own host, a redirect to our own host, an outside host on the same CDN-style IP as us that still gets a card, token keys `access_token` / `id_token` / `api_key` / `apikey` / `X-Amz-Signature` / `state`, a harmless key like `page` that is still fetched, the exempt keys `author` and `design` that are still fetched, our own host written as `Example.com:443` and `example.com.`, a UTF-8 page that declares its charset only in the header, an ISO-8859-1 page with a meta charset, the 5-minute TTL after a 503 and a 429, the 6-hour TTL after a 404, an image that would push the store over the cap evicts the oldest image first, an image larger than the whole cap is not written and the preview keeps its text, a non-hex image id answers 404 without touching the disk, an `og:image` URL with a token-like key is not fetched, a redirect to a token-like URL is refused before that hop, the 10 s budget skips image and icon but keeps the text, each IPv6 form that embeds IPv4 is refused, and unembedded images are evicted before embedded ones.
  - The #701 spec non-goal line is replaced with a pointer to this spec.
- **Verify with:** `cmd: pnpm test:api-done-gate` (locally `php packages/api/scripts/done-gate.php` when the 900 s timeout hits)
- **Parallel with:** none

### Chunk B: Previews on messages

- **id:** `chunk-b-message-previews`
- **Skill:** api
- **Inputs:**
  - The create path. `path: packages/api/app/Services/Chat/ChatMessageRepository.php:158`
  - The journal converter properties. `path: packages/api/app/Services/Chat/Conversion/ChatMessageJournalConverter.php:29`
- **Done when:**
  - Create accepts `previewIds` (max 3) and resolves them only from the sender's issued cache.
  - It extracts URLs from the body with the same rules as the client (shared test fixture), keeps only the previews whose normalized pasted `url` matches one exactly, and writes `X-WGW-PREVIEWS`.
  - Each embedded image's `last_used_at` is bumped.
  - Edit keeps only the previews whose URL is still in the body.
  - Delete clears the previews.
  - `previews` appears on list, get, the changes feed and JMAP `ChatMessage/get`.
  - Feature tests cover: a forged id, another user's id, an expired id, a URL not in the body, a prefix-only match (`https://a.com` against `https://a.com/other`), a redirected link that keeps its card, more than 3 ids, an edit that removes the URL, delete, and the JMAP shape.
- **Verify with:** `cmd: pnpm test:api-done-gate`
- **Parallel with:** `chunk-c-composer-previews`

### Chunk C: Composer and card

- **id:** `chunk-c-composer-previews`
- **Skill:** apps-ui, storybook
- **Inputs:**
  - The card. `path: packages/apps/src/chat-ui/src/chat-link-preview.tsx:49`
  - The model. `path: packages/apps/src/lib/models/chat-types.ts:24`
  - The wire mapper. `path: packages/apps/src/lib/api/wgw/meet-chat.ts:154`
- **Done when:**
  - `ChatLinkPreview` has `image?: { id, width, height }` and `id?`.
  - The wire mapper maps `previews` and keeps internal previews resolved client-side.
  - The composer paste hook in `chat-ui` asks for the first outside URL, shows up to 3 removable cards, and sends `previewIds`.
  - When offline, on an error, on a 404, or while the preview is still loading at Send, the message sends without it.
  - The client URL tokenizer reads the same test fixture as the server's.
  - The external `ChatLinkPreview` layout has the domain (no icon), title, a one-line description, the thumbnail on the right, and `DialogCloseButton` in the composer.
  - The card shows the image from `/link-previews/images/{id}` with width and height set, and falls back to text only on an image error.
  - In sent messages, a previewed link renders inline as icon and title, through the markdown pass next to mentions, with a `Tooltip` showing the full URL on hover and focus. The card renders under the message body.
  - The offline store keeps `previews` on pending messages.
  - Mock-tier stories exist for: the composer card; a sent message with the inline link and card; the card without an image; no icon; a phishing-style title next to its real domain; and a long title cut off with an ellipsis.
  - Vitest covers the paste hook, the offline skip and failure skip, and the mapper.
- **Verify with:** `cmd: pnpm test:apps-done-gate`. Wouter reviews the UI before merge.
- **Parallel with:** `chunk-b-message-previews`

### Chunk V: Cross-chunk verify

- **id:** `chunk-v-verify`
- **Skill:** testing
- **Inputs:**
  - The verifier prompt. `path: .agents/skills/developer/multitask-verifier.md`
- **Done when:**
  - The verifier returns `PASS` or `PASS_WITH_NITS`.
  - An own browser e2e on the local stack confirms all of these:
    - pasting a public link shows a card;
    - sending it makes it appear for a second user;
    - the reader tab's network log has no request to the outside host;
    - a link to a private IP gives no card;
    - with the admin switch off, no request is made.
  - A committed live Playwright spec covers the paste, send and second-reader flow, and the offline case (paste, wait for the card, go offline, send, go back online, the message shows with its card), because B and C change the offline store and what a second user sees.
- **Verify with:** the [done-checklist](../../skills/developer/done-checklist.md)
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI → failing unit tests for the fetcher, parser and image store → implement → `composer done-gate`.
- [ ] API: feature tests for issued-id resolution, edit and delete, the changes feed and JMAP.
- [ ] UI: mock-tier Storybook for the composer card and the external card with an image → Vitest for the paste hook and mapper.
- [ ] E2E: two browser tabs as two users; check the reader's network log for zero outside requests.

## Doc updates (only if user wants)

- Admin docs: one line on the outside link preview switch and what the server fetches.
