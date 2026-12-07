# Testplan #1850: Drive en Docs verversen live

**Wat je test:** zet iemand een bestand in een map die jij open hebt, hernoemt of verwijdert hij er een, of doet je eigen desktop-app dat via WebDAV, dan zie je het binnen ongeveer 2 seconden. De Docs-startpagina doet mee. Tot nu toe zag je dat pas na wisselen van map of herladen.

## Klaarzetten

- **Eerst:** sluit alle tabs van :9182 en open de app opnieuw. Er staat een nieuwe build, en een productie-build houdt anders de oude versie actief.
- **Omgeving:** draait al op http://127.0.0.1:9182 (productie-build, eigen database).
  - De build bevat Notes (#1846), Taken (#1849) en Drive (#1850) samen. Notes en Taken hebben hun eigen testplan: [1846-testplan.md](1846-testplan.md) en [1849-testplan.md](1849-testplan.md).
- **Inloggen:** als `member`, wachtwoord `storybook-dev`.
- **De collega:** dat is `admin`, via het hulpscript, over WebDAV. De map "Gedeeld met member" (met `Welkom.md`) is al met jou gedeeld.

  ```bash
  .claude/drafts/drive-as-admin.sh new "Offerte.md"
  ```

  Andere acties: `rename "Oud.md" "Nieuw.md"`, `delete "Naam.md"`, `mkdir "Map"`.
- **Je eigen map, alsof je desktop-app schrijft:** zet `WGW_USER=member WGW_FOLDER="Eigen map"` voor hetzelfde script. "Eigen map" staat in My Files.
- **Let op, macOS:** een venster dat helemaal achter een ander venster ligt, telt voor Chrome als verborgen. Dan werkt het scherm vertraagd bij. Zet de app en je terminal dus **naast elkaar**.

Bij elke stap staat wat ik zelf zag. Ik heb het gedraaid met Playwright tegen deze build.

## 1. Gedeelde map: nieuw, hernoemen, verwijderen, nieuwe map

1. Open Drive als `member` → **Shared with me** → open "Gedeeld met member".
2. Draai na elkaar:
   - `drive-as-admin.sh new "Offerte.md"`
   - `drive-as-admin.sh rename "Offerte.md" "Offerte-v2.md"`
   - `drive-as-admin.sh delete "Offerte-v2.md"`
   - `drive-as-admin.sh mkdir "Archief"`

**Verwacht:** elke wijziging staat binnen ongeveer 2 s in de map, zonder herladen en zonder laad-scherm.

**Zelf gedraaid:** 0,5–1,6 s per stap.

## 2. Je eigen map via WebDAV

1. Open als `member` My Files → "Eigen map".
2. Draai:

   ```bash
   WGW_USER=member WGW_FOLDER="Eigen map" .claude/drafts/drive-as-admin.sh new "Notitie.md"
   ```

   Daarna `rename "Notitie.md" "Notitie-2.md"` en `delete "Notitie-2.md"` op dezelfde manier.

**Verwacht:** binnen ongeveer 2 s, net als bij stap 1.

**Zelf gedraaid:** 1,0–1,6 s per stap.

## 3. Docs-startpagina

1. Open Docs als `member` (de startpagina, geen document open).
2. Herhaal de drie commando's van stap 2 met een nieuwe naam, bijvoorbeeld `new "Docs-test.md"`.

**Verwacht:** het document verschijnt, krijgt de nieuwe naam en verdwijnt weer, telkens binnen ongeveer 2 s.

**Zelf gedraaid:** 1,6–2,1 s per stap.

**Let op:** bestanden in een map die *iemand anders* met je deelde, staan helemaal niet op de Docs-startpagina, ook niet na herladen. Dat is al zo en staat los van deze PR.

## 4. Upload loopt, intussen komt er iets binnen

1. Open "Eigen map". Zet in DevTools → Network de snelheid op **Slow 4G**, zodat een upload even duurt.
2. Upload een bestand van een paar MB (onder de 25 MB).
3. Draai, terwijl de voortgangsbalk loopt:

   ```bash
   WGW_USER=member WGW_FOLDER="Eigen map" .claude/drafts/drive-as-admin.sh new "Tijdens-upload.md"
   ```

**Verwacht:**
- `Tijdens-upload.md` verschijnt terwijl de upload doorloopt;
- de upload maakt gewoon af;
- daarna staan beide bestanden in de map.

**Zelf gedraaid:** twee keer. Met Slow 4G en een bestand van 3 MB, en met een upload van 8 MB die ik kunstmatig 6 s liet duren. Beide keren verscheen het nieuwe bestand tijdens de upload, liep de upload door, en stonden ze er daarna allebei.

## 5. Twee tabs

1. Open "Gedeeld met member" in twee tabs naast elkaar.
2. Draai `drive-as-admin.sh new "Twee-tabs.md"`, en daarna `delete "Twee-tabs.md"`.

**Verwacht:** beide tabs tonen het binnen ongeveer 2 s.

In DevTools → Network (filter `jmap`) doet maar één van de twee tabs de `FileNode/changes`-aanvraag. De andere ververst op een seintje van de eerste.

**Zelf gedraaid:** 1,5 s in beide tabs, één `FileNode/changes` voor de hele browser.

## 6. Document open, iets ernaast verandert

1. Open in Docs `Eigen map/Welkom.md`.
2. Maak ernaast een bestand aan en hernoem het:

   ```bash
   WGW_USER=member WGW_FOLDER="Eigen map" .claude/drafts/drive-as-admin.sh new "Buur.md"
   WGW_USER=member WGW_FOLDER="Eigen map" .claude/drafts/drive-as-admin.sh rename "Buur.md" "Buur-2.md"
   ```

**Verwacht:** de tekst in de editor blijft staan, zonder knipperen. De inhoud van het document wordt niet opnieuw opgehaald, want die komt al binnen via het samen-bewerken.

**Zelf gedraaid:** één `FileNode/changes`, geen enkele aanvraag voor de inhoud, en de tekst bleef staan.

## Niet getest of bewust niet gebouwd

- **Push geblokkeerd:** Drive krijgt geen eigen poll, zoals het issue vraagt. Zonder push zie je wijzigingen dus weer pas na wisselen van map of herladen, net als vandaag.
- **De overzichten "Shared with me", "Recent" en "Starred" in Drive** verversen niet live. Alleen een map die je open hebt, en de Docs-startpagina, doen dat.
- **Offline:** niet veranderd.
- **Safari en Firefox.**
- **Een groepsmap:** zelfde route als een gedeelde map, maar niet apart gedraaid.
