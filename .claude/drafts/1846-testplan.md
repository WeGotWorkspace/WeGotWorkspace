# Testplan #1846: Notes ververst live

**Wat je test:** zet een collega iets in een gedeeld notitieboek, dan zie jij dat binnen ongeveer 3 seconden. Dat geldt voor een nieuwe notitie, een tag, archiveren en verwijderen. Tot nu toe duurde dat tot 10 seconden.

## Klaarzetten

- **Eerst:** sluit alle tabs van :9182 en open de app opnieuw. Er staat een nieuwe build (2 november, avond: met de typfix hieronder), en een productie-build houdt anders de oude versie actief.
- **Omgeving:** draait al, vanuit de worktree `sabre-installer-1533-notes-push`.
  - App en API: http://127.0.0.1:9182 (productie-build, eigen database).
  - De build bevat ook Taken (#1849) en Drive (#1850), zodat je alles in één keer kunt testen. Die hebben een eigen testplan: [1849-testplan.md](1849-testplan.md) en [1850-testplan.md](1850-testplan.md).
- **Inloggen:** als `member`, wachtwoord `storybook-dev`.
- **De collega:** dat is `admin`, via het hulpscript. Het notitieboek "Gedeeld met member" staat al klaar.

  ```bash
  .claude/drafts/notes-as-admin.sh new "Boodschappen"
  ```

  Andere acties:
  - `tag "Boodschappen" winkel` (alleen letters a-z en -)
  - `archive "Boodschappen"`
  - `delete "Boodschappen"`
- **Let op, macOS:** een venster dat helemaal achter een ander venster ligt, telt voor Chrome als verborgen. Dan werkt het scherm vertraagd bij. Zet de app en je terminal dus **naast elkaar**.

Bij elke stap staat wat ik zelf zag. Ik heb het gedraaid met twee echte browsers tegen deze build.

## 1. Nieuwe notitie

1. Open Notes als `member` en kies "Gedeeld met member" (of All Items).
2. Draai `notes-as-admin.sh new "Boodschappen"`.

**Verwacht:** "Boodschappen" staat binnen ongeveer 3 s in je lijst, zonder herladen.

**Zelf gedraaid:** 1,8–3,4 s.

## 2. Tag erbij

1. Draai `notes-as-admin.sh tag "Boodschappen" winkel`.

**Verwacht:** de tag `winkel` verschijnt binnen ongeveer 3 s, bij de notitie en in de tags in de zijbalk.

**Zelf gedraaid:** 2,9 s.

## 3. Archiveren en verwijderen

1. Draai `notes-as-admin.sh archive "Boodschappen"`.
2. Maak er nog één (`new "Weg"`) en draai `delete "Weg"`.

**Verwacht:** beide verdwijnen binnen ongeveer 3 s uit je lijst. "Boodschappen" staat daarna bij Archief.

**Zelf gedraaid:** archiveren 3,1 en 3,3 s, waarna de notitie onder Archief stond. Verwijderen 3,1 s.

## 4. Tag op de notitie die je open hebt

1. Open als `member` de notitie "Welkom". Er staat "Deze tekst moet blijven staan." in.
2. Draai `notes-as-admin.sh tag "Welkom" open`.

**Verwacht:**
- de tag verschijnt binnen ongeveer 3 s;
- de tekst blijft staan, zonder knipperen en zonder dat je cursor verspringt.

In DevTools → Network zie je één `jmap`-verzoek met `Note/get` en `properties`, zonder `body`: de tekst wordt niet opnieuw opgehaald, want die heb je al via het samen-bewerken.

**Zelf gedraaid:** 2,4 s, de tekst bleef staan, 1 verzoek zonder tekst en 0 met.

## 5. Twee tabs, herladen, een tab sluiten

1. Open Notes als `member` in een tweede tab, naast de eerste.
2. Draai `new "Twee tabs"`. Beide tabs tonen hem.
3. Herlaad één tab en draai `new "Na herladen"`.
4. Sluit één tab en draai `new "Een tab"`.

**Verwacht:** telkens binnen ongeveer 3 s, in elke open tab.

**Zelf gedraaid:** 2,8 s / 2,8 s, na herladen 0,9 s, met één tab 1,8 s.

## 6. De ander blijft typen (jouw flaky geval)

Hier heb je twee browsers nodig, bijvoorbeeld Chrome als `admin` en een incognitovenster als `member`. Beide wachtwoord `storybook-dev`.

1. Open als `member` in "Gedeeld met member" de notitie "Welkom".
2. Open als `admin` een andere notitie in hetzelfde notitieboek en blijf ongeveer 15 s doortypen.

**Verwacht:** bij `member` verandert het lijstitem van die andere notitie al terwijl `admin` nog typt: eerst na ongeveer 5 s, daarna ongeveer elke 3 s.

**Wat er mis was:** de opslag wachtte tot de typer 2 s stilviel, en elke toets zette die klok terug. Zolang `admin` doortypte, kwam er dus niets op de server, en `member` zag niets. In mijn test duurde het 19 s.

**Zelf gedraaid:** eerste woorden na 4,6 s, daarna elke 3 s een opslag.

## 7. Tegelijk in dezelfde notitie typen

1. Open als `member` en als `admin` dezelfde notitie.
2. Typ in beide tegelijk, ongeveer 15 s.

**Verwacht:** daarna staan alle woorden in beide vensters en na herladen ook nog. Beide slaan nu vaker op en raken elkaar soms. Dat zie je in DevTools als een rode 412, die direct opnieuw wordt samengevoegd.

**Zelf gedraaid:** 30 van de 30 woorden op de server en in beide editors.

## 8. Live-verbinding geblokkeerd: de gewone controle vangt het op

1. DevTools → Network → rechtsklik → *Block request URL*, patroon `*jmap/events*`.
2. Herlaad, en draai `new "Zonder push"`.

**Verwacht:** de notitie komt toch, binnen ongeveer 10 s.

**Zelf gedraaid:** 6,9 s.

## Niet getest

- **Offline:** het offline-gedrag zelf is niet veranderd.
- **Safari en Firefox.**
- **Tags, ster en archiveren door de ander:** die wachten bij de ander eerst 2,5 s op "Ongedaan maken" voordat ze de server bereiken. Bij jou staan ze dus na ongeveer 5–6 s, niet na 3 s. Daar is nog niets aan veranderd.
