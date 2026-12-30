# Connect an AI assistant (MCP)

WeGotWorkspace can expose a remote MCP server so Claude, ChatGPT, Mistral, Cursor, or Claude Code act **as you** on this instance (files, calendar, and the other apps you grant). This is not an in-app chat panel. Your administrator must turn **AI assistants** on in Admin before anyone can connect.

## What you need

- A **public HTTPS** URL for this instance (assistants on the public internet cannot reach `http://192.168.x.x`).
- An account on the instance.
- The **AI assistants** kill-switch enabled (Admin → AI assistants). It is off by default.

LAN-only **local Docker** installs can use a tunnel (ngrok, Tailscale Funnel, Cloudflare Tunnel, or similar) so the assistant can complete HTTPS OAuth. Production already has a public site origin — **do not set a tunnel URL there.**

**ngrok’s free interstitial page will fail some vendors’ server checks** (often shown as HTTP 500 / “Not found”). Authenticate ngrok (`ngrok config add-authtoken`) so that warning is skipped.

Each developer uses **their own** tunnel host (personal ngrok account). Set it in `packages/api/.env` only (never commit a live host):

```bash
# Local Docker / host PHP. Ignored when APP_ENV=production.
WGW_MCP_PUBLIC_ORIGIN=https://YOUR-SUBDOMAIN.ngrok-free.dev
```

Restart the API after changing `.env`. Admin → AI assistants then copies `https://YOUR-SUBDOMAIN.ngrok-free.dev/mcp`. OAuth discovery (`issuer`, `authorization_endpoint`, `resource`) uses that origin instead of `wegotworkspace.localhost`.

Do **not** rewrite the `Host` header to `wegotworkspace.localhost`. If the tunnel still overwrites `Host`, `WGW_MCP_PUBLIC_ORIGIN` is the source of truth for advertised OAuth URLs in local/dev.

You will sign in on the instance when you connect. The assistant uses the same WeGotWorkspace login screen as the web app. A Passport **web session** is required for consent — a tab that is already signed in with a SPA JWT is not enough, and that JWT is never accepted on `/mcp`. If this browser already has a valid web session from a previous assistant connect, you skip the form and go to consent.

With [two-factor sign-in](two-factor-authentication.md) on, connecting takes the same two steps as signing in to the web app: your password, then a 6-digit code from your authenticator app (or a recovery code). The web session for consent starts only after the code. Calendar and contacts app passwords do not work here.

Content the assistant reads may leave this instance for the vendor’s model. Uncheck any permission you do not want on the consent page. You can revoke a single assistant later in **Settings → AI assistants**.

## Permissions (read vs write)

Consent is grouped by app. Each suite app has a **read** scope and a **write** scope. **Read does not include write.** Search and list tools use `*.read`. Create, update, and delete tools use `*.write`.

Drive, Docs, and Sheets sharing is a separate opt-in scope, `drive.share`. It stays unchecked on the consent page until you enable it. The Share toggle sits in the Drive group: a Doc or a spreadsheet is a Drive file, so `docs_share` and `sheets_share` ask for `drive.share` as well.

Mail has `mail.read` (list folders, search, read) and `mail.send` (send as you). Sending cannot be taken back, so the Mail row starts at **Read** on the consent page; pick **Read & write** to allow sending.

Calendar, Notes, Contacts, and Tasks keep sharing on their `*.write` scope. Those share tools only accept workspace principals the server already knows, so they cannot invite someone outside the workspace. Drive is different because public links and guest email invites exist there. `drive.share` may create **member** shares only. Public links and guest invites stay in the WeGotWorkspace UI. A legacy `drive` or `docs` grant does not include `drive.share`.

| App | Read | Write |
|-----|------|-------|
| Calendar | `calendar.read` | `calendar.write` |
| Notes | `notes.read` | `notes.write` |
| Contacts | `contacts.read` | `contacts.write` |
| Tasks | `tasks.read` | `tasks.write` |
| Docs | `docs.read` | `docs.write` |
| Sheets | `sheets.read` | `sheets.write` |
| Drive | `drive.read` | `drive.write` |
| Drive, Docs, and Sheets sharing | — | `drive.share` |
| Mail | `mail.read` | `mail.send` |
| Meet | `meet.read` | `meet.write` |

