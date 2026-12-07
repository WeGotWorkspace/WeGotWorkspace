# Push notification maturity — nachtrapport 28 → 29 oktober

Wat je vannacht toestond: bugs (en #1702) zelf fixen, wachten op de CI-review, lokaal in de browser testen, en dan in de merge-wachtrij zetten. #1606 en #1608 alleen uit draft halen, niet mergen. CI-monitor (Auto-fix) stond vannacht aan op #1651 en #1702; **zet hem vanochtend weer uit** (of vraag het mij).

## Stand per PR

| PR | Issue | Stand | Wat ik deed |
|---|---|---|---|
| #1652 | #1601 verzendrij | **gemerged** 28-10 23:26 | — |
| #1647 | #1602 oude sleutel | **gemerged** 28-10 23:43 | e2e getest samen met #1651 |
| #1651 | #1603 logging | **gemerged** 29-10 00:09 | e2e getest bovenop #1652 + #1647, zie onder |
| #1702 | #1605 alleen zichtbaar venster | **gemerged** 29-10 | main is erin gemerged (door jouw account, 23:44, conflict goed opgelost); e2e opnieuw gedraaid op die code: alles geslaagd |
| #1729 | #1606 push per app | **ready for review**, wacht op jouw iPhone-test (afgesproken 29-10) | twee reviewrondes, alle punten opgelost (`91e847b3b`); desktop-e2e door mij gedraaid, alles geslaagd (zie onder) |
| #1723 | #1608 testmatrix | **gemerged** 29-10 22:11 | resultaten van vannacht toegevoegd (run M2), approved op `25099c878` |
| — | #1670 meeting started | niet gestart | wacht op #1668 en #1669 (geen PR) |

## e2e-test #1651 (met #1652 en #1647), 28 okt ~22:00

Chrome for Testing, echte push via FCM, member ontvangt, admin stuurt een DM, app-tab gesloten.

1. App dicht, DM: één OS-melding met de tekst van het bericht. ✅
2. VAPID-sleutels opzij gezet (sweep maakt nieuwe): FCM antwoordt 403. In het log: `vapid_send_rejected` (status 403, host, reden) op warning, en één `vapid_sweep_failures`-samenvatting; de CLI meldt "push send(s) failed". ✅
3. Geen enkel endpoint-pad in het log (grep = 0). ✅
4. Afgewezen abonnement opgeruimd (#1652). ✅
5. App opnieuw geopend: DELETE van het oude endpoint (204), POST van het nieuwe (201), één rij (#1647). ✅
6. Volgende DM komt weer als OS-melding aan. ✅

Observatie (geen fout in onze code): in een gloednieuw Chrome-profiel kwam de allereerste push niet op het scherm; Chrome verving dat eerste abonnement direct. De oude rij gaf bij de volgende sweep 410 en werd opgeruimd. In een bestaand profiel kwam elke push aan. Opgenomen in de testmatrix om op echte Chrome op te letten.

## e2e-test #1729 (push per app), 29 okt ~00:35, commit `4c82fcbd9`

Chrome for Testing, echte push via FCM, test-installatie op #1729. De #1606-sessie mocht de gedeelde test-installatie niet omzetten (verzoek kwam van mij, niet van jou); daarom heb ik deze stappen zelf gedraaid.

| Stap | Resultaat |
|---|---|
| Browsertab op `/docs` meldt zich aan met scope `/`, server bewaart `/`, IndexedDB `["/"]` | ✅ |
| iPhone-app voor Docs (nagebootst: `navigator.standalone = true`) meldt zich aan met `/docs` | ✅ (nagebootst) |
| Vier meldingen (Docs, Map→`/drive`, Chat, Agenda), app dicht, echte sweep: Docs-app krijgt **alleen** "Docs test", klik-adres `/docs?file=report.md` | ✅ |
| Uitloggen en opnieuw inloggen in die app: wordt niet `/`; na inloggen staat de rij op "onbekend" (krijgt alles tot de volgende start vanuit Docs) | ✅ |
| Gewone tab op hetzelfde abonnement verbreedt naar `/`; daarna komen alle vier meldingen binnen | ✅ |
| (na fix `91e847b3b`) iPhone-app gestart op `/docs`, dan harde navigatie naar `/calendar` (zoals een klik in de bel) en herladen op `/`: blijft `/docs`; daarna nog steeds alleen "Docs test" | ✅ (nagebootst) |
| Geïnstalleerde app op desktop blijft `/` | ⚪ niet na te bootsen in Chrome for Testing (weergave "standalone" ging niet aan); alleen de unit-test |
| Een echte OS-melding aanklikken, en alles op een iPhone | ⚪ kan ik niet; dat blijft voor jou |

Observatie: na uitloggen en inloggen in de Docs-app land je op de suite-start `/`, niet terug in Docs (bestaand gedrag, niet van deze PR).

## Log van de nacht

- 22:10 #1651 in de wachtrij, CI-monitor aan op #1651 en #1702. #1702 uit de wachtrij (was "unmergeable").
- 22:15 De monitor meldde een review-opmerking op #1702 (wrapper `sendLocalAck` overbodig). Die was oud en al verwerkt in `6ee77dba9`; thread beantwoord en gesloten, geen push.
- 22:25 #1723 (testmatrix) kreeg run M2 (P3 en P7 geslaagd in Chrome) en is uit draft gehaald, zodat de review-loop draait. Niet in de wachtrij gezet.
- 23:10 #1652, #1647 en #1651 zijn gemerged. Op #1702 had jouw account om 23:44 (lokale tijd) al main gemerged en draft→ready gezet; de doc-tekst van #1652 staat er goed in. Test-installatie op #1702 (`ac83611f4`) gezet en de browsertest opnieuw gedraaid: stap 1, 2, 3, 4a, 4b, 6, 7 geslaagd (4a eerst fout door mijn testscript, member zat niet in het gesprek; overgedaan via New meeting → Meet).
- 00:48 Fix voor het startpad (`91e847b3b`) getest in de browser: alles geslaagd, ook de eerdere #1729-stappen opnieuw. #1729 uit draft gehaald. Test-installatie staat op #1729.
- 00:40 Tweede review van #1729: alle zes punten opgelost en getest (vitest 158, phpunit 49 groen). Nieuw gat: in een iPhone-app telt elke harde navigatie (klik in de inbox naar een andere app, herladen na een app-update) als nieuwe start, waardoor de Docs-app alsnog agenda- of alle meldingen kan krijgen. Teruggestuurd: startpad per venster bewaren in sessionStorage.
- 00:20 Onafhankelijke review van #1729 (push per app). Blokkerend: in een losse iPhone-app maakt uitloggen of een verlopen sessie de scope voorgoed `/` (alle meldingen). Verder: scopes kwijt na sleutelwissel; op desktop/Android versmalt een geïnstalleerde app het gedeelde abonnement (in strijd met de afspraak "alleen iOS"); Drive-meldingen gaan naar Docs. Alles teruggestuurd naar de #1606-sessie met de oplossing; geen productkeuzes opnieuw geopend.

## Avond 29 oktober: issues zonder UI

Jouw opdracht: alle open issues zonder UI zelf fixen, CI groen, review-loop approval, lokaal e2e, dan zelf mergen. #1668 bouwen; #1669 (toasts) en #1670 wachten; #1729 wacht op jouw iPhone-test.

Verdeling met de andere sessies (om dubbel werk te voorkomen):
- Pioneer-sessie houdt #1675, #1676, #1773, #1779 (bouwen op #1772) en de PR's #1747, #1749, #1770, #1772, #1774, #1781.
- Deze sessie: #1661 (push-hub, nodig voor #1668), #1668, #1677, #1490.

| Issue | Sessie | Stand |
|---|---|---|
| #1661 push-hub in de browser | push-hub-1661 | PR #1785 ready, CI groen, review-bot bezig |
| #1668 bel op push | push-hub-1661 (gestapeld op #1785) | PR #1789 ready, CI groen, review-bot bezig |
| #1677 live e2e en het verzoekbudget | live-e2e-budget-1677 | PR #1793 approved, CI groen (27 checks), **in de wachtrij** (positie 3). Lokaal: hele live-tier met deze PR 0× 429 (40 geslaagd, 2 faalden ook al op main). Productielimiet blijft 600/min; alleen een reset-commando voor testaccounts dat buiten een lokale checkout weigert (getest) |
| #1490 flaky Meet-test | meet-flake-1490 | **gemerged** (#1784, 30-10 00:32). Alleen tests, geen browser-e2e nodig. `apps-coverage` draait niet op PR's, pas in de wachtrij/main |

### Log
- ~21:30 #1723 in de wachtrij gezet. Issues verdeeld met de Pioneer-sessie. Drie sessies gestart.
- Jouw verduidelijking ("je hebt permissie om prs uit draft te halen") doorgegeven aan alle drie de sessies, plus: niet stoppen met wachten, maar CI op de achtergrond afwachten.
- ~23:10 #1784 approved; `gh pr merge` gezet (gaat de wachtrij in als de laatste checks groen zijn). Pioneer-sessie neemt #1773 en #1779; #1676 bleek al gesloten (opgelost door #1736).
- #1784 in de merge-wachtrij, alle checks groen. Bewijs vooraf: 53 coverage-runs sinds #1485 zonder time-out, maar de DM-case zat in 21 van de 53 runs boven 3 s (max 3,9 s). Na de wijziging lokaal 4,0 s → 2,0 s voor het hele bestand. Het eerste CI-getal komt pas na de merge op main (coverage draait niet in de wachtrij). Klein punt van de bot (commentaar verplaatsen) blijft liggen door de wachtrij-lock.
- #1793: twee live-tests falen ook op main, niet door deze PR: calendar-offline-week-event (#1675, Pioneer-sessie) en notes-offline-sync "background save clears its pending dot" (ook in de nightly van 29-10; geen issue gevonden, doorgegeven aan de Pioneer-sessie).
