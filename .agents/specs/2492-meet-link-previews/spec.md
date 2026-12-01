Source: #2492 (body-hash: e8aebeb0)

# Rich previews for outside links in Meet chat

Technical translation of #2492. The acceptance criteria live in the issue; this file names the contract, the boundaries and the edge cases.

## Goal

When a sender pastes an outside `http`/`https` link into the Meet chat composer, the API fetches the page once through an SSRF-safe fetcher. It extracts plain-text metadata, downloads the `og:image` to our own data disk, and returns a short-lived, server-issued preview. The sender can drop the card before sending. On send, the server embeds the issued snapshot into the message (`X-WGW-PREVIEWS`). Readers then get title, description, site name and an image served from our own origin, so no reader's browser ever contacts the outside site.

## Non-goals

- Previews for links that were typed rather than pasted, or added by editing a message.
- Previews in Tasks, Docs or other comment threads. The endpoint is named `/link-previews`, not `/chat/...`, so threads can adopt it later.
- Re-encoding images: GD is not in our Docker images (`docker/apache/Dockerfile` installs no `gd`) and is missing on many shared hosts.
- oEmbed, iframes, video or audio players.
- Previews in guest ephemeral room chat.
- A per-user on/off setting. v1 has only the admin switch.
- Changing internal Docs/Drive previews. They keep resolving client-side with ACL checks.

## Affected packages

- `packages/api`: OpenAPI, link-preview service (fetch, parse, image store), two endpoints, message create/edit/present changes, journal converter, admin setting, rate limiter, prune command, tests.
- `packages/apps`: wire mapper, composer paste hook, composer preview card, external card image, offline store pass-through, stories, tests.
- `.agents/specs/701-meet-chat-backend/spec.md`: remove the "External link-unfurl service" non-goal and point to this spec.

## Technical constraints

### Contract

- `POST /link-previews` takes `{ url: string }`.
  - **200:** `{ id, url, title, description?, siteName?, image?: { id, width, height }, icon?: { id } }`. `id` is an opaque ULID, valid for one hour for this user only.
  - **422 `no_preview`:** the page is unsafe, unreachable, not HTML, token-like, or has no title.
  - **404:** the admin turned outside previews off.
  - **429:** the per-user limit was hit.
- `GET /link-previews/images/{imageId}` returns the stored bytes to any signed-in user.
  - `imageId` is the hex SHA-256 of the bytes. The route only accepts `^[0-9a-f]{64}$`, and the id is looked up in `link_preview_images` before any disk path is built, so a raw route parameter never reaches `Storage`.
  - Headers: `Content-Type` (the type found by checking the bytes), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, max-age=31536000, immutable`.
  - **404** when the image was pruned.
- Message create takes optional `previewIds: string[]` (max 3). Unknown, expired or foreign ids, more than 3 ids, or a value of the wrong type are dropped silently, never a 400. The message is still created.
- A preview's `url` is the URL as pasted, never the final URL after redirects, so shortened and redirected links keep their card.
- **Body match:** the server extracts URLs from the body with the same rules as the client tokenizer, one shared fixture of test cases for both. It keeps a preview only when its normalized `url` equals one of them. Normalization means: lowercase scheme and host, drop the default port, drop the fragment. No substring match, so a preview for `https://a.com` does not match a body that only has `https://a.com/other`.
- `WgwChatMessage` gains `previews: WgwLinkPreview[]`. It is always present and empty when there are no previews. The same shape appears on list, get, the changes feed and JMAP `ChatMessage/get`.

### Storage

- **Snapshot:** stored on the VJOURNAL as `X-WGW-PREVIEWS`, a JSON array next to `X-WGW-MENTIONS`, written by `ChatMessageJournalConverter`. No new table for messages.
- **Issued previews:** kept in the Laravel cache under the key `link-preview:issued:{username}:{id}` with a one-hour TTL. `username` is the principal key every chat repository method already takes; the API has no rename path.
- **Fetch results:** cached per normalized URL under `link-preview:url:{sha256}`.
  - 6 hours for a preview, and for a permanent miss: unsafe, not HTML, no title, or token-like.
  - 5 minutes for a temporary failure: timeout, connection error, 429 or 5xx. A site that is briefly down or rate-limiting us gets a card again soon.
  - 404, 410 and every other 4xx answer count as permanent misses (6 hours).
