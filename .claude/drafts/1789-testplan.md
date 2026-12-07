# Testplan #1789 + #1785 — meldingen via live updates

**Wat je test:** een nieuwe melding in de bel komt binnen ongeveer 3 seconden binnen, in plaats van na maximaal 15. Per browser haalt maar één tab hem op en bevestigt hem.

#1789 bouwt op #1785, dus je test ze samen. #1660 en #1671 zitten er al in, want die staan op main.

## Klaarzetten

- **Omgeving:** #1789 draait apart, vanuit de worktree `1661-push-hub` (commit `511c0387d`: bijgewerkt met main, inclusief de fix voor stap 5). De gewone testomgeving op :5190 is intussen in gebruik voor Drive.
  - App en API samen: http://127.0.0.1:9181. Dit is een productie-build van de app, met eigen database.
  - Draait al. Het hulpscript stuurt standaard naar :9181.
- **Inloggen:** als `admin`, wachtwoord `storybook-dev`.
- **Melding sturen:** dat doet `member` met het hulpscript:

  ```bash
  .claude/drafts/send-dm.sh
  ```

  Elke run zet één nieuwe melding in admin's bel. Het script gaat via de server, net als een collega in een andere browser. Er loopt dus geen WebRTC-snelweg mee, en wat je ziet komt echt via push.
- **Let op, macOS:** een venster dat helemaal achter een ander venster ligt, telt voor Chrome als "verborgen". Wil je "zichtbaar" testen, zet de vensters dan **naast elkaar**, niet over elkaar.

Bij elke stap staat hoe ik hem zelf heb gedraaid en wat ik zag.

## 1. Twee zichtbare vensters

1. Open de app in **twee vensters naast elkaar**, bijvoorbeeld Notes. Open in beide de bel.
2. Open in één venster DevTools → Network, filter `notifications`.
3. Draai `send-dm.sh`.

**Verwacht:**
- Binnen ongeveer 3 s staat de melding in **beide** bellen.
- Over beide vensters samen is er precies **één** `GET notifications?unread=1` en **één** `POST …/local-ack`.

**Zelf gedraaid:** 5 keer, met de live-test en mijn eigen script. Tijd 1,5–2,4 s; telkens 1 GET en 1 ack.

## 2. Een venster herladen

1. Herlaad één van de twee vensters en open de bel weer.
2. Draai `send-dm.sh`.

**Verwacht:** weer binnen ongeveer 3 s in beide bellen, en weer 1 GET en 1 ack.

**Zelf gedraaid:** 3 keer, 2,9 s.

## 3. Alles verborgen, daarna terug

1. Minimaliseer **beide** vensters.
2. Draai `send-dm.sh` en wacht 30 s.
3. Haal één venster terug.

**Verwacht:**
- Zolang alles verborgen is, wordt er niets bevestigd. Daardoor kan de push naar je telefoon of het OS nog gewoon komen.
- Het venster dat terugkomt, laat de melding direct in de bel zien en bevestigt hem één keer.

**Zelf gedraaid:**
- tijdens het verbergen: 0 acks in 40 s;
- de verbinding vroeg in die tijd 1 keer in plaats van elke 3 s;
- na terughalen stond de melding er binnen 0,6 s, met 1 ack.

## 4. Het venster met de verbinding verbergen

1. Zet twee vensters naast elkaar.
2. Minimaliseer het venster dat de verbinding heeft. Te zien in DevTools → Network: alleen dat venster stuurt elke 3 s `jmap/events/*/state/0`.

**Verwacht:**
- Het andere venster neemt de verbinding binnen een seconde over.
- Daarna `send-dm.sh` draaien: de melding staat binnen ongeveer 3 s in de bel van het zichtbare venster.

**Zelf gedraaid:** in beide richtingen. Overname direct, melding na 2,3 s, 1 GET en 1 ack.

## 5. Nieuw venster openen terwijl het venster met de verbinding al verborgen is

1. Open één venster met de app en minimaliseer het.
2. Open een **nieuw** venster met de app en laat het zichtbaar.
3. Draai `send-dm.sh`.

**Verwacht:** het nieuwe zichtbare venster neemt de verbinding meteen over. De melding staat binnen ongeveer 3 s in de bel, met 1 GET en 1 ack.

**Zelf gedraaid:** 2 keer na de fix (commit `33badfab0`). Overname binnen 0,7 s, melding na 2,0 en 2,3 s, 1 GET en 1 ack. Vóór de fix duurde dit ongeveer 23 s.

**Wat er mis was:** een nieuwe tab meldde zich aan voordat de browser zijn "ik ben zichtbaar"-lock had toegekend. Het verborgen venster zag daardoor geen zichtbare tab en hield de verbinding. Nu zegt de tab in zijn aanmelding zelf of hij zichtbaar is.

## 5b. Drie vensters: een tweede verborgen venster staat al in de rij

1. Open twee vensters met de app en minimaliseer ze allebei. Eén heeft de verbinding, het andere wacht.
2. Open een **derde** venster en laat het zichtbaar.
3. Draai `send-dm.sh`.

**Verwacht:** het derde venster neemt de verbinding binnen ongeveer 1 s over. De melding staat binnen ongeveer 3 s in de bel, met 1 GET en 1 ack.

**Zelf gedraaid:** 2 keer. Het wachtende venster kreeg de verbinding steeds heel even en gaf hem binnen ongeveer 0,15 s door. Melding na 2,3 en 2,5 s, 1 GET en 1 ack. Dit is het geval uit de laatste review op #1785. De tests ervoor staan in #1835.

## 6. Push geblokkeerd: de gewone poll vangt het op

1. DevTools → Network → rechtsklik → *Block request URL*, patroon `*jmap/events*`.
2. Herlaad, open de bel en wacht 10 s.
3. Draai `send-dm.sh`.

**Verwacht:** de melding komt toch, binnen 15 s.

**Zelf gedraaid:** 7 s.

## Niet getest

- **Offline en weer online in de bel zelf.** Op deze dev-server toont de app zodra je offline gaat een foutscherm ("Could not load live notes") in plaats van de app. In het netwerkverkeer zag ik wel dat de bel binnen 0,1 s na het weer online komen de melding ophaalt en bevestigt. Offline testen kan alleen goed op de productie-build (:4190).
- **Safari en Firefox.**
- **Een tab die in een Meet-gesprek zit.**
- **De OS- of telefoonpush zelf.**
- **Chrome's trage timers na 5 minuten verborgen.**
