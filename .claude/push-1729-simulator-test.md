# #1729 in de iOS-simulator (eigen installatie)

- **App:** `http://127.0.0.1:4193` (productie-build van `b1ba11156`, eigen API op :9193, eigen database). Inloggen met `member` / `storybook-dev`.
- **Simulator:** iPhone 17 Pro (iOS 26.5), al opgestart. Safari staat op de inlogpagina.
- **Hulpscript:** `.claude/push-1729.sh`. Het werkt zoals `push-scope-seed.sh`, maar dan voor deze installatie:
  - zonder optie: vier meldingen klaarzetten en de push-sweep draaien;
  - `--list`: alleen de abonnementen van `member` tonen;
  - `--capture`: een droge run, er wordt niets verstuurd.

De vier meldingen: Docs test → `/docs?file=report.md`, Folder test → `/drive`, Chat test → `/meet/channels/general`, Calendar test → `/calendar`.

Let op: een app op het beginscherm heeft op iOS eigen opslag, los van Safari. Je logt dus in elke app apart in.

## Installeren

1. Ga in Safari naar `http://127.0.0.1:4193/` → Deel → **Zet op beginscherm** (laat "Open als webapp" aan). Dit is de **suite-app**.
2. Ga in Safari naar `http://127.0.0.1:4193/docs` → Deel → **Zet op beginscherm**. Dit is de **Docs-app**. Het icoon en de naam moeten van Docs zijn.

## Aanmelden voor push

3. Open beide apps vanaf het beginscherm. Log in als `member`, tik één keer ergens in de app en sta meldingen toe.
4. Draai `.claude/push-1729.sh --list`. Je ziet twee `web.push.apple.com`-rijen: één met scopes `/` en één met `/docs`.
   - Zie je geen `web.push.apple.com`-rijen? Dan laat de simulator geen web push toe via gewoon http. Ga dan door met stap 9 en de `--capture`-check. Dat is geen fout van de PR.

## Bezorging per app

5. Sluit beide apps: Cmd+Shift+H twee keer voor de app-wisselaar, en veeg ze weg. Draai daarna `.claude/push-1729.sh`.
   - **Suite-app:** alle vier de meldingen.
   - **Docs-app:** alleen Docs test. Folder test hoort bij Drive, dus die komt alleen in de suite-app.
6. Tik op de melding **Docs test** van de Docs-app. Het document opent in de Docs-app, niet in Safari of de suite-app.
7. **Een andere app vanuit de bel.** Open in de Docs-app de bel en tik op **Calendar test**. De Docs-app laadt `/calendar`.
   - `--list`: de Docs-rij blijft `/docs`, en wordt dus niet `/calendar /docs` of `/`.
   - Sluit de Docs-app en draai `.claude/push-1729.sh`. **Calendar test** komt alleen in de suite-app binnen.

## Uitloggen (de fix van vandaag)

8. Log uit in de Docs-app, via menu → Log out.
   - Draai meteen `.claude/push-1729.sh --list`. De `/docs`-rij is **weg**, en hij komt ook na een paar seconden niet terug. De `/`-rij van de suite-app blijft staan.
   - Log in de Docs-app weer in als `member`. `--list` toont dan opnieuw een rij met `/docs`, nooit `/`.
   - Sluit de app en open hem weer vanaf het beginscherm. De rij blijft `/docs`.

## Zonder echte push (altijd mogelijk)

9. Draai `.claude/push-1729.sh --capture`. Er komen twee nep-rijen: `…scope-test-docs` krijgt alleen Docs test, `…scope-test-drive` alleen Folder test. Je eigen echte rijen krijgen hun eigen scope.

## Al gedaan

- Uitloggen in de nagebootste Docs-app, in Chrome op deze installatie, 11 rondes. Na elke ronde waren de serverrij, de onthouden scope en het browserabonnement weg. De oude code faalde in 5 van de 5 rondes.
- `--capture` op deze installatie (stap 9) geeft het verwachte resultaat.
- Simulator (iPhone 17 Pro Max, iOS 26.5), 2 november:
  - Docs-app op het beginscherm gezet en ingelogd als `member`. iOS vraagt toestemming onder de naam **"Docs"**; toegestaan.
  - Er komt geen `web.push.apple.com`-rij. Dat ligt aan de simulator: de app roept `subscribe()` aan, maar de push-dienst van iOS (`webpushd`) mag de meldingsinstellingen niet lezen (`getNotificationSettings not allowed`) en weigert dan ("web clip origin does not have correct permissions"). Dat gebeurt bij elke poging, ook na het tikken op het bel-icoon.
  - Stap 4–7 zijn in de simulator dus niet te testen. Dat kan alleen op een echte iPhone, via https.
  - Uitloggen in de Docs-app (stap 8): de app gaat netjes naar de inlogpagina. In de log van `webpushd` staat alleen het ophalen van het abonnement (het opruimen) en daarna geen subscribe-poging meer.