- **Images:** stored on the `wgw_data` disk as `link-preview-images/{sha256[0..2]}/{sha256}`. A row in a small `link_preview_images` table (`id` = sha256, `bytes`, `mime`, `width`, `height`, `last_used_at`) drives pruning.
- **Pruning:** `last_used_at` is set when the image is stored and bumped when a sent message embeds it. So an image fetched on paste but never sent ages out like any other.
  - A daily `wgw:link-previews:prune` command deletes images unused for 180 days.
  - **The 1 GB cap is enforced on every write.** Before `LinkPreviewImageStore` writes, it reads `SUM(bytes)` from `link_preview_images` (the table, never memory). When the new image would go over 1 GB, it evicts right then until the image fits: first images no sent message embeds (`embedded_at` is null), then the oldest `last_used_at` among embedded ones. The check, eviction and write run under one cache lock (`link-preview-images:write`); when the lock is busy for 3 s, the image is skipped. So concurrent writes cannot overshoot the cap, and a flood of unsent pastes cannot push out images that messages use. A daily cap alone would let one member write many GB a day, using a page that serves a different `og:image` each time, and fill the disk that also holds Drive and Notes files.
  - When eviction cannot make room (a single image larger than the cap, or the write fails), the image is skipped and the preview keeps its text.
  - A message whose image was pruned keeps its text card.

### Fetch rules

These reuse `SsrfSafeIcsFetcher`'s guards, extracted into a shared `SsrfSafeHttpFetcher` under `App\Support\Net`.

- Only `http` and `https`, only ports 80 and 443, and no URL user info.
- **Never our own instance.** Refuse the host of `SettingKeys::BASE_URI`, the `APP_URL` host and the current request host. Compare hosts with the same normalization as the body match: lowercase, default port dropped, trailing dot removed, IDN converted to punycode. So `Example.com:443` and `example.com.` are caught. Check this on the first hop and on every redirect. An IP literal of our own public address (`https://203.0.113.5/...`) passes this check and `PublicIp::isPublic`. That was considered and accepted: like any foreign domain pointed at our IP, it reaches only what an outside visitor could reach. There is deliberately no IP-overlap rule. On shared hosting or behind a CDN, our IPs also serve unrelated sites, and blocking those IPs would drop cards for real outside links. `PublicIp::isPublic` alone lets our own host through on a public-IP deployment, so a pasted Drive or Docs share link would otherwise be fetched and its title stored in chat.
- Every resolved IP must pass `PublicIp::isPublic`. Connect through `CURLOPT_RESOLVE` to an IP that was checked. `PublicIp` also refuses IPv6 forms that embed IPv4 (NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, IPv4-compatible `::/96`, IPv4-translated `::ffff:0:0:0/96`, Teredo `2001::/32`, 6to4 `2002::/16`, site-local `fec0::/10`); IPv4-mapped addresses are judged by the IPv4 inside.
- At most 3 redirects; every hop is checked again.
- No proxy, no cookies, no `Authorization` header.
- User agent `WeGotWorkspace-LinkPreview/1`. The page fetch sends `Accept: text/html,application/xhtml+xml`. The image and icon fetches send `Accept: image/png,image/jpeg,image/webp,image/gif,image/x-icon;q=0.9`.
- Connect timeout 3 s, total timeout 6 s per request, and **one 10 s budget per preview** shared by the page, its redirects, the image and the icon. Each request's timeouts are capped at the time left, and no request starts with less than 1 s left. When the budget runs out after the page loaded, the preview keeps its text without image or icon; during the page fetch, it is a temporary miss. A DNS lookup already in flight cannot be interrupted, so one slow lookup can overrun the budget, but no request starts after it.
- HTML stops after 512 KB through a `CappedSinkStream`. Images stop after 2 MB.
- **Token-like query keys:** checked on the pasted URL, on every redirect hop (before DNS and before any request), and on the image and icon URLs. A URL is not fetched when any query key, compared case-insensitively, either:
  - contains `token`, `sig`, `key`, `auth`, `password`, `secret` or `session`. This catches `access_token`, `id_token`, `api_key`, `apikey` and `X-Amz-Signature`.
  - equals `code`, `otp`, `state`, `reset`, `invite` or `magic`. These are exact matches because they are short words that appear inside harmless keys.
  - Common harmless keys are exempt and still fetched: `author`, `authors`, `design`, `designer`, `keyword`, `keywords`, `signup`.
  - Other over-matching is accepted: a rare harmless key loses its card, never its safety.
  - The same rule applies to the `og:image` and icon URLs. An image URL with a token-like key is not fetched; the preview keeps its text.
