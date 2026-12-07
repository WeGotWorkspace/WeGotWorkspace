# Testplan #1857: tekst blijft bewaard als je snel naar een andere notitie gaat

**Wat je test:** je typt iets in een notitie en klikt binnen 2 seconden op een andere notitie. Tot nu toe bleef die laatste tekst alleen in jouw browser staan: niemand anders zag hem en de server had hem niet. Nu staat hij binnen ongeveer een seconde op de server. Hetzelfde geldt in Docs als je vanuit een document teruggaat naar de lijst.

## Klaarzetten

- **Eerst:** sluit alle tabs van :9182 en open de app opnieuw. Er staat een nieuwe build (3 november, nacht), en een productie-build houdt anders de oude versie actief.
- **Omgeving:** http://127.0.0.1:9182 (productie-build, eigen database). Deze build is `main` (met Notes #1846 en Taken #1849, beide vannacht gemerged) plus:
  - deze fix (#1857);
  - Drive (#1850), testplan [1850-testplan.md](1850-testplan.md).
- **Inloggen:** als `member`, wachtwoord `storybook-dev`.
- **Meekijken met de server:** het hulpscript heeft een nieuw commando. Het laat zien welke tekst de server van een notitie heeft:

  ```bash
  .claude/drafts/notes-as-admin.sh show "Welkom"
  ```

  Dit werkt voor notities in het gedeelde notitieboek "Gedeeld met member".

Bij elke stap staat wat ik zelf zag. Ik heb het met een echte browser tegen deze build gedraaid.

## 1. Typen en meteen een andere notitie openen

1. Open Notes, kies "Gedeeld met member" en open "Welkom".
2. Typ aan het eind een woord, bijvoorbeeld `appel`, en klik **meteen** (binnen een seconde) op een andere notitie in de lijst.
3. Draai `notes-as-admin.sh show "Welkom"`.

**Verwacht:** `appel` staat in de servertekst. Draai je het commando binnen een seconde, probeer het dan nog eens.

**Zelf gedraaid:** na 0,6 s op de server, met één opslag. Op `main` stond het er na 20 s nog niet, ook niet na herladen.

## 2. Typen, wegklikken en meteen terug

1. Typ in "Welkom" een woord, bijvoorbeeld `peer`.
2. Klik op een andere notitie en direct weer terug op "Welkom".

**Verwacht:** `peer` staat in de notitie en, na een paar seconden, ook in `show "Welkom"`.

**Zelf gedraaid:** direct op de server; na herladen nog steeds in de notitie.

## 3. Docs: typen en terug naar de lijst

1. Open Docs, open een document vanuit de lijst en typ een woord.
2. Ga binnen een seconde terug naar de Docs-lijst (terugknop van de app of van de browser).
3. Open het document opnieuw.

**Verwacht:** het woord staat erin.

**Zelf gedraaid:** na 0,9 s in het bestand op de server. Op `main` stond het er na 20 s nog niet.

## 4. Gewoon gebruik blijft hetzelfde

1. Typ een tijdje door in een notitie zonder weg te klikken.
2. Controleer met `show` dat de tekst binnen ongeveer 3 seconden op de server staat, ook terwijl je doortypt.

**Verwacht:** zoals in #1846, niets veranderd.

**Zelf gedraaid:** twee mensen typten tegelijk 15 woorden elk in dezelfde notitie. Alle 30 woorden stonden op de server en in beide editors, zonder opslagfouten.

## Niet gedekt

- **Tab sluiten of herladen binnen 2 seconden na typen:** die laatste tekst blijft nog alleen in deze browser. Hij gaat pas mee als je die notitie weer opent en bewerkt. Dat was al zo; deze PR verandert daar niets aan.
- **Offline wisselen:** typen, offline naar een andere notitie gaan en weer online komen. Dit heb ik alleen met een unit-test gedekt, niet in de browser.
