# Pioniers-bugs (nacht 27→28 okt) — testscript

Per PR: wat het moet doen, hoe je het als gebruiker test, en wat de PR zelf al als "bekend/buiten scope" noemt.
#1673 en #1674 staan in `wave-0-testplan.md`.

Wisselen van PR in de testomgeving: `.claude/test-pr.sh <nummer>` (app :5190, API :9090).
Nodig: twee accounts (admin + member), een groep met teammap, een Doc met een paar comments.

Volgorde: #1680 en #1707 raken allebei `DriveService.php`. #1706 raakt hetzelfde JMAP-bestand als #1680. Merge #1680 eerst; de andere twee moeten daarna waarschijnlijk alleen rebasen.

---

## #1680 — comments blijven bij hun document (#1612) en worden heel of niet opgeslagen (#1611)

**Moet:** comments verhuizen mee als je een Doc hernoemt, verplaatst of verwijdert, ook vanuit Finder (WebDAV). Een comment wordt nooit half opgeslagen.

- [ ] Doc met 2 comments → in Drive hernoemen → openen: comments er nog.
- [ ] Hetzelfde Doc in Drive naar de teammap slepen → member opent het daar: comments zichtbaar.
- [ ] Finder → Verbinden met server (WebDAV) → Doc naar een andere map slepen → in Docs openen: comments er nog.
- [ ] Hele map met dat Doc verplaatsen in Finder → comments er nog.
- [ ] Doc in Finder verwijderen → nieuw bestand met dezelfde naam maken → openen: **geen** oude comments.
- [ ] Doc openen in een Office-app via de netwerkschijf, opslaan → comments er nog (Office slaat op via een tijdelijk bestand).
- [ ] Comment plaatsen met DevTools op "Slow 3G", meteen nog eens klikken / verversen → precies één comment, geen lege thread.

**Bekend/geaccepteerd:** via WebDAV kun je niet van je persoonlijke map naar een groepsmap verplaatsen (bestaande regel; de comments blijven dan gewoon staan). Een ster gaat nog steeds verloren bij een Office-opslag via WebDAV. Kopiëren neemt comments niet mee.

---

## #1705 — geen dubbele notitie als je een tab sluit tijdens het aanmaken (#1514)

**Moet:** alleen tests; het gedrag zat al in main. Even nalopen dat het in de app ook zo is.

- [ ] Notes openen, DevTools → Network "Offline", nieuwe notitie typen, tab sluiten.
- [ ] Nieuwe tab, online → precies één notitie, met je tekst.
- [ ] Hetzelfde maar dan met "Slow 3G": nieuwe notitie, direct tab sluiten → heropenen: één notitie.

**Bekend, niet opgelost (gevonden door de sessie):**
1. **Een titel die je typt terwijl het aanmaken nog onderweg is, raakt kwijt.** Dat is dataverlies (geen duplicaat). Te testen: "Slow 3G", nieuwe notitie, meteen titel typen → na het opslaan is de titel weg? Verdient een eigen bug-issue.
2. Op MySQL kan een verloren race even een 500 geven; de outbox probeert opnieuw en krijgt dan 200. Geen duplicaat.

---

## #1706 — Docs merkt een Drive-upload over een document op (#1517)

**Moet:** upload je in Drive een `.md` met dezelfde naam als een open Doc, dan merkt Docs dat en schrijft het je upload niet over.

- [ ] Doc openen in Docs, iets typen (autosave).
- [ ] In een tweede tab: Drive → zelfde map → ander `.md`-bestand met dezelfde naam uploaden (vervangen).
- [ ] Terug naar de Docs-tab → melding dat het document van buitenaf is gewijzigd; typen overschrijft de upload niet.
- [ ] Doc sluiten en opnieuw openen → de geüploade tekst staat erin.

**Bekend/geaccepteerd:** het lastige geval (een oud document zonder link-rij) is alleen met tests gedekt, niet makkelijk handmatig na te bootsen.

---

## #1707 — gasten zien geen upload meer die toch niet werkt (#1518)

**Moet:** een gast in een gedeelde map met uploadrecht ziet geen uploadknop, geen "Nieuw Markdown" en geen sleep-overlay. Ingelogde gebruikers merken niets.

- [ ] Als admin een map delen met uploadrecht via een gastlink.
- [ ] Gastlink openen in een privévenster → menu "Nieuw" toont alleen "Nieuwe map"; geen "Bestanden uploaden".
- [ ] Een bestand op de map slepen → er gebeurt niets (geen overlay, geen fout).
- [ ] Als admin in Drive: upload, slepen en "Nieuw Markdown" werken nog zoals altijd.

**Bekend, niet opgelost (gevonden door de sessie):** gasten kunnen ook geen map maken, hernoemen of verwijderen (die routes bestaan niet). In Docs faalt opslaan voor een gast nu met een duidelijke melding in plaats van een 405; Docs zou voor gasten alleen-lezen moeten zijn tot de upload-wachtrij (Epic #1499) er is.