- **Known limit:** one-time links that carry the token in the path can still be spent by the fetch on paste. Examples are some magic-login, password-reset and invite links. The fetch is a single `GET` with no cookies, which most such flows need in order to complete, but some do not.

### Parsing

- **Charset first.** Take it from the `Content-Type` header. Else take it from `<meta charset>` or `http-equiv=Content-Type` in the first 1024 bytes. Else use UTF-8. Convert to UTF-8 with `mb_convert_encoding` before parsing, and prefix `<?xml encoding="UTF-8">` so `DOMDocument` does not fall back to ISO-8859-1. Drop unknown charsets and treat the page as UTF-8.
- Use `DOMDocument::loadHTML` with `LIBXML_NONET | LIBXML_NOERROR` on the head, up to `</head>` or the byte cap.
- Order of preference:
  - title: `og:title`, then `twitter:title`, then `<title>`
  - description: `og:description`, then `meta[name=description]`
  - site name: `og:site_name`, then the host
  - image: `og:image`, then `og:image:secure_url`, then `twitter:image`, resolved against the final URL
- Text is decoded from entities, has control and bidi-override characters removed, has whitespace collapsed, and is cut to 200 / 300 / 80 characters on a grapheme boundary.
- `ext-intl` is optional: without it, the grapheme cut falls back to `mb_*` functions, and a host that needs punycode is refused instead of fetched.

### Image rules

- An image is accepted only when the magic bytes say PNG, JPEG, WebP or GIF and `getimagesizefromstring` agrees.
- Each side must be 32–4096 px.
- SVG is never accepted, and neither is anything else.
- An image that fails a check drops only the image. The preview keeps its text.

### Icon rules

- **Source:** `<link rel="icon">`, `shortcut icon` or `apple-touch-icon`, taking the first that passes the checks. Otherwise `/favicon.ico` on the final host. That is one extra outside request per uncached URL, through the same guarded fetcher.
- **Accepted:** ICO, PNG, WebP, JPEG or GIF by magic bytes, with `getimagesizefromstring` agreeing. Max 100 KB, 16–256 px per side, never SVG.
- **Storage:** the same content-addressed store and table as preview images, with the same pruning, served by the same `GET /link-previews/images/{imageId}`.
- **No icon:** the UI shows a neutral link glyph.

### Client

- A paste handler in the shared chat composer (`packages/apps/src/chat-ui`) finds the first pasted `http`/`https` URL that is not an internal link and calls the endpoint.
- The card shows in the composer with a remove button. Up to 3 cards are allowed.
- The composer sends `previewIds` with the message.
- When offline, on an error or on a 404, it sends without a preview and shows no error.
- When a preview is still loading at Send, the message goes without it. Send never waits for a preview.

### UI

The direction comes from Wouter's mockups (2026-12-01). It is built only from existing components.

