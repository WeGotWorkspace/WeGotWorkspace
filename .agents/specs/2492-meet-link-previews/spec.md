Source: #2492 (body-hash: 778b40d9)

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
  - **200:** `{ id, url, title, description?, siteName?, image?: { id, width, height } }`. `id` is an opaque ULID, valid for one hour for this user only.
  - **422 `no_preview`:** the page is unsafe, unreachable, not HTML, token-like, or has no title.
  - **404:** the admin turned outside previews off.
  - **429:** the per-user limit was hit.
- `GET /link-previews/images/{imageId}` returns the stored bytes to any signed-in user.
  - `imageId` is the hex SHA-256 of the bytes.
  - Headers: `Content-Type` (the type found by checking the bytes), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, max-age=31536000, immutable`.
  - **404** when the image was pruned.
- Message create takes optional `previewIds: string[]` (max 3). Unknown, expired or foreign ids are dropped silently, as is any preview whose `url` is not a substring of the body. The message is still created.
- `WgwChatMessage` gains `previews: WgwLinkPreview[]`. It is always present and empty when there are no previews. The same shape appears on list, get, the changes feed and JMAP `ChatMessage/get`.

### Storage

- **Snapshot:** stored on the VJOURNAL as `X-WGW-PREVIEWS`, a JSON array next to `X-WGW-MENTIONS`, written by `ChatMessageJournalConverter`. No new table for messages.
- **Issued previews:** kept in the Laravel cache under the key `link-preview:issued:{username}:{id}` with a one-hour TTL.
- **Fetch results:** cached per normalized URL under `link-preview:url:{sha256}` for six hours. This includes negative results, so a bad URL is not retried on every paste.
- **Images:** stored on the `wgw_data` disk as `link-preview-images/{sha256[0..2]}/{sha256}`. A row in a small `link_preview_images` table (`id` = sha256, `bytes`, `mime`, `width`, `height`, `last_used_at`) drives pruning.

### Fetch rules

These reuse `SsrfSafeIcsFetcher`'s guards, extracted into a shared `SsrfSafeHttpFetcher` under `App\Support\Net`.

- Only `http` and `https`, only ports 80 and 443, and no URL user info.
- Every resolved IP must pass `PublicIp::isPublic`. Connect through `CURLOPT_RESOLVE` to an IP that was checked.
- At most 3 redirects; every hop is checked again.
- No proxy, no cookies, no `Authorization` header.
- User agent `WeGotWorkspace-LinkPreview/1` with `Accept: text/html,application/xhtml+xml`.
- Connect timeout 3 s, total timeout 6 s.
- HTML stops after 512 KB through a `CappedSinkStream`. Images stop after 2 MB.
- Token-like query keys are not fetched (list in #2492, compared case-insensitively).

### Parsing

- Use `DOMDocument::loadHTML` with `LIBXML_NONET | LIBXML_NOERROR` on the head, up to `</head>` or the byte cap.
- Order of preference:
  - title: `og:title`, then `twitter:title`, then `<title>`
  - description: `og:description`, then `meta[name=description]`
  - site name: `og:site_name`, then the host
  - image: `og:image`, then `og:image:secure_url`, then `twitter:image`, resolved against the final URL
- Text is decoded from entities, has control and bidi-override characters removed, has whitespace collapsed, and is cut to 200 / 300 / 80 characters on a grapheme boundary.

### Image rules

- An image is accepted only when the magic bytes say PNG, JPEG, WebP or GIF and `getimagesizefromstring` agrees.
- Each side must be 32–4096 px.
- SVG is never accepted, and neither is anything else.
- An image that fails a check drops only the image. The preview keeps its text.

### Client

- A paste handler in the shared chat composer (`packages/apps/src/chat-ui`) finds the first pasted `http`/`https` URL that is not an internal link and calls the endpoint.
- The card shows in the composer with a remove button. Up to 3 cards are allowed.
- The composer sends `previewIds` with the message.
- When offline, on an error or on a 404, it sends without a preview and shows no error.

### Admin setting

`SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED` (`link_previews_external_enabled`), boolean, default `true`, shown in Admin → Settings next to the other Meet options (autosave). When it is `false`, the endpoint answers 404 and the composer stops asking.

### Rate limit

A new limiter `link-previews` allows 10 requests a minute per user. It sits on top of the general API bucket in `WgwApiRateLimiters`. Cached URLs still count, which keeps this endpoint from becoming a cheap crawler.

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
