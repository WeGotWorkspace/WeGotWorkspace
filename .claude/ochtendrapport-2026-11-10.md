# Ochtendrapport: 10 november 2026 (stand 11:30)

Opdracht: import/export uit Pioneer programme op één integratiebranch (`integration/import-export`), en Technical debt oppakken zodra #1980 geland is.

## In één oogopslag

| | Klaar op de integratiebranch | Goedgekeurd, nog niet gemerged | Nog bezig |
| --- | --- | --- | --- |
| **Import/export** | Notes-import (#1986), Tasks-import (#1989), Calendar-melding over taken (#2002) | Word → Markdown in Drive (#1990), Download als Word (#1987) | Word-import vanaf Docs home (#1993, draft), uitleg voor Google-gebruikers (#1997, draft), Download als PDF (#1617, nog geen PR) |
| **Technical debt** | – | 11 PR's naar main, allemaal goedgekeurd en groen | Ze wachten op #1980 |

**Wat blokkeert:**
- **#1980**, de suite-UI. Er staat "changes requested" op en de laatste update was vanochtend 05:24. Tot die landt, mergt geen enkele Technical debt-PR.
- **De integratiebranch loopt 36 commits achter op main.** Sinds gisteravond landden de Teams-PR's #1960, #1969 en #1972. Vóór jouw test merge ik main erin.

## Import/export: wat je kunt testen

Op de integratiebranch staan nu:

1. **Notes: Markdown importeren** (#1986, voor #1623). Je vindt het onder de primaire knop in de sidebar, met meerdere bestanden tegelijk.
   - De `title` uit de front matter wordt de titel van de note. Daarna valt hij terug op de eerste H1 en dan op de bestandsnaam.
   - Tags uit de front matter worden labels.
   - Base64-afbeeldingen gaan naar Drive, in `.attachments/note-<uid>/`.
   - Ging er iets mis, dan blijft de dialoog open met een lijst per bestand. Ging alles goed, dan krijg je alleen een toast.
2. **Tasks: ICS importeren** (#1989, voor #1624). Dit werkt net als bij Calendar, maar dan voor taken, naar een bestaande of een nieuwe lijst.
   - Dubbele taken worden gemeld en niet overschreven.
   - Afspraken in het bestand worden overgeslagen, met de melding "Import them in Calendar".
3. **Calendar meldt overgeslagen taken** (#2002): "N tasks were skipped. Import them in Tasks." Een bestand met alleen taken maakt geen lege agenda meer aan.

Elke PR is door de reviewbot goedgekeurd op de exacte versie, CI was groen en de sessie deed zelf een browsertest. Daarin zaten verversen en een tweede tab. Mislukte en weer opnieuw geprobeerde imports zijn ook getest.

**Nog niet getest:** telefoonlayout, Safari en Firefox.

## Keuzes voor jou

### Notes (#1986)
1. **Afbeeldingen in een gedeeld persoonlijk notitieboek:** anderen zien daar nog een kapot plaatje. De server deelt de verborgen `.attachments` alleen met lezers van een Doc, niet van een note. Een notitieboek van jezelf of van een Team werkt wel. Om dit op te lossen moet de server de rechten van de note laten overnemen. Dat is een rechtenwijziging, dus die is 's nachts niet gedaan.
2. Als je een note verwijdert, blijft de map met afbeeldingen nog staan.
3. De front matter leest alleen `title` en `tags`, met een eigen kleine lezer zonder extra library.
4. Afbeeldingen via HTML-`<img>` en reference-style links blijven als tekst staan.

### Tasks (#1989)
1. Is er iets te melden, dan blijft de dialoog open met een resultaatstap. Calendar toont alleen een toast.
2. Een lijst die voor de import is aangemaakt, blijft staan als de import mislukt. Er wordt niets weggegooid zonder te vragen.
3. Offline staat de actie uit, met een korte reden erbij.

### Word → Markdown (#1990, nog niet op de branch)
1. **`.gdoc` is alleen een link** naar het document bij Google, zonder tekst. Dat klopt, de sessie heeft het gecontroleerd. De actie legt uit: download het document in Google Docs als Word en upload dat. Er wordt niets aangemaakt.
2. De Docs-lijst toont nu ook Word-bestanden en Google-links, zodat de actie bereikbaar is. Ze openen niet in de editor.
3. Het rapport over wat niet meekwam, toont maar één keer. Na verversen is het weg.
4. **Snelheid:** de testbestanden gaan in ongeveer 1 s. Een zwaar opgemaakt bestand van bijna 2 MiB kan zo'n 27 s duren, en dat zit bijna helemaal in de Markdown-stap. Tijdens het omzetten staat er een voortgangsmelding.
5. **mammoth** (BSD-licentie) heeft één hoofdmaintainer. Hij is wel volwassen, veel gebruikt en recent uitgebracht. De converter zit achter één module, dus vervangen kan.
6. De licentiecheck staat nu een paar samengestelde licenties toe van libraries waar mammoth op leunt (jszip MIT-of-GPL, pako MIT+Zlib).

### Word-import vanaf Docs home en Google (#1993, #1997, drafts)
1. Tekstuitlijning kan een Doc niet opslaan. Het rapport noemt die dus.
2. Paginaovergangen blijven behouden.
3. Voorgestelde wijzigingen uit Google gaan erin als geaccepteerd.
4. Het Google-testbestand is nagebouwd, niet uit een echte Google-account geëxporteerd. Een echte export kun je er later overheen zetten.

### Download als Word (#1987)
1. Voorgestelde wijzigingen worden geëxporteerd als geaccepteerd. PDF en Print doen straks hetzelfde.
2. Afbeeldingen van externe websites worden niet opgehaald. In het bestand staat dan een link `[Image: …]`.
3. Download staat in het menu direct na Print.

## Technical debt: klaar, wacht op #1980

Elke PR hieronder is goedgekeurd door de reviewbot, met groene CI en een browsertest. Niets is gemerged, want #1980 moet eerst.

| Onderwerp | PR's | Stand |
| --- | --- | --- |
| **#1632 + #1638** importregels en importcycli | #1984 (waarschuwingsregel), dan de reeks #1988 → #1992 → #1994 → #1995 → #1996 → #1998 → #1999 | Alle apps in de browser gecontroleerd. De conflicten met #1980 (29 bestanden, alleen importregels) zijn al met een script opgelost in een proefmerge. |
| **#1641b** gedeelde labels | #1985 | Een test bewijst dat geen enkele zichtbare tekst verandert |
| **#1646** één foutvorm | #1991 (server), #2001 (apps) | Dezelfde foutteksten als op main. #1646 blijft open voor een productkeuze (zie hieronder). |

**Mergen wordt traag.** Main accepteert alleen PR's die bijgewerkt zijn met main. Na elke PR in de reeks moet de volgende dus main binnenhalen en opnieuw door review.

**Keuzes voor jou:**
- **#2000** (CI laten falen als een verkeerde import groeit) staat in draft. Kies tussen nu al laten falen, of pas als het aantal nul is.
- `workspace-shell` en `workspace-app` tellen nu als bouwstenen, niet als schil. Dat is makkelijk terug te draaien.
- **Fouten (#1646):**
  - Wanneer toon je een toast, wanneer een melding in het scherm? Dat vraagt een productronde.
  - Meet kan ruwe codes als `forbidden` aan gebruikers laten zien.
  - Voorstel voor #1634: realtime-fouten 4xx niet meer loggen, 5xx wel.

## Losse dingen die de sessies vonden

- **Calendar:** een import tijdens het eerste laden meldt "Could not import event.", terwijl de afspraak wel is opgeslagen. Dat komt door een databaseconflict dat ook bij het eerste laden van Calendar optreedt. Het bestond al vóór deze PR's. Er staat een voorstelkaart klaar.
- **Flaky test** `collection-check-now.test.ts`: voorstelkaart.
- **Notes en Docs** met afbeeldingen loggen React `flushSync`-fouten van de verwijderknop van een afbeelding. Dat bestond al.
- **Notes:** Markdown-bestanden op de lijst slepen is als voorstelkaart klaargezet.

## Wat ik nu doe

1. De sessies voor Word → Markdown (#1990) en Word-export (#1987) laten mergen. Beide zijn goedgekeurd, maar de sessies staan stil.
2. Main in `integration/import-export` mergen, met de Teams-wijzigingen.
3. Daarna kun je testen op de integratiebranch. Zodra jij akkoord bent, gaat er één PR naar main met een "Closes" voor #1623, #1624, #1983, #1618 en de rest.
