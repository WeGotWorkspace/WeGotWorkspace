# Golf 0 — testscript

Per PR: wat het moet doen, hoe je het test zoals een gebruiker, en wat de reviewers al als "bekend en geaccepteerd" hebben doorgelaten (zodat je dat niet opnieuw als bug hoeft te melden).

Testvolgorde = mergevolgorde. Na elke merge moet de volgende PR in dezelfde rij worden bijgewerkt; daarna draait de review-loop opnieuw.

1. #1657 (los)
2. #1658 → #1655 → #1673
3. #1654 → #1674
4. Push: #1647, #1651, #1652 (zie onderaan; lokaal beperkt te testen)

**Eerst beslissen (#1658):** mag een agenda-app via CalDAV (bijv. Apple Herinneringen of Thunderbird) een gearchiveerde notitie nog wijzigen?
De PR raadt aan: ja, zo laten. Een CalDAV-app is een "externe schrijver", en een weigering wordt in zo'n app een sync-fout die steeds opnieuw wordt geprobeerd.

Nodig voor bijna alles: twee accounts (admin + member), een gedeeld notitieboek en een gedeeld Doc. DevTools → Network → "Offline" om offline te gaan.

**NordVPN uit tijdens het testen.** Met de VPN aan krijgen browsers op deze Mac geen directe verbinding met elkaar: alle peers blijven op "verbinden" hangen. Dat ligt niet aan de app.

---

## #1657 — tweede tab blijft live bij (Docs/Notes-samenwerking)

**Moet:** heb je een gedeelde notitie in twee tabs open, dan ziet de tweede tab live wat een collega typt. De titel wordt nooit dubbel.

- [ ] Admin opent een gedeelde notitie in tab 1 en tab 2. Member opent dezelfde notitie in een ander browserprofiel.
- [ ] Member typt in de body en in de titel → in **beide** admin-tabs verschijnt het live, zonder te verversen.
- [ ] Admin typt in de titel van tab 2 → overal staat één titel, niet twee keer dezelfde tekst.
- [ ] Member typt eerst een tijdje; daarna opent admin pas een derde tab → die is meteen bij.
- [ ] Sluit admin-tab 1 (de "leider") terwijl member typt → tab 2 blijft updates krijgen.
- [ ] Ververs admin-tab 2 terwijl member typt → komt terug en loopt weer mee.

**Bekend/geaccepteerd:** een tab die alleen open staat, verbindt ~0,4 s later dan voorheen.
**Let op:** lukt de verbinding lokaal niet direct (ICE), dan is TURN met `forceRelay` nodig, zoals in de PR staat.

---

## #1658 — gearchiveerde notities zijn alleen-lezen (#1535, #1531)

**Moet:** een gearchiveerde notitie kun je alleen nog terugzetten, een ster geven of verwijderen. Een oude link komt in Gearchiveerd uit.

- [ ] Archiveer een notitie. Open de oude link `/notes/all/<id>` → je komt op `/notes/archive/<id>`, alleen-lezen, met Unarchive aan.
- [ ] Probeer titel, tekst en tags te wijzigen, of de notitie naar een ander notitieboek te slepen → dat kan niet.
- [ ] Hernoem een tag die zowel op gewone als op gearchiveerde notities staat → alleen de gewone veranderen, en de melding telt de overgeslagen notities.
- [ ] Ster geven, terugzetten en verwijderen werken nog.
- [ ] **Twee tabs:** notitie open in tab A, archiveer hem in tab B → tab A springt zonder verversen naar Gearchiveerd.
- [ ] **Offline:** zet tab A offline en wijzig de titel. Archiveer in tab B. Zet A weer online → de wijziging vervalt en A meldt "… was archived elsewhere".
- [ ] Zelfde als hierboven, maar ververs tab A terwijl hij nog offline is, en ga daarna pas online → geen spooknotitie, geen dubbele melding.
- [ ] **Twee accounts:** member heeft de gedeelde notitie open terwijl jij hem archiveert → bij member wordt hij alleen-lezen.

**Bekend/geaccepteerd:** terugzetten en bewerken in één API-verzoek geeft een 409. De app stuurt die altijd los, dus je merkt dit alleen bij andere API-clients.

---

## #1655 — zien wie er in de titel typt (#1534)

Test bij voorkeur ná #1657: deze PR heeft het tweede-tab-probleem gevonden en #1657 lost het op.

**Moet:** typt iemand anders in de titel, dan zie je zijn cursor en naam in zijn kleur, net als in de body.

- [ ] Member typt in de titel → admin ziet een cursor met "Member" op de juiste plek, in de kleur van member.
- [ ] Member klikt naar de body → de cursor in de titel verdwijnt. Member sluit de tab → ook weg.
- [ ] Admin typt in de titel van zijn tweede tab → in zijn eerste tab verschijnt **geen** cursor van zichzelf.
- [ ] Lange titel over meerdere regels → de cursor staat op de goede regel en positie.
- [ ] De naam is leesbaar op elke kleur (groen, geel, cyaan en oranje kregen eerst witte tekst die je slecht kon lezen).
- [ ] Ververs member midden in het typen → de cursor verdwijnt en komt terug zodra member weer typt.

**Bekend/geaccepteerd:**
- Bij een titel die zo lang is dat hij gaat scrollen, kan een cursor buiten het zichtbare deel over het label of de tags heen vallen.
- Twee accounts met dezelfde weergavenaam zien elkaars cursor niet.

---

## #1673 — geen namen meer in de tekst van een Doc (#1610, security)

**Moet:** in een Doc komt bij een suggestie geen naam of kleur meer in de tekst zelf. Wie het voorstelde staat in de thread ernaast.

- [ ] Suggest-modus: vervang een woord en maak een ander woord vet.
- [ ] Bekijk de bronweergave en kopieer tekst naar een teksteditor → alleen `data-change-id`. Geen naam, geen `style`.
- [ ] Download het Doc (Markdown) en open het bestand → nergens een naam.
- [ ] De suggestiekaart toont je naam, de tijd en een kleur. Na verversen nog steeds.
- [ ] Member opent hetzelfde Doc → ziet bij jouw suggestie jouw naam.
- [ ] Reageer op een suggestie en geef een reactie (emoji). Accepteer en wijs af → alles blijft zichtbaar op de goede kaart.
- [ ] Doe een suggestie en sluit het Doc binnen een seconde. Open het opnieuw → de kaart heeft toch je naam (niet "Unknown author").
- [ ] Open een **oud** Doc met suggesties van vóór deze PR → ze worden getoond, accepteren en afwijzen werkt, en na opslaan staan de oude namen er niet meer in.

**Bekend/geaccepteerd:** oude suggesties zonder thread tonen "Unknown author".

---

## #1654 — lijst blijft staan als je weer online komt (#1532)

**Moet:** kom je weer online, dan blijft de lijst gewoon staan. Alleen het ververs-icoon draait even.

- [ ] Notes met een gevulde lijst: offline → online → de lijst blijft staan, geen "Loading notes…", en het ververs-icoon draait kort.
- [ ] Hetzelfde in Tasks en Calendar.
- [ ] Meet-chat: zit in een kanaal, ga offline en weer online → je blijft in het kanaal en wordt niet doorgestuurd.
- [ ] Ververs de pagina terwijl de sync na het online komen nog loopt → normaal gedrag.
- [ ] Tweede tab open tijdens offline → online → beide tabs houden hun lijst.
- [ ] Wis de sitegegevens (lege cache) en open Notes → bij de eerste keer laden zie je wél de laadstatus.

---

## #1674 — Tasks volgt wijzigingen van elders (#1613)

**Moet:** een taak die elders is verwijderd of gewijzigd, verdwijnt of verandert binnen ~10 s in een open lijst. Je eigen offline wijzigingen gaan nooit verloren.

- [ ] Tasks open in tab A. In tab B: verwijder een taak en hernoem een andere → A volgt binnen ~10 s, zonder verversen.
- [ ] Hetzelfde, maar met A offline. Zet A weer online → A volgt meteen.
- [ ] Hetzelfde vanaf je telefoon of een CalDAV-app (Herinneringen of Thunderbird).
- [ ] A offline: wijzig taak X. B wijzigt **dezelfde** taak X → A online → het conflictvenster verschijnt.
- [ ] A offline: wijzig taak X. B wijzigt een **andere** taak Y → A online → geen conflict, beide wijzigingen blijven.
- [ ] A offline: verwijder een taak. B wijzigt hem → A online → hij komt niet ongemerkt terug.
- [ ] B verwijdert een hele lijst → in A verdwijnt die, behalve taken met een nog niet verstuurde wijziging.
- [ ] Log uit en log in met een ander account → je ziet de taken van dat account, niet die van het vorige.

**Bekend/geaccepteerd:**
- Een taak die je net online hebt aangemaakt, kan even verdwijnen tot de volgende poll (~10 s).
- Een tweede tab ververst soms pas bij de volgende wijziging.
- Dit wordt later opgevangen door het gedeelde sync-mechanisme (#1565).

---

## Push: #1652, #1647, #1651 (samen in de test-kopie)

Werkt lokaal in Chrome: de app registreert de service worker ook op `localhost`. Gebruik Chrome, niet het browserpaneel.

**Hoe een melding lokaal aankomt:**
1. Log in als `member` en sta meldingen toe (bel-icoon / de vraag van de browser).
2. **Sluit daarna alle tabs van de app voor `member`.** Op `main` onderdrukt elk open venster de push (#1605 verandert dat later).
3. Als `admin`: deel een Doc met `member` (dat stuurt `docs.shared`).
4. Wacht 20 seconden (de wachttijd voordat push mag), en start dan zelf de verzendronde:
   ```bash
   cd /Users/woutervroege/Sites/sabre-installer-test && tools/with-root-env.sh -- php packages/api/artisan wgw:notify:vapid-sweep
   ```
5. Er verschijnt een systeemmelding op je Mac.

**Per PR:**
- [ ] **#1652** (één kapotte ontvanger blokkeert de rest niet): de melding hierboven komt gewoon aan. Het scenario met 150 mislukte meldingen is gedekt door een test; lokaal na te bootsen is lastig.
- [ ] **Sleutel wisselen** (voorbereiding voor de volgende twee): verwijder `vapid-public.txt` en `vapid-private.txt` in `/Users/woutervroege/Sites/sabre-installer-test/apps/wegotworkspace/wgw-content/keys/` en draai `wgw:vapid-keys`. Open de app als `member` nog **niet**.
- [ ] **#1651** (afwijzingen in de log): doe stap 3 tot 5. Er komt geen melding: de push-dienst weigert het abonnement met de oude sleutel. In `/Users/woutervroege/Sites/sabre-installer-test/packages/api/storage/logs/laravel.log` staat `vapid_send_rejected` met alleen de host (bijv. `fcm.googleapis.com`), niet de volledige endpoint-URL. En één regel `vapid_sweep_failures`.
- [ ] **#1647** (oude VAPID-sleutel): open nu de app als `member` en sluit hem weer. Het abonnement wordt vervangen. Doe stap 3 tot 5: de melding komt weer aan.

**Let op (#1652):** staat de serverklok verkeerd of is de VAPID-instelling fout, dan worden bij de eerste ronde **alle** abonnementen van iedereen verwijderd. Het issue vraagt dit gedrag, maar het verdient een eigen issue.

**Let op (#1652):** staat de serverklok verkeerd of is de VAPID-instelling fout, dan worden bij de eerste ronde **alle** abonnementen van iedereen verwijderd. Het issue vraagt dit gedrag, maar het verdient een eigen issue.
