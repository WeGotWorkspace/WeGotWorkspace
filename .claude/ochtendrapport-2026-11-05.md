# Ochtendrapport: 5 november 2026

Nachtfocus: Live updates en Technical debt.
Mergeregel: groene review en CI plus een eigen browsertest, en nooit UI of productbeslissingen.

## Geland

| PR | Wat | Milestone |
| --- | --- | --- |
| #1934 | Agenda op push: wijzigingen in gedeelde agenda's in ongeveer 3 s (#1664 dicht) | Live updates |
| #1937 | Meet-chat op push: een stille chat vraagt de server niets meer; 4 s → 30 s zolang push verbonden is (#1667 dicht) | Live updates |
| #1939 | #1640: de React/Lit-splitsing in Calendar vastgelegd als bewuste keuze (alleen docs) | Technical debt |
| #1940 | #1645: rapport voor verouderde plannen en specs, plus archivering van afgeronde specs (86 mappen naar `.agents/specs/archive/`) | Technical debt |

Voor #1939 en #1940 was een browsertest niet van toepassing, omdat het alleen docs en tooling zijn.

## Wacht op jou

| PR | Waarom |
| --- | --- |
| #1938 Pop-ups in de app (#1669) | UI. Goedgekeurd op 9eb044794 en klaar in de testomgeving (zie hieronder). |
| #1941 Seintjes tussen collega's (#1662) | Goedgekeurd en getest: wijzigingen in ongeveer 0,2–0,4 s bij een directe verbinding. Niet gemerged, want de PR heeft "Decisions for Wouter" met privacykeuzes (zie hieronder). |

### Testscript #1938, pop-ups

De testomgeving draait op #1938 (9eb044794): app op http://127.0.0.1:5190, inloggen als admin of member met wachtwoord storybook-dev. Ik deed zelf een rooktest. Een DM van member aan admin in Notes gaf één pop-up rechtsonder. De DM die binnenkwam terwijl het inlogscherm open stond, gaf terecht geen pop-up. De sessie draaide alle acht stappen end-to-end. Echt van tab wisselen en minimaliseren kon zij niet nabootsen, dus stappen 1, 2, 5 en 6 voegen bij jou het meest toe.

Twee vensters:
- **Chrome = member.** Alle tabs in de stappen hieronder zijn member-tabs.
- **Safari (of een privévenster van Chrome) = admin.** Open daar Meet en de DM met Member.

"Admin stuurt een DM" betekent: verstuur in het Safari-venster een bericht en kijk daarna in Chrome wat er gebeurt.

1. Open twee tabs als member: tab 1 op Notes, tab 2 op Drive. Klik in tab 1. Admin stuurt een DM: rechtsonder in tab 1 verschijnt één melding (Meet-icoon, "Admin sent you a direct message", de tekst, "Meet"). In tab 2 gebeurt niets.
2. Ga naar tab 2. Admin stuurt een DM: de melding verschijnt alleen in tab 2.
3. Open in tab 2 Meet en daar de DM met Admin. Admin stuurt een DM: geen melding, het bericht staat in de chat.
4. Zet tab 2 terug op Notes. Admin stuurt een DM. Klik op de melding: de DM opent en de bel telt hem niet meer als ongelezen.
5. Minimaliseer Chrome (⌘M) en wacht ongeveer 5 s. Admin stuurt een DM. Haal Chrome terug: geen melding, de DM staat in de bel. Met Web Push aan krijg je alleen de macOS-melding.
6. Nu je terug bent, stuurt admin nog een DM: die geeft wel een melding.
7. Zet Instellingen → Appearance → Theme op Dark en ga terug naar Notes. Admin stuurt een DM: de melding is in donker goed leesbaar.
8. Maak het venster ongeveer 375 px smal, of kies in DevTools de iPhone SE. Admin stuurt een DM: de melding staat over de volle breedte onderaan.

### Keuzes in #1941

De sessie koos overal de voorzichtige variant. Mergen kan zoals het nu is; elke keuze kan later nog anders.

1. Een gebruiker met wie iets gedeeld is, seint niemand bij een eigen wijziging. Collega's krijgen die wijziging dan via push, in ongeveer 1,5 s. Seinen kan wel, maar dan moet de server vertellen wie de collectie nog meer deelt. Dat is een privacykeuze.
2. Bij delen met een groep gaat er geen sein uit, omdat de browser de leden niet kent. Collega's krijgen de wijziging via push.
3. Drive krijgt geen stille seintjes. Nieuws over delen en reacties gaat wel snel.
4. Na een actie die meldingen geeft, noemt de server in een nieuwe header welke gebruikers een melding kregen (maximaal 64). Daarmee komt niets nieuws aan het licht: jij veroorzaakte die meldingen zelf.
5. Meet-chat blijft dezelfde ontvangers seinen als de bestaande preview. In een groepskanaal kunnen dat ook collega's zijn die geen lid zijn. Dit verandert niet.
6. Een gewone herverbinding vertraagt een sein niet meer.

Voorstel op #1662: de wachttijd voor de lokale bevestiging verkorten tot 8 s. Dat is alleen voorgesteld, niet gebouwd.

## Auto-merge aan (landt na groene CI)

- **#1942: één gedeelde basis voor de CalDAV-opslag (#1639).** Goedgekeurd op 74e81691c en getest met 8 live specs plus CalDAV/CardDAV via curl.
  - De "Decisions for Wouter" in de PR zijn technisch, niet productmatig.
  - Er zijn twee kleine randgevallen aan de API veranderd die gebruikers niet zien: een lege `0:`-status geeft nu een diff in plaats van een 400, en ids die alleen uit cijfers bestaan blijven strings.
  - In een browser niet getest: een contact verwijderen, en delen via het deelvenster van de agenda.

## Klaargezet als voorstel

- **#1641(b), één gedeelde basis voor de labels per app.** Er verandert niets zichtbaars aan. Vannacht mocht ik zelf geen nieuwe sessie starten, dus staat er een kaart klaar die jij met één klik start.

## Niets gedaan

- **#1642 (lint-regels):** het deel uit je scope stond al op main via #1730 (29 oktober). Kandidaat 4 (importrichtingen) wacht op #1632 en #1638.
- **Niet opgepakt in Technical debt:**
  - #1641 en #1646: groot en met keuzes erin.
  - #1638: wacht op #1632.
  - #1644: vraagt een onboarding met echte mensen.
