# Spike: komt de login-cookie mee naar een iOS-beginscherm-app?

Datum: 2026-11-29. Doel: kiezen hoe een iOS Home Screen web app ingelogd blijft na "Zet op beginscherm".

## Achtergrond

- WebKit (Safari 17.2-notes): bij "Add to Home Screen" worden *de cookies* gekopieerd, "including the information about login state". localStorage niet.
- Bij ons staat de sessie in localStorage; alleen de refresh-token zit in een cookie (`wgw_refresh`: HttpOnly, Secure, `SameSite=Strict`, `Path=/api/v1/auth`).
- De client stuurt zonder localStorage-sessie direct naar /login en probeert de cookie niet (`wgwHasAuthenticatedSession`).

## Opzet

Testserver `2026-11-29-ios-cookie-spike-server.py` (HTTPS :5397 met mkcert, HTTP :5398). "Set cookies" zet 8 varianten:

| naam | gezet via | Path | SameSite | HttpOnly | blijvend | Secure |
|---|---|---|---|---|---|---|
| a_root_lax_js | JS | / | Lax | nee | ja | ja |
| b_root_lax_http | server | / | Lax | ja | ja | ja |
| c_root_strict_http | server | / | Strict | ja | ja | ja |
| d_auth_strict_http | server | /api/v1/auth | Strict | ja | ja | ja (= wgw_refresh) |
| e_auth_lax_http | server | /api/v1/auth | Lax | ja | ja | ja |
| f_root_lax_session | server | / | Lax | ja | nee | ja |
| g_root_strict_nosec | server | / | Strict | ja | ja | nee |
| h_auth_strict_nosec | server | /api/v1/auth | Strict | ja | ja | nee |

Daarna installeren met "Open as Web App" en in de app kijken welke cookies de server ontvangt: bij de paginaload, op `/check` en op `/api/v1/auth/check`.

## Resultaten

| omgeving | Safari heeft cookies | in de app aangekomen |
|---|---|---|
| Simulator iPhone 17 Pro, iOS 26.5, HTTPS localhost | alle 8 | **geen enkele**, ook a (JS) niet |
| Simulator iOS 26.5, http localhost (eerdere probe, alleen wgw_refresh) | ja | nee |
| Simulator iPhone 15 Pro, iOS 17.5 | niet gemeten: taps kwamen niet aan in deze runtime | — |
| macOS 26.6.2, Safari 26.6.2, "Add to Dock", https://localhost | alle 8 (15:56:10) | **geen enkele** (15:56:26) |
| macOS 26.6.2, Safari 26.6.2, "Add to Dock", https://wegotworkspace.localhost | alle 8 (15:59:40) | **geen enkele** (15:59:49) |
| macOS 26.6.2, Safari 26.6.2, "Add to Dock", publiek domein via ngrok (`*.ngrok-free.dev`) | alle 8 (20:08:58) | **alle 8** (20:09:12), ook d = `wgw_refresh` en de sessiecookie f |
| Echte iPhone | **nog te doen** | — |

Bevestigd: op `localhost`, `*.localhost` en IP-adressen kopieert WebKit niets; op een echt publiek domein kopieert het alles. Lokale tests van deze flow moeten dus via een echt domein (ngrok of staging).

## Interpretatie

- Op een echt domein komt onze refresh-cookie zoals hij is mee (variant d). Path, SameSite en HttpOnly maken niet uit.
- De eerdere nulresultaten kwamen door de lokale hostnaam, niet door iOS 26 of onze attributen.
- Daarmee geldt uitkomst 1 hieronder. Een check op een echte iPhone blijft wenselijk, maar WebKit-notes en OpenPWA (iOS 18.6) wijzen dezelfde kant op.

## Uitkomst bepaalt de fix

1. **d komt mee** (onze refresh-cookie zoals hij is): de client probeert bij een koude start zonder localStorage-sessie één keer een refresh. De server splitst daarvoor een eigen token-keten af, want een gedeelde keten laat de diefstaldetectie beide sessies intrekken.
2. **Alleen sommige varianten komen mee** (bijv. Path=/ of Lax): een aparte eenmalige overdrachtscookie in de vorm die wél meekomt (patroon van RaclosDev/porrApp#188).
3. **Niets komt mee**: een code in `start_url` via een dynamisch manifest. Dat is een laatste redmiddel.

## Bronnen

- https://webkit.org/blog/14787/webkit-features-in-safari-17-2/
- https://openpwa.net/lab/behaviour/storage-isolation-and-cookie-copy/
- https://openpwa.net/reference/storage/home-screen-storage-isolation/
- https://github.com/RaclosDev/porrApp/pull/188

## Fix en e2e (2026-11-29)

Gebouwd in worktree `claude/ios-pwa-login` (nog niet gecommit):

- `POST /api/v1/auth/fork`: ruilt de gekopieerde refresh-cookie in voor een nieuwe token-familie (`parent_family_id` = browsersessie). Het gepresenteerde token wordt niet geroteerd. Een gestolen token in de browserfamilie trekt ook de forks in; uitloggen in de browser niet. Geweigerde fork trekt niets in. Throttle 10/min; gasten en uitgeschakelde accounts niet.
- Client: `wgwRestoreInstalledAppSession()` in `main.tsx` vóór de eerste render, alleen in standalone, online en zonder logged-out marker.
- E2e: macOS Safari 26.6.2, "Add to Dock" via ngrok op de productiebuild. Eerste versie (herstel bij /login) toonde eerst "Could not load docs"; na verplaatsen naar `main.tsx` opent de Dock-app direct ingelogd in Docs (bevestigd door Wouter).