Unchanged:

- `settings` — profile (`whoami`)

Refresh tokens are always issued so the assistant stays connected without repeating consent. `offline_access` is still listed in OAuth `scopes_supported` (MCP clients look for that literal id) but it is **not** a consent toggle and is **not** shown in Settings.

`docs.read` does **not** grant Notes. Notes needs `notes.read` / `notes.write`.

### Legacy grants

Existing assistants that already hold a **bare** scope keep working. Bare ids are not the default consent set:

| Legacy id | Grants |
|-----------|--------|
| `calendar` | `calendar.read` and `calendar.write` |
| `drive` | `drive.read` and `drive.write` only. Does not grant `drive.share` |
| `tasks` | `tasks.read` and `tasks.write` |
| `contacts` | `contacts.read` and `contacts.write` |
| `docs` | `docs.read` + `docs.write` **and** `notes.read` + `notes.write` |

## Tools

The `capabilities` tool lists **MCP names** (not PHP class names). Tools for a domain appear only when that app is enabled (Admin kill-switches: Files, which also covers Docs and Sheets, Calendar, Contacts, Tasks, Notes). Meet and Mail have no separate Admin kill-switch; their tools stay in the catalog when AI assistants is on. A user without a connected mail account gets no accounts from the mail tools.

Search is `*.read`. Share is `*.write`, except `drive_share`, `docs_share`, and `sheets_share`, which require `drive.share` and can only create member shares.

| App | Read | Write / share |
|-----|------|----------------|
| Calendar | `calendar_list`, `calendar_events` | `calendar_write`, `calendar_event_write`, `calendar_share` |
| Notes | `notes_search`, `notebook_list`, `notes_query` | `notebook_write`, `note_write`, `notebook_share` |
| Contacts | `contacts_search`, `addressbook_list`, `contact_query` | `addressbook_write` (description / sharee dismiss only — **no** owner create/rename/delete), `contact_write`, `addressbook_share` |
| Tasks | `tasks_list` | `tasklist_write`, `task_write`, `tasklist_share` |
| Docs | `docs_search`, `docs_read` | `docs_write` (Drive `**.md` text, not collaborative Yjs). `docs_share` needs `drive.share` |
| Sheets | `sheets_search`, `sheets_read` | `sheets_write` (the whole YCSV text of a Drive `**.ycsv` file; no cell-range edits). `sheets_share` needs `drive.share` |
| Drive | `drive_search`, `drive_list`, `drive_read` | `drive_write` (mkdir / write_text / move / delete). `drive_share` needs `drive.share` |
| Mail | `mailbox_list`, `mail_search`, `mail_read` | `mail_send` needs `mail.send` |
| Meet | `meet_channel_list`, `meet_message_list` | `meet_channel_write`, `meet_message_write`, `meet_create_scheduled` |

Always available when MCP is on: `whoami`, `capabilities`.

`meet_create_scheduled` needs `meet.write`. Creating the calendar event half also needs `calendar.write`; without it the tool still creates the meeting-kind channel and returns the href.

**Mail** runs on the JMAP mail layer, on the personal and Team mail accounts the user may use (`accountId` defaults to the personal account). `mail_search` uses the server index plus the mail server's own search, never a text index on this server; when the mail server's search did not finish the answer carries `searchIncomplete: true` and lists what the index found. `mail_read` returns headers, plain text capped like `drive_read` (`truncated: true` when cut), and attachment names and sizes, never attachment content. `mail_send` sends plain text from the account's own address and files the message in Sent; recipients are capped and sends are rate limited per account like the Mail app.

**Not MCP apps:** Admin and Settings are not exposed as suite apps on MCP. There are no Admin tools and no Settings CRUD tools.

**Meet** has no join, call, or RTC/signaling tools. Channel and message CRUD only.

## Instance URL to paste

Use the origin of your site, for example `https://workspace.example.com` — not a path under `/api`.

MCP endpoint: `https://workspace.example.com/mcp`

**Production:** paste the real public origin + `/mcp`. No ngrok.

**Local Docker:** paste the Admin Connection URL (from `WGW_MCP_PUBLIC_ORIGIN` + `/mcp`), for example `https://YOUR-SUBDOMAIN.ngrok-free.dev/mcp`. Each developer uses their own tunnel.

