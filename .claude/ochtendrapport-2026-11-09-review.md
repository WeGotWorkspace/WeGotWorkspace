# Review-stand 2026-11-09: Team availability (Epic #1907)

- Advisory-fix is gemerged door Wouter (main `58e706809`).
- Integratiebranch `local/1907-integration` = `197d290bb`: main + #1956 `000c02928` + #1958 `779f1ef6d` + #1963 `3d19d85fe` + #1962 `c804029d0` + #1974 `3b174418d`. Geen conflicten; typecheck groen; geen nieuwe migraties.
- Eigen smoke-test op :5190 als admin:
  - sidebar "Team availability";
  - busy-blok gearceerd, zonder titel; popover "Only busy times are shared";
  - genodigde-waarschuwing met tooltip "Busy at this time";
  - hele dag → Free + hint;
  - Instellingen: schakelaar, keuze per agenda, Team-tag met tooltip.
- Demo-data voor de review:
  - member deelt beschikbaarheid;
  - "Private dentist" op di 10 nov 10:00–11:30 (member/default).
  - Na de review opruimen: event `review-member-busy` verwijderen en de schakelaar van member uitzetten.

## Nacht 2026-11-09 → 10
- Wouter: eerst #1980 mergen, daarna de UI-PR's bijwerken; morgen de UI opnieuw checken op de integratiebranch.
- 23:xx: #1980-sessie gevraagd de blokkerende review-punten op te lossen en te mergen na goedkeuring, groene CI en eigen e2e. Hij meldt de merge-commit aan mij.
- De drie UI-sessies hebben een seintje: na #1980 main erin, conflicten oplossen, review opnieuw. Niet mergen.
- #1980-sessie bevestigd. De review vraagt meer dan de punten hierboven: 9 blokkerende punten in Contacts, Docs, Drive en Tasks, plus live-specs voor het samenvoegen in Contacts, het auteurschap in Docs en Drive offline. Die worden in 5 parallelle sporen opgelost.
- Het "licht-selectie"-punt is beslist: sky (spec `625b8f263`).
- Merge pas na goedkeuring van de exacte versie, groene CI en eigen e2e. Die sessie meldt mij de merge-commit.
- Sidebar-sessie: #1958 `a444626bb` en #1963 `e7e90419f` hebben de huidige main al binnen. Bron van de conflicten: #1970 (lege toestanden zonder Team), in `calendar-workspace.tsx`, `sidebar-section.css` en de file-size baseline. Typecheck en 943 Vitest-tests groen; de review loopt opnieuw.
- De integratiebranch blijft voorlopig op `09399ec15`. Het samenvoegen met de nieuwe main gaf dezelfde drie conflicten, dus teruggedraaid. Ik bouw hem opnieuw op zodra #1980 is geland en alle UI-PR's de nieuwe main hebben.
- #1980: alle punten uit review-ronde 3 zijn opgelost. 7825 unit-tests groen; de eigen live-e2e is groen (Contacts, Docs, Drive offline, Tasks). Auto-merge staat aan op `f2afc1768`. Hij landt zodra de review die versie goedkeurt en de CI groen is.
- Ik controleer elke 5 minuten de status van #1980. Na de merge geef ik de UI-sessies het sein.
- 00:21: review op `f2afc1768`: alle 11 eerdere punten zijn opgelost, er is één nieuw blokkerend punt in Contacts. Bij een binnenkomende wijziging tijdens het opslaan kan getypte tekst terugvallen. De #1980-sessie is gevraagd dit vannacht op te lossen, opnieuw te laten reviewen en auto-merge op de nieuwe versie te zetten.
- 00:41: review op `579eb7eb7`. Reviewer 1 keurt de Contacts-fix goed. Reviewer 2 blokkeert: de fix is te breed, waardoor een tweede wijziging van een ander apparaat tijdens hetzelfde opslaan verloren gaat. Doorgestuurd naar de #1980-sessie. Afspraak: blokkeert de volgende ronde nog op Contacts, dan blijft #1980 staan voor jou.
- #1980 staat nu op `cc199ed71`, met auto-merge aan en de review opnieuw gestart.
  - Contacts: de smallere regel van Reviewer 2 (commit van de review-bot `8982a7506`) plus een strengere test op de server-uitkomst.
  - Groen: 559 jsdom-tests, typecheck, en alle 6 live Contacts-specs.
  - Ook opgelost: shift-klik in selectiemodus voegt nu toe aan de rijen die met Cmd zijn gekozen.
  - Voor jou blijft liggen: `archiveSuggestion` legt de reviewer vast als auteur van het archief. De keuze is tussen de geschiedenis bewaren en de juiste auteur noemen.