- **Composer card:** the existing `ChatLinkPreview` gets an external layout:
  - the domain on the first line (no site icon in the card; Wouter, 2026-12-01), then the title, then a one-line description with an ellipsis;
  - the thumbnail on the right;
  - a light fill, no border;
  - a remove button using `DialogCloseButton` (ghost, `xs`) in its own column at the top right, clear of the thumbnail.
- **Inline link in a sent message:** a link that has a preview renders inline as the site icon on a light background tile (no ring) and the title, which is the link. Its text keeps the normal link colour; only the underline is thin and faint, brighter on hover and focus. There is no domain inline (Wouter, 2026-12-01).
  - It is rendered in the message markdown renderer, at the same place mentions are highlighted.
  - The shared `Tooltip` shows the full URL with ↗, on hover and on keyboard focus.
  - The outside site chooses the title. So the card under the message always shows the real domain, never `og:site_name`; a site titled "PayPal – log in" shows its own domain there.
- **Card under the message:** the same card as in the composer, without the remove button, below the message body. It has a light fill and no border. The image comes from our own origin.
- **Fallback:** a link without a preview, or after its preview was dropped, stays a plain URL. A pruned image or icon falls back to text, or to the link glyph.

### Admin setting

`SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED` (`link_previews_external_enabled`), boolean, default `true`, shown in Admin → Settings next to the other Meet options (autosave). When it is `false`, the endpoint answers 404 and the composer stops asking. Previews already stored on messages keep showing, and `GET /link-previews/images/{imageId}` keeps serving their images. The switch only stops new outside fetches.

### Rate limit

A `link-previews` budget allows 10 requests a minute per user, on top of the general `wgw-api` bucket. It follows the search pattern: a `consumeLinkPreview()` helper in `WgwApiRateLimiters` calls `RateLimiter::tooManyAttempts()` and `RateLimiter::hit()` from the service. It is not `throttle:` route middleware, because that named middleware fails at runtime. Cached URLs still count, which keeps this endpoint from becoming a cheap crawler.

## Edge cases

- **The same URL is pasted twice in one message:** one preview.
- **A page has no title:** 422 `no_preview`, and the composer shows nothing.
- **A redirect goes to a private IP:** the fetch is refused, giving 422. A test covers this.
- **DNS rebinding:** the IP is pinned per hop, so a second lookup is never used.
- **A forged preview:** a client posts its own `previewIds`, or another user's. The server looks up ids only under `issued:{username}`, so a foreign or made-up id is dropped.
- **An edit removes a URL:** that URL's preview is removed. When the edit keeps the URL, the snapshot stays unchanged and is not fetched again.
- **A message is deleted:** `previews: []`, matching how `mentions` is cleared today.
- **An image was pruned:** the card renders without an image. The client treats a 404 on the image as no image.
- **An old client:** it ignores `previews` on the wire. A new client against an old server sees no `previews` key and treats it as `[]`.
- **An outside site is slow:** the 6 s cap keeps the request short, and the composer never blocks Send on it.
- **The data disk is full or the write fails:** the preview is returned without an image.
- **An offline message is sent after its preview id expired:** a pending message keeps its `previewIds`. If it reaches the server more than one hour after the paste, the ids are gone and the message lands without its card, silently. This is accepted for v1; the composer card is local-only and is not shown as sent.
- **The paste is a link to our own instance, on a public IP:** the server refuses it. The client already resolves internal links itself.
- **Cache timing reveals use:** fetch results and images are shared across users, so how fast a create answers shows whether someone on this server recently previewed that URL. This is accepted; the cache keys are never shown to users.
- **Image names reveal use:** any signed-in user can request an image by its SHA-256. Someone who knows an image's bytes can learn that it was previewed on this instance. This is accepted: an instance is one organization, and the images are public web content.
- **Forged `X-WGW-PREVIEWS` through another protocol:** not possible. Chat collections answer 404 on DAV, and JMAP has only `ChatMessage/get` and `/query`, with no `set`.
