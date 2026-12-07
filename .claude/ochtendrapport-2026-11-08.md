# Ochtendrapport 2026-11-08: Team availability (Epic #1907)

## Spec-PR #1932
- Twee extra rondes op de review-punten:
  - `1eb7899`: CalDAV-antwoord teruggeknipt naar het gevraagde venster, periodes over de weekgrens in beide weken, revisieregel, volgorde van de koppen.
  - `363ede0`: een CalDAV-venster dat meer dan 54 weken raakt geeft `3.7`; periodes alleen in weken die echt zijn opgehaald; dubbele blokken één keer tekenen.
- De issues #1909 en #1910 zijn mee bijgewerkt.
- De review-loop keurde `363ede03d` goed zonder openstaande punten. Auto-merge staat aan, vastgepind op die commit.
- Status: **gemerged** op 2026-11-08 01:30 UTC (`64af789ed`). De spec staat nu op main.

## Bouwsessies
| Sessie | Taken | Mag mergen? | Status |
|---|---|---|---|
| avail-api | #1908 → #1909 → #1913 | ja (geen UI) | #1955 (A, naar main), #1959 (B, draft, gestapeld op A), #1961 (F, draft, gestapeld op B) |
| avail-editor-ui | #1927 → #1614 | nee, wacht op jou | #1956 (G, goedgekeurd door beide reviewers), #1962 (H, gestapeld op B, eigen e2e 11/11 tegen de echte server) |
| avail-sidebar-ui | #1910 → #1911 | nee, wacht op jou | #1958 (C, gestapeld op B), #1963 (D, gestapeld op C) |

De mock-commit van #1909 (`6fd372503`) is om 23:4x doorgegeven aan beide UI-sessies.

## Wacht op jou
- Alle UI-PR's: screenshots en testscript staan in elke PR.
- #1912 (instellingenscherm) is niet gebouwd; die wacht op #1923.
- Keuzes die de sessies zelf maakten, staan per PR onder "Decisions to review".

## Nachtlog
- 23:45: auto-merge op #1932 aangezet (`363ede03d`).
- 00:24 UTC: #1932 staat als eerste in de merge-wachtrij. De CI-run daarvoor wachtte om 00:58 nog op een runner (veel PR's tegelijk).
- 01:30 UTC: #1932 gemerged.
- 09:15 CET:
  - #1955 goedgekeurd op `677824ad0`; de API-sessie test opnieuw en landt hem.
  - De UI-PR's #1956, #1962, #1958 en #1963 zijn goedgekeurd en hebben groene CI; ze wachten op jouw review.
- Later:
  - #1955 viel twee keer uit de merge-wachtrij door storingen aan de kant van GitHub in de Security-workflow (een Gitleaks-download gaf 504, SARIF-uploads mislukten). De code-checks waren groen. De API-sessie wacht op een nieuwe Security-run en zet hem dan opnieuw in de wachtrij.
  - #1961 (F) is gepusht als `e412f9a7` met de TeamColleagues-docsfix; die wacht nog op B (#1959).

## 2026-11-09: Apple Calendar-test van de security-fix (lokaal)
- Opzet: test-stack :9090 met de fix erop, via een lokale HTTPS-proxy op :9443 (mkcert-certificaat), account `admin` toegevoegd door Wouter.
- Werkt:
  - account laden;
  - aanmaken, wijzigen en verwijderen in Apple, en server → Apple na verversen;
  - beschikbaarheid opvragen: schakelaar uit → `3.7`, aan → alleen tijden, geen titels;
  - uitnodiging bezorgd in de inbox van member;
  - admin krijgt 403 op de inbox van member;
  - acceptatie van member komt terug bij admin (`PARTSTAT=ACCEPTED`).
- Alle antwoorden aan Apple waren 2xx/207.
- Bekend, bestond al vóór de fix: Apple meldt een probleem met "availability" in Accounts. Wij ondersteunen die eigenschap niet (404). Klein follow-up-punt.
- Incident: Apple-autocomplete maakte van `member@localhost` een echt contact. Teruggedraaid, niets verstuurd, geen ATTENDEE opgeslagen. Uitnodigingen daarna via curl en de web-app getest.
- Opgeruimd: alle GHSA-testafspraken bij admin en member, plus de inbox-items.
- Optioneel: tweede account `member` in Apple voor de ontvangerskant.
- Ontvangerskant, met tweede account `member` in Apple (toegevoegd door Wouter):
  - uitnodiging van admin verschijnt bij member onder het meldingen-icoon;
  - accepteren in Apple → admin krijgt `PARTSTAT=ACCEPTED;SCHEDULE-STATUS=2.0`;
  - de proxy logt nu per verzoek de gebruiker en markeert verzoeken op paden van een ander account. Apple deed dat bij geen van beide accounts. Het enige zo'n verzoek was mijn eigen controle (admin op de inbox van member → 403);
  - Apple zette bij het inloggen de standaardagenda van member voor uitnodigingen op Home. Dat is verwacht gedrag;
  - opgeruimd: beide kopieën en de inbox-items; de schakelaars staan uit.
