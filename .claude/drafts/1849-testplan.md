# Testplan #1849: Taken ververst live

**Wat je test:** zet een collega een taak in een gedeelde lijst, of hernoemt, voltooit of verwijdert hij er een, dan zie jij dat binnen ongeveer 3 seconden. Tot nu toe duurde dat tot 10 seconden.

## Klaarzetten

- **Eerst:** sluit alle tabs van :9182 en open de app opnieuw (nieuwe build).
- **Omgeving:** dezelfde als voor Notes: http://127.0.0.1:9182. De build bevat Notes (#1846), Taken (#1849) en Drive (#1850).
- **Inloggen:** als `member`, wachtwoord `storybook-dev`.
- **De collega:** dat is `admin`, via het hulpscript. De lijst "Samen met member" staat al klaar (onder *Shared with me*).

  ```bash
  .claude/drafts/tasks-as-admin.sh new "Afwas"
  ```

  Andere acties:
  - `rename "Afwas" "Afwas doen"`
  - `done "Afwas doen"`
  - `delete "Afwas doen"`
- **Let op, macOS:** zet de app en je terminal naast elkaar. Een verborgen venster werkt vertraagd bij.

Bij elke stap staat wat ik zelf zag, met twee echte browsers tegen deze build.

## 1. Nieuwe taak

1. Open Taken als `member` en kies "Samen met member".
2. Draai `tasks-as-admin.sh new "Afwas"`.

**Verwacht:** "Afwas" staat binnen ongeveer 3 s in de lijst, zonder herladen.

**Zelf gedraaid:** 1,6–2,1 s.

## 2. Hernoemen

1. Draai `tasks-as-admin.sh rename "Afwas" "Afwas doen"`.

**Verwacht:** de nieuwe titel binnen ongeveer 3 s.

**Zelf gedraaid:** 2,6–3,1 s.

## 3. Voltooien

1. Draai `tasks-as-admin.sh done "Afwas doen"`.

**Verwacht:** de taak verdwijnt binnen ongeveer 3 s uit de open lijst. Met *Show completed* zie je hem als voltooid.

**Zelf gedraaid:** 2,7–3,0 s.

## 4. Verwijderen

1. Maak er een (`new "Weg"`) en draai `delete "Weg"`.

**Verwacht:** "Weg" verdwijnt binnen ongeveer 3 s.

**Zelf gedraaid:** 3,1 s.

## 5. Twee tabs

1. Open Taken als `member` in een tweede tab, op dezelfde lijst, naast de eerste.
2. Draai `new "Twee tabs"`.

**Verwacht:** beide tabs tonen hem binnen ongeveer 3 s, tegelijk.

**Zelf gedraaid:** drie rondes, 1,1 / 3,1 / 3,0 s, beide tabs tegelijk.

## 6. Live-verbinding geblokkeerd: de gewone controle vangt het op

1. DevTools → Network → rechtsklik → *Block request URL*, patroon `*jmap/events*`.
2. Herlaad, en draai `new "Zonder push"`.

**Verwacht:** de taak komt toch, binnen ongeveer 10 s. Zo werkt Taken nu op main.

**Zelf gedraaid:** 9,6–10,1 s.

## Rustig als er niets verandert

Zolang niemand iets wijzigt, vraagt Taken niets op bij de server: 0 verzoeken in 6,5 s. De controle loopt dan maar eens per minuut, als vangnet.

## Niet getest

- **Een wijziging vanuit een agenda-app via CalDAV** (bijvoorbeeld Apple Herinneringen). Die loopt via dezelfde server-stand, maar ik heb hem niet apart geprobeerd.
- **Safari en Firefox.**
- **Offline:** het offline-gedrag zelf is niet veranderd.
