# Push notification maturity — ochtendoverzicht en testplan

Stand 28 oktober, nacht. Niets is gemerged. Alle vijf PR's zijn uit draft en onafhankelijk gereviewd.

## Stand per PR

| PR | Issue | Status | Wat jij nog moet doen |
|---|---|---|---|
| #1652 | #1601 verzendrij loopt vast | review-loop approved, CI groen | PR-tekst bijwerken (testaantal, extra "endpoint overslaan per sweep"); testen |
| #1651 | #1603 logging | review-loop approved, CI groen | **Blokker na merge van #1652:** test `VapidSweepFailureLogTest.php:44` gebruikt 403 en verwacht `sent 0`; met #1652 is 403 een opruimcode. Fix: 403 → 429 (geverifieerd). Merge #1652 eerst. |
| #1647 | #1602 oude sleutel | review-loop approved, CI groen | testen |
| #1700 | #1604 abonnement vervangen | vannacht ready gezet, CI + review-loop lopen | testen |
| #1702 | #1605 alleen zichtbaar venster | vannacht ready gezet, CI + review-loop lopen | testen |

**Merge-volgorde:** #1652 → #1651 (na de 403→429-fix) → de rest. #1702 en #1652 botsen verwacht in `docs/architecture/suite-notify.md`.

**Niet gedaan, met reden:**
- #1606 (push per app): raakt dezelfde bestanden als #1601 en #1602, en vraagt een test op een iPhone.
- #1608 (testmatrix): vraagt een volledige run nadat de fixes gemerged zijn.
- #1607: door jou gesloten, opgegaan in #1662 (wacht op #1661).
- #1670 (meeting started snel): hangt af van #1601, #1605, #1660, #1668, #1669.

**Follow-ups uit de reviews (niet blokkerend):**
- Gedeelde helpers tussen #1647 en #1700 (`urlBase64ToUint8Array`, sleutelvergelijking).
- #1647: dubbele aanroep bij laden + eerste klik kan één wees-rij geven (wordt bij 410 opgeruimd).
- #1700: smalle race tijdens uitloggen; een stale kandidaat wordt zonder server-DELETE opgezegd (opgeruimd bij 410). #1606 moet straks ook de scope in de worker-POST meesturen.
- #1651: samenvattingsregel staat op `warning`, ook als alleen verlopen abonnementen (404/410) zijn opgeruimd; "sent" telt opgeruimde abonnementen mee.

## Voorbereiding (voor alle tests)

1. `.claude/test-pr.sh <PR>` in de hoofdrepo, start `test-api` (:9090) en `test-app` (:5190).
2. Gebruik altijd **http://127.0.0.1:5190** (localhost is een andere origin, met andere cookies en service worker).
3. Accounts `admin` / `member`, wachtwoord `storybook-dev`. Twee Chrome-profielen, VPN uit.
4. Sweep met de hand: `cd /Users/woutervroege/Sites/sabre-installer-test/packages/api && php artisan wgw:notify:vapid-sweep` (minstens 20 s na de melding).
5. Controleer dat `packages/api/.env` geen `WGW_VAPID_PUBLIC_KEY` / `WGW_VAPID_PRIVATE_KEY` zet (anders werkt sleutels wisselen niet).

## #1652 — verzendrij loopt niet meer vast

1. Als **member**: inloggen, meldingen toestaan, controleer een rij in `push_subscriptions`. Sluit Chrome helemaal.
2. Geef **admin** in `php artisan tinker` een kapot abonnement (endpoint `https://fcm.googleapis.com/fcm/send/does-not-exist`, `p256dh='x'`, `auth='y'`) en 150 `Notification` + `NotificationDelivery`-rijen (`channel='local'`, `created_at` 5 min geleden, `due_at` = created_at + 20 s; zelfde vorm als `seedLocalDeliveries` in `VapidPushTest`).
3. Stuur member een echte melding (chat of gedeeld document door een derde). Wacht 20 s, draai de sweep twee keer met een minuut ertussen.
4. Verwacht: member krijgt binnen ~2 min een OS-melding. Admins rijen krijgen een latere `due_at` en zijn na ~1 uur weg. Het kapotte abonnement blijft bestaan (tijdelijke fout).
5. Ter vergelijking op `main`: member krijgt niets (dat is de bug).

Niet lokaal te testen: echte 403/429/5xx van pushdiensten, Safari, timing onder echte belasting.

## #1651 — weigeringen in het log

1. Als member inloggen en meldingen toestaan.
2. Laat verzenden mislukken: zet `wgw-content/keys/vapid-public.txt` en `vapid-private.txt` opzij (bewaar ze).
3. Laat admin een melding naar member sturen, sluit alle member-tabs, wacht > 20 s, draai de sweep.
4. Verwacht in de CLI: "N push send(s) failed; see vapid_sweep_failures in the log." In `storage/logs/laravel.log`: één `vapid_send_rejected` met `status`, `host`, `reason`, en één `vapid_sweep_failures`.
5. Privacy: `grep -c "/fcm/send/\|web.push.apple.com/[A-Za-z0-9]" storage/logs/laravel.log` geeft 0.
6. Zet de sleutelbestanden terug en log opnieuw in.

## #1647 — nieuwe sleutel, nieuw abonnement

