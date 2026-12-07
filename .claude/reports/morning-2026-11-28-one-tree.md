# Ochtendrapport 2026-11-28 — #2063 "één lokale bestandenboom"

## Geland (alles op main)

| Stuk | PR | Merge |
|---|---|---|
| Spec | #2385 | `4d8e4884e` |
| S1 keyset walk · S2 change state · S3 share flags | #2400 · #2401 · #2396 | `fc1654c02` · — · `f9700b855` |
| C1 tree sync · C2 gedeelde boom · C3 Drive | #2397 · #2415 · #2418 | — · — · `e2cb00d72` |
| C4 Docs home · C5 indicatoren | #2422 · #2420 | `aabd5006f` · `a75e638dd` |
| C7 batch/final map · chain lock-in test | #2425 · #2429 | `42bae3a51` · `521a2f239` |
| **C6 e2e, verkeersbewijs, docs** (vannacht) | #2449 | `27b802faf` |
| **Geen spinner bij koude offline start** (vannacht) | #2451 | `43bbd982b` |

Vannacht:
- **#2449** botste in de merge-queue met #2421 (meet signaling) in `docs/realtime-capacity.md`: #2421 zette alle tabellen in Prettier-uitlijning. Ik heb main erin gehaald, de tekst van main gehouden met de C6-zin erbij, en de C6-tabel met Prettier uitgelijnd. Daarna nieuwe review, goedgekeurd en groen, toen geland.
- **#2451** kreeg CHANGES_REQUESTED: de hook-size-ratchet faalde (`useDriveShell` 277 → 280 regels). Ik heb de username-fallback naar een hulpfunctie buiten de hook verplaatst en twee comments ingekort. Typecheck, lint en 549 Drive-tests waren groen. Nieuwe review: goedgekeurd en groen, toen geland.

## Verkeer (20k nodes, productie-build)

| | Listing-requests voor | na |
|---|---|---|
| Drive | 1.244 | 10 (walk = 3) |
| Docs | 479 | 7 (walk = 3) |

## Verifier (chunk V)

Oordeel: **BLOCK**, op één punt. Ik heb dat punt in een echte browser nagelopen en het **reproduceert niet**.

- **Claim:** Docs home heeft geen retry als de eerste sync faalt, dus het blijft "Loading…" tot een reload.
- **Mijn live e2e:** Docs alleen, verse browser, push-stream geblokkeerd, en alle tree-requests 20 s lang een 503.
  - Main haalt de boom gewoon opnieuw op. De push-hub stuurt het type opnieuw na een mislukte pull, en het reconnect-pad pullt ook.
  - De rij verschijnt zonder reload.
- **Besluit:** niet geland. Een extra retry zou alleen méér requests sturen terwijl een host throttlet, en dat gaat tegen het verkeersbudget in.
- **Waar het werk staat:** lokaal gecommit, niet gepusht, op branch `claude/2063-docs-first-sync-retry` (worktree `.claude/worktrees/2063-docs-retry`, commit `de81a23e7`). Daar staan de fix, een unit-test en de live-spec `docs-home-first-sync-retry` (die slaagt ook op main).
- **Jouw keuze:** de spec alleen als lock-in landen, of alles weggooien.

Nits van de verifier, mogelijke follow-ups (niet gestart):
1. **Dode code:** `listAllFiles` / `listAllCachedDriveFiles`. Hier zit een tweede dot-path-predicaat in, dat `.Trash` anders behandelt.
2. **Dubbele "first pass done"-check:** `viewKnowledge` in `tree-view-query.ts` kopieert `readDriveFirstPassDone`.
3. **Twee status→pane-mappers:** Drive splitst `not-available` in drie gevallen, Docs niet. Daardoor zegt Docs online "niet offline beschikbaar" waar Drive "ontbreekt" zegt.
4. **Docs All bevat share-rijen, Drive All niet.** Dit is zo gedocumenteerd, maar het is een productkeuze.
5. **Mock-only server-rows-hook in Docs** (~300 regels). Dat is de grootste reden dat Docs home nog 3.513 regels telt.
6. **Een schrijfpad naar `drive_entries` buiten het FileNode-token:** `listDirectory` via `refreshDriveDirectoryCache`. Het is veilig, maar het is wel een extra pad.
7. **Binding-test controleert alleen argumenten,** niet de rijen.
8. **Geen issue voor de restrequests per open:**
   - Drive: de roots-lookup 4× en één folder-listing;
   - Docs: één `GET /search/results`;
   - beide: `/files/starred` 2×.

Acceptatiecriteria #2063: allemaal gehaald, met twee kanttekeningen.
- **"Open = alleen FileNode/changes":** deels. De restrequests hierboven komen er nog bij.
- **Bestaande Docs offline e2e:** deels. `docs-offline-gaps` gap 1/4 en `docs-inbound-sync` "queued rename" falen, maar die falen ook vóór #2063.

## Wacht op jou

- **De taakkaart "kept-both rename copy reaches the server empty"** (bug, niet gestart).
- **Flaky-Storybook-fix #2423:** eigendom van een andere sessie, draft.
- **grok (reviewer 2):** door zijn weekbudget heen tot ca. 1 december. Approvals komen nu alleen van reviewer 1, met het label `ready-for-human`.
- **Sessies die klaar zijn en gearchiveerd kunnen worden (alleen met jouw OK):** tree-s1/s2/s3, c1, c2, c3, c4, c5, c7, C6 en de spinner-fix.
- **Lokale branch `claude/2063-docs-first-sync-retry`:** houden voor de lock-in-test, of weggooien?
- **Geen release gemaakt.**