OAuth discovery is at the **origin root**:

- `https://workspace.example.com/.well-known/oauth-authorization-server`
- `https://workspace.example.com/.well-known/oauth-protected-resource`

## Grok (grok.com)

1. Open [grok.com/connectors](https://grok.com/connectors) → New Connector → Custom.
2. Paste the **public** `/mcp` URL (a hostname xAI’s servers can resolve — not `localhost`).
3. Complete sign-in and consent on this instance. Treat the client origin (for example `https://grok.com`) as the identity.

## Claude (claude.ai)

1. Open Claude → custom connectors / MCP.
2. Add a connector with the **public** `/mcp` URL (a hostname Anthropic’s servers can resolve — not `localhost`).
3. Complete the browser sign-in and consent pages on your instance. The page shows the **client origin** (for example `https://claude.ai`) as the identity — treat that origin as the real client, not a self-asserted name.
4. Approve the app permissions you want (Read / Write per app, plus Share for Drive and Docs). Staying connected is not a checkbox: refresh tokens are always issued.

### “Couldn’t determine the server settings”

Do **not** click Next to configure the connector manually. This instance requires OAuth discovery; skipping the check leaves Claude without an authorization server.

That warning means Claude’s probe to `/mcp` failed. Typical causes:

1. **The URL is not reachable from the public internet.** `https://wegotworkspace.localhost/mcp` and `http://127.0.0.1:9080/mcp` work for Cursor / Claude Code on your machine. They never work for claude.ai.
2. **ngrok Host rewrite.** If discovery JSON lists `https://wegotworkspace.localhost/oauth/token`, the tunnel is overwriting `Host`. Set `WGW_MCP_PUBLIC_ORIGIN=https://YOUR-SUBDOMAIN.ngrok-free.dev` in `packages/api/.env` (ignored when `APP_ENV=production`) and restart the API so Admin Connection URL and OAuth metadata use the tunnel. Also restart ngrok so Host stays public — do **not** use `--host-header=wegotworkspace.localhost`:
   ```bash
   ngrok http https://localhost:443 --url=https://YOUR-SUBDOMAIN.ngrok-free.dev --host-header=YOUR-SUBDOMAIN.ngrok-free.dev
   ```
   Paste that same origin — `https://YOUR-SUBDOMAIN.ngrok-free.dev/mcp` — into ChatGPT/Claude.
3. **AI assistants is off.** Admin → AI assistants must be on and saved. When it is off, `/mcp` returns 403.
4. **Authorize URL shows the workspace 404 page** (“Page not found” / “Go to Drive”). The PWA service worker served the SPA instead of Laravel. Unregister service workers for this origin (DevTools → Application → Service Workers) and retry. A rebuilt worker ignores `/oauth`, `/mcp`, and `/.well-known/oauth-*`.
5. **Sign-in and consent succeed, then the assistant shows “Authorization with … failed.”** The browser completed `/oauth/authorize`; the vendor’s **servers** then call `/oauth/token` and `/mcp`. They cannot reach `https://wegotworkspace.localhost`. Re-add the connector using the public tunnel origin — not `localhost`.
6. **Sign-in succeeds, then “your account was authorized, but … returned an error when connecting.”** The vendor stored the token, then `POST /mcp` (initialize) failed. Confirm the connector URL is the public `/mcp` origin, then retry — a UI rebuild is not required. On this instance that handshake is an authenticated JSON-RPC `initialize`; HTTP 500 here is a server bug, not a missing frontend build.
7. **Consent succeeds, but Settings → AI assistants only lists `mail.read` / `mail.send` / `settings`.** Claude requested the advertised `*.read` / `*.write` catalog; the stored OAuth client was still snapshotted on the older combined ids (`calendar`, `drive`, …). Passport then dropped every non-overlapping scope. Reconnect after this instance refreshes the client allowlist (revoke the assistant, then add the connector again) so the new authorize can grant Calendar, Drive, Notes, and the rest.

From a second machine (or a phone on cellular), confirm:

```bash
curl -sI https://YOUR_PUBLIC_HOST/mcp
```

You want **401** and a `WWW-Authenticate` header that points at `/.well-known/oauth-protected-resource/mcp`. HTML, empty 405, or 5xx will fail the wizard.

Also confirm discovery on the **same host** you pasted:

```bash
curl -sI https://YOUR_PUBLIC_HOST/.well-known/oauth-protected-resource/mcp
curl -sI https://YOUR_PUBLIC_HOST/.well-known/oauth-authorization-server
```

Both should be JSON `200` (not the SPA, not Apache’s default page).

## ChatGPT

1. Add a custom MCP connector / remote MCP server using this instance URL.
2. Sign in again on the instance and approve scopes.
3. ChatGPT then calls tools as you, limited to those scopes and your normal sharing permissions.

## Mistral (Le Chat)

1. Add a custom MCP / connector pointing at this instance.
2. Sign in on the consent page and approve scopes.

## Verify connect (Claude, ChatGPT, Mistral)

Use this checklist after a code change that touches MCP OAuth scopes, CIMD, or `/mcp`. Automated coverage lives in `packages/api/tests/Feature/Mcp/` (run `cd packages/api && composer test -- --filter Mcp`). Vendor UIs are not in CI.

**ChatGPT and Mistral are manual.** Do not mark those vendors done from PHPUnit or from a Claude-only pass.

Shared steps (every vendor):

1. **Revoke** any existing grant for that vendor in Settings → AI assistants.
2. **Reconnect** using the **public** `https://<host>/mcp` URL. Do **not** rewrite the tunnel `Host` header to `wegotworkspace.localhost`.
3. On consent, grant **Read** and (if you intend to write) **Write** per app. Confirm the page lists `calendar.read` / `calendar.write` (and the other apps), not only `mail.read` / `mail.send` / `settings`. Staying connected is not a permission on this page.
4. After consent, Settings → AI assistants must show `*.read` / `*.write` ids (for the apps you approved), **not** only `mail.read` + `mail.send` + `settings`. `offline_access` is not listed there.
5. Smoke tools: `whoami`, `capabilities`, then one read tool for an app you granted (`calendar_list`, `drive_list`, or `notes_search`).
6. Call a write tool **only if** that app’s `*.write` (or the matching legacy alias) was granted. A read-only grant must refuse write.
7. **CIMD stale-scope trap:** if Settings shows only mail + settings after a catalog change, the OAuth client was snapshotted on the old combined ids (`calendar`, `drive`, …). Revoke, reconnect, and complete consent again so the client allowlist can include `*.read` / `*.write`. See Claude troubleshooting item 7 above.

### Claude (claude.ai)

- [ ] Shared steps 1–7 against a public `/mcp` URL (Claude.ai cannot reach localhost).
- [ ] GET `/mcp` from a public network is **401** with `WWW-Authenticate` (not empty 405).
- [ ] Do **not** skip OAuth discovery (“configure the connector manually”).

### ChatGPT (manual)

- [ ] Shared steps 1–7 in ChatGPT’s custom MCP / remote MCP connector UI.
- [ ] Consent and Settings scopes match what ChatGPT requested (Read/Write per app).

### Mistral Le Chat (manual)

- [ ] Shared steps 1–7 in Mistral’s custom MCP / connector UI.
- [ ] Consent and Settings scopes match what Mistral requested (Read/Write per app).

## Local clients (Claude Code, Cursor)

The same OAuth flow applies. Loopback redirects such as `http://127.0.0.1:<port>/…` and `http://[::1]:<port>/…` are allowed. The hostname `localhost` is not (it is DNS-controllable on some systems).

## Revoke or turn off

- **One assistant:** Settings → AI assistants → Revoke access. Access and refresh tokens for that client stop working immediately.
- **Whole instance:** Admin → AI assistants → turn off and save. Every outstanding grant is revoked. Turning it back on does not restore old connections.

## Self-host / Apache notes

Supported ZIP and Docker installs serve Laravel from the **site document root**, so origin-root `/.well-known/oauth-*` reaches the app.

Docker also mounts REST under `Alias /api`. MCP clients must still discover OAuth at the origin root, not under `/api`. If you mount Laravel only under a path prefix, add rewrite rules so these two paths (and `/.well-known/oauth-protected-resource/<path>`) reach Laravel. See [INSTALL.md](../INSTALL.md) and [install-docker.md](install-docker.md).