1. Als member inloggen, meldingen toestaan. In de console: `(await navigator.serviceWorker.ready).pushManager.getSubscription()`, noteer het endpoint.
2. Stop de API, zet de twee sleutelbestanden opzij, start de API (nieuwe sleutels worden gemaakt).
3. Herlaad zonder te klikken. Network-tab: eerst een DELETE (als POST met `X-HTTP-Method-Override: DELETE`) op `/api/v1/notifications/push/subscriptions`, dan een POST. Nieuw endpoint in de console, alleen de nieuwe rij in de database.
4. Verberg de app, laat admin een melding sturen, wacht 20 s, sweep: de push komt aan.
5. Nog een keer herladen: alleen een POST, geen DELETE.
6. Optioneel: blokkeer de DELETE in DevTools (request blocking), wissel de sleutels opnieuw, herlaad: endpoint blijft gelijk. Deblokkeer en herlaad: de wissel uit stap 3 volgt.

Niet lokaal te testen: Safari/iOS, Firefox, browsers die nooit terugkomen.

## #1700 — service worker meldt zich zelf opnieuw aan

1. Als member inloggen, meldingen toestaan. Sluit alle app-tabs.
2. Open `chrome://inspect/#service-workers` → **inspect** bij de 127.0.0.1:5190-worker (start hem zo nodig via `chrome://serviceworker-internals`).
3. In de worker-console: `self.dispatchEvent(new ExtendableEvent('pushsubscriptionchange'))`. Een rode "not trusted"-melding is onschuldig. Verwacht in Network: `POST /api/v1/auth/refresh` → 200, `GET …/vapid-public-key` → 200, `POST …/push/subscriptions` → 201.
4. Met een oud endpoint: `const e = new ExtendableEvent('pushsubscriptionchange'); Object.defineProperty(e, 'oldSubscription', { value: { endpoint: 'https://fcm.googleapis.com/fcm/send/review-fake-old' } }); self.dispatchEvent(e)`. Verwacht daarna ook een DELETE (204).
5. **Blijf ingelogd:** open de app in twee tabs, herhaal stap 3 een paar keer, klik een minuut rond in Chat/Notes in beide tabs. Geen van beide mag naar het inlogscherm gaan.
6. Uitloggen en stap 3 herhalen: `POST /auth/refresh` → 401, verder niets.
7. Regressie: member opnieuw inloggen, alle tabs sluiten, admin stuurt een chatbericht: binnen ~80 s een OS-melding, klikken opent de chat.

Niet te testen: een echte door de browser gestarte vervanging, Safari/iOS, een hangend netwerk terwijl de worker het slot vasthoudt.

## #1702 — alleen een zichtbaar venster houdt push tegen

**Door Claude zelf gedraaid op 28 oktober** (commit `c72e0f721`, Chrome for Testing, echte tab-wissel, echte push via FCM). Stap 1, 2, 3, 4, 6 en 7 geslaagd; stap 5 niet te bereiken (zie daar).

Profiel A = member, profiel B = admin. B stuurt A per stap een chatbericht. Wacht na elk bericht 20 s en draai dan de sweep. Controle per stap: `sqlite3 apps/wegotworkspace/wgw-content/db.sqlite "select d.acked_at, d.sent_at from notification_deliveries d join notifications n on n.id=d.notification_id where n.principal='member' order by d.rowid desc limit 1"` (tijden in UTC).

Let op vooraf: de test-database heeft voor member 9 oude push-abonnementen, dus de sweep meldt "sent ~10" en je kunt dubbele OS-meldingen krijgen als oude profielen nog bestaan. Admin heeft 6 vastzittende rijen (bug #1601, opgelost in #1652, niet op deze branch). Beide zijn geen fout van #1702.

1. **Zichtbaar:** A staat in beeld. Verwacht: bel + geluid, `acked_at` gevuld (ca. 10 s na het bericht, bij de volgende poll), `sent_at` leeg, geen OS-melding. ✅
2. **Verborgen:** A naar een andere tab in hetzelfde venster, 10 s wachten, dan het bericht. Verwacht: precies één OS-melding (via push), `acked_at` leeg, `sent_at` gevuld, geen geluid. ✅ (één melding van de service worker, nul van de pagina)
3. **Weer zichtbaar:** A verbergen, bericht sturen, na ~4 s terug naar A. Verwacht: in Network direct een `GET /notifications`, `acked_at` gevuld op het moment van terugkeren, `sent_at` leeg. ✅
4. **Meet-gesprek, venster verborgen:** als member een vergadering openen en op **Meet** klikken (een gesprek alleen is genoeg). Dan naar een andere tab. Bericht: `acked_at` gevuld, geen push. ✅ Daarna in A op **Leave** klikken, weer naar de andere tab, nieuw bericht: `sent_at` gevuld, wel push. ✅
5. **Meet-lobby, verborgen:** niet met de hand te testen. Volgens de code komt een ingelogde member alleen in de wachtkamer als hij een lopend gesprek opent in een kanaal waar hij geen lid van is. In de UI ziet een niet-lid dat kanaal niet ("Select a channel to start chatting"). Via `/meet/meetings/…`, `/meet?room=…` en `/meet/join?room=…` kwam member ook niet in de wachtkamer. Alleen de unit-test dekt "lobby telt niet als gesprek".
6. **Twee tabs in A:** open de app in een tweede tab en laat die in beeld; de eerste tab staat dus verborgen. Verwacht: `acked_at` gevuld, geen push. ✅
7. **Verborgen tab zonder push-abonnement:** in de console `(await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe()`, dan A verbergen en een bericht sturen. Verwacht: niets op het scherm (geen pagina-melding, geen OS-melding); `sent_at` wordt wel gevuld. ✅ Bewuste keuze. Herlaad daarna om opnieuw te abonneren.

Niet lokaal te testen: een echt tweede apparaat of telefoon, Safari/iOS, echte cron-timing, Chrome-throttling van tabs die langer dan 5 minuten verborgen zijn, een geminimaliseerd venster (getest met tab-wissel, die hetzelfde signaal geeft).