- 02:12 review op `cc199ed71`: **#1980 is niet gemerged en blijft staan voor jou** (zoals afgesproken).
  - Reviewer 1 keurt goed.
  - Reviewer 2 blokkeert opnieuw op Contacts. Een opslag die in de wachtrij staat tijdens een trage opslag stuurt een oude momentopname (`use-contacts-edit-autosave.ts`, `send`). Zo overschrijft een eerdere notitie van een ander apparaat een nieuwere. Voorgestelde fix: bij `send` de nieuwste draft opslaan en die op `sendingRef` vastleggen.
  - Dit is de derde ronde op hetzelfde Contacts-mechanisme (gelijktijdig bewerken op meerdere apparaten). Het is een randgeval, geen gewone flow.
  - Er loopt geen nieuwe ronde. Auto-merge staat nog aan, maar het oordeel CHANGES_REQUESTED houdt hem tegen.
- Gevolg voor #1907: de UI-PR's hebben geen nieuwe main gekregen en de integratiebranch staat nog op `09399ec15` (main `58e706809` + alle UI-PR's). **De UI op :5190 is bekijkbaar, maar zonder de suite-UI-norm van #1980.**
- Keuzes voor jou:
  1. de Contacts-blokkade accepteren als follow-up issue en #1980 mergen;
  2. nog één fix-ronde laten doen;
  3. #1980 opsplitsen: Contacts-merge apart, de rest landt.
  Daarna draaien de UI-sessies main erin en bouw ik de integratiebranch opnieuw op.

## 10 nov, 12:06: integratiebranch opnieuw opgebouwd (door de overzichtssessie)
- `local/1907-integration` = `04b6ac5c4`: de huidige main `f13487298` (incl. #1969 Teams-rename en de admin-rol-migratie) + de laatste heads van #1956, #1958, #1963, #1962, #1974 en #1979. #1980 is nog niet gemerged, dus de nieuwe suite-vormgeving zit er niet in.
- Ik heb de API (:9090, migratie gedraaid) en de app (:5190) opnieuw gestart.
- Smoke-test als admin:
  - de sidebar "Team availability" toont Ada, Alan, Grace en Member;
  - het busy-blok van member staat op di 10:00–11:30;
  - de popover toont "Only busy times are shared";
  - geen consolefouten.

## 10 nov, 16:10: integratiebranch op main mét #1980
- `local/1907-integration` is nu `7e3113f20`. Die bevat main `82e131b9d` (met #1980) plus #1956 `b4dbad856`, #1962 `6fdc874f1`, #1958 `2b331dda1`, #1963 `29fe7c951`, #1974 `faea18ded` en #1979 `a33129561`.
- Eén conflict, in `calendar-app.tsx` (#1962 tegen #1958), opgelost zoals eerder: beide beschikbaarheidsbronnen blijven.
- Typecheck groen; 977 calendar-tests groen. De migraties staan op versie 88; :5190 en :9090 draaien.
- Smoke-test als admin in de nieuwe stijl:
  - sidebar-bolletjes: Ada paars, Member lime;
  - busy-blokken van Ada en Member op dinsdag;
  - de popover van Member;
  - Settings → Availability;
  - geen consolefouten.
- Testscript: `.claude/testscript-1907-ui-2026-11-10.md`.

## 10 nov: UI goedgekeurd door Wouter ("ui approved")
- Wijzigingen na Wouters UI-check:
  - My calendars, Team availability en Reminders hebben een bolletje voor alles aan/uit en een inklappijltje;
  - het bolletje is vol als hij aan staat;
  - geen avatars meer in de sidebar.
- Nieuwe heads: #1958 `fe36103f6`, #1963 `a2d969437`.
- Integratie `d923c702d`:
  - typecheck groen, 1069 tests groen;
  - smoke-test groen: alles aan/uit, "mixed", Reminders inklappen, 0 avatars, Settings laadt, schone console.
- De overzichtssessie regelt het landen.
- Follow-up: spec #1979 noemt nog "sidebar avatar" in de kleurregel. Na het landen een kleine spec-PR maken.
- Na CI hook-size-fix: #1958 `05f81e73e`, #1963 `da6572e0f`; integratie `44c8cdb8d` (verschil met de geteste versie alleen `hook-size-baseline.tsv`).
