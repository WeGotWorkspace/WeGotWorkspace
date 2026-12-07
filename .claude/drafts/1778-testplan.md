# #1778 — Docs opent documenten op file id (#1751, slice 1)

**Moet:** een Docs-link blijft werken na hernoemen of verplaatsen. Een open document volgt een hernoeming die ergens anders gebeurt. Typen tijdens een hernoeming maakt geen kopie meer onder de oude naam.

Voorbereiden: `.claude/test-pr.sh 1778`, dan `test-api` (:9090) en `test-app` (:5190) starten. Offline-stappen op `test-preview` (:4190): eerst alle tabs van :4190 sluiten, anders blijft de oude build actief. Accounts `admin` / `member`, wachtwoord `storybook-dev`.

Elke stap hieronder heb ik zelf in een echte browser gedraaid (Playwright, eigen API). Waar ik iets anders deed dan jij gaat doen, staat dat erbij.

---

- [ ] **Openen vanuit Docs home.** Open een document. De URL wordt `/docs?id=fn-…` (niet meer `?file=`).
- [ ] **Oude link.** Plak een oude link `/docs?file=users/admin/<naam>.md`. Het document opent en de URL springt naar `?id=fn-…`.
- [ ] **Bladwijzer na hernoemen.** Kopieer de `?id=`-link. Hernoem het bestand in Drive. Open de link: hetzelfde document, met de nieuwe naam in de titel.
- [ ] **Hernoemen in een andere tab.** Document open in tab 1. Hernoem het in Drive in tab 2. Ga terug naar tab 1: de titel toont de nieuwe naam, en wat je nu typt komt in het hernoemde bestand. *(Ik hernoemde via WebDAV in plaats van de Drive-knop, en liet de tab "opnieuw zichtbaar" worden met een event.)*
- [ ] **Typen tijdens hernoemen (de bug).** Document open, typ door terwijl iemand anders het hernoemt. De getypte tekst staat in het hernoemde bestand. In Drive staat **geen** tweede bestand onder de oude naam. Er verschijnt geen melding "This document no longer exists".
- [ ] **Tweede tab.** Na het hernoemen open je de `?id=`-link in een nieuwe tab: het opent op de nieuwe naam, met de inhoud.
- [ ] **Onbekend id.** Open `/docs?id=fn-00000000000000000000000000000000`: "This document could not be found", met "Try again" en "Go to Docs". "Go to Docs" brengt je naar Docs home.
- [ ] **Offline herladen (:4190).** Open een document via `?id=`, wacht tot de pagina klaar is, zet DevTools op Offline en ververs. Het document opent uit de cache, de URL blijft gelijk.
- [ ] **Offline typen, intussen hernoemd (:4190).** Offline: typ iets. Laat iemand anders (of tab 2, online) het bestand hernoemen. Ga weer online: de titel wordt de nieuwe naam en je offline tekst staat in het hernoemde bestand, niet onder de oude naam.
- [ ] **Gastlink.** Deel een document publiek, open de link in een privévenster. Het opent zoals voorheen (URL blijft `?file=`), zonder "not found".

## Niet door mij in de browser getest

- Een gedeeld document als `member` openen via `?id=` (alleen API-tests: member, groep, vreemde → 403).
- Naar de prullenbak verplaatsen terwijl het document open is.
- Een commentaar-notificatie aanklikken (de link gebruikt nu `?id=`; alleen API-test).
- Hernoemen via de Drive-UI zelf, en mobiel.

## Bekend, geen bug van deze PR

- In `docs-offline-sync.spec.ts` falen lokaal ook op `main`: "multi-tab same user" en de twee "auto-sync: never-opened doc"-tests.
- Na veel herhaalde e2e-runs op één account geeft de API 429 (limiet 600 per minuut). Dan laadt Docs niet ("GET /me failed (429)"). Even wachten helpt.
- Console: `[drive-inbound] FileNode sync failed … requestTooLarge` op een account met veel bestanden. Aparte bug, staat als voorstel klaar.
