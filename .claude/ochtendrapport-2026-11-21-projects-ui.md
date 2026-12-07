# Ochtendrapport Projects-UI, nacht 20 → 21 november

Alles staat lokaal op `local/projects-dev` (http://localhost:5190). Niets gepusht, geen PR aangeraakt: het is zichtbare UI en wacht op jouw blik.

## Wat je kunt proberen

1. Kies onderin de zijbalk een Project (bijv. **Team Project** of **Claude test project**).
2. Loop de apps door:
   - **Agenda:** alleen de agenda van het Project, in de zijbalk én in het rooster. Ook "Reminders" toont alleen de takenlijst van het Project. Nieuwe afspraken komen in de Project-agenda. "Create calendar" en "Subscribe" zijn weg zolang een Project gekozen is.
   - **Taken:** alleen de lijst van het Project, ook in Today/All/Upcoming. Nieuwe taken gaan naar die lijst. "Nieuwe lijst" is weg.
   - **Notities:** alleen het notitieboek van het Project. Nieuwe notities gaan daarheen. "Nieuw notitieboek" is weg.
   - **Meet:** alleen het kanaal van het Project. Directe berichten blijven zichtbaar (die zijn persoonlijk). Bij "All Projects" staan Project-kanalen in een eigen groep "Projects". "Nieuw kanaal" is weg zolang een Project gekozen is.
   - **Drive en Docs:** openen direct op de Project-map. Bij een standaard-Project is dat de hele Team Drive. In de zijbalk staat alleen die map, onder de naam van het Project.
   - **Contacten:** alleen het adresboek van het Team.
3. Kies weer **All Projects**: alles komt terug, ook wat je zelf had verborgen (dat wordt niet overschreven).

Project-collecties (agenda, lijst, notitieboek, kanaal) hebben geen potloodje en geen verwijderknop meer. De naam en kleur volgen het Project. Een gedeelde kopie bij iemand anders houdt wel zijn potloodje.

## Wat er vannacht veranderde

- **Zijbalk-rij:** dezelfde marges als de oude accountkaart (vóór de app rail) en minder rond.
- **Filter in alle apps (C3):** zie hierboven. Gefilterd wordt op het `projectId` dat de server al op elke collectie meestuurt, dus geen eigen lijst bijhouden aan de clientkant.

Gecontroleerd: de unit-tests per app zijn groen, en in de browser heb ik Agenda, Taken, Notities, Meet en Drive met een Project bekeken, wisselen zonder herladen gecontroleerd, en teruggaan naar All Projects. De volledige apps-done-gate liep aan het eind van de nacht (uitslag onderaan).

## Keuzes die ik zelf maakte (zeg het als je het anders wilt)

- **Meet:** directe berichten blijven zichtbaar bij een Project. "Today's meetings" verdwijnt bij een Project.
- **Agenda:** "Subscribe to a calendar" verdwijnt samen met "Create calendar". Import .ics blijft.
- **Afspraak-dialoog:** de agendakeuze toont alleen de Project-agenda zolang een Project gekozen is.
- **Drive/Docs:** springen alleen naar de Project-map als je het Project wisselt, of als je de app opent op Home. Zit je al in een andere map (bijv. via een link), dan blijf je daar.
- **Contacten:** kies je zelf een ander adresboek via een link, dan blijft dat zichtbaar. Het filter verbergt ze alleen in de zijbalk en in "Alle contacten".
- **"Manage Projects"** staat nog niet in het menu: dat opent het Settings-paneel uit C4, dat nog niet bestaat.

## Testdata op je stack

- admin is (sinds gisteravond) team admin van "Team", anders zie je "Create Project" niet.
- Er bestaat een Project "Claude test project" en een taak "Claude filter check" in de lijst "Team". Mag weg.

## Nog open

- **C4:** Projects-paneel in Settings (hernoemen, archiveren, terugzetten, definitief verwijderen).
- **e2e:** één wissel over twee apps (plan C3), en de grote browser-e2e uit chunk V.
- **B5** is niet begonnen.
- Bij het samenvoegen botste `use-calendar-task-due-overlay.ts` met een nieuwere versie op main. Op `local/projects-dev` heb ik dat opgelost. Op de featurebranch komt dezelfde botsing terug zodra hij op main wordt gezet.

## Uitslag tests

- **Apps done gate:** geslaagd (typecheck, contract, Storybook-smoke, Storybook-dekking, bestandsgrootte).
  - De eerste run faalde op Storybook-dekking: de dialoog "Create Project" had nog geen story. Die is toegevoegd.
- **Alle unit- en jsdom-tests lokaal** (die slaat de gate lokaal over): 1195 bestanden, 9087 tests groen.
  - Eén label-snapshot moest bijgewerkt worden voor de nieuwe Meet-groep "Projects".
- **Overige checks:** importgrenzen, hook-grootte en dubbele code zijn allemaal groen.
