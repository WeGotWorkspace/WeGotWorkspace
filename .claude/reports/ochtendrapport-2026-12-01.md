# Ochtendrapport 2026-12-01 (lopend)

## Tick 22:50 UTC
- In merge-queue: #2496, #2488, #2343, #2498, #2494, #2499
- Wacht op review loop / bot-fix: #2501, #2500, #2497, #2503 (Meet images, CHANGES_REQUESTED), #2502 (soft unread badges)
- BEHIND, bijgewerkt + opnieuw ready gezet: #2479, #2473
- Bewust niet gemerged: #2493 (rich link), #2504 (versiebeheer)
- Niet aangeraakt: #2505 (concept, geen mandaat), #2239, dependabot #2475 / #2390

## Tick 23:10 UTC
- Gemerged: #2496, #2488, #2343
- In queue: #2498, #2494, #2499, #2501, #2500
- BEHIND (wachten tot de queue leeg is, dan update + review): #2497, #2479, #2473, #2503 (Meet images), #2502
- Buiten merge: #2493 (rich link), #2504 (versiebeheer)

## Tick 23:28 UTC
- Gemerged sinds vorige tick: #2498, #2494, #2499
- In queue: #2501, #2500
- Wachten tot queue leeg is, dan update-branch + review: #2497, #2479, #2473, #2503 (Meet images), #2502

## Tick 23:50 UTC
- Gemerged sinds vorige tick: #2501 (meet-thread-display)
- In queue: #2500, #2497, #2479, #2473 (allemaal goedgekeurd op de huidige head)
- #2502 (soft unread badges) en #2503 (Meet images): conflict met main na #2501 (meet-workspace.css resp. meet-chat-column.tsx). Uit de queue gehaald; hun sessies gevraagd main in te mergen en opnieuw ready te zetten. Daarna queue ik ze.
- Buiten merge: #2493 (rich link), #2504 (versiebeheer)

## Tick 00:08 UTC
- Gemerged sinds vorige tick: #2500
- In queue: #2497, #2479, #2473
- #2502 en #2503: goedgekeurd op de nieuwe head, maar BEHIND door de merges. Wacht tot de queue leeg is, dan update-branch + nieuwe review + queue.
- Buiten merge: #2493 (rich link), #2504 (versiebeheer)

## Tick 00:30 UTC
- In queue: #2497, #2479, #2473, #2502 (soft unread badges)
- #2503 (Meet images): goedgekeurd op head 256f539, auto-merge aangezet, wacht op checks
- Nieuw: #2506 (versiebeheer A2): buiten merge, #2504 idem. #2493 (rich link) idem.
- Queue verwerkt traag (~20 min per PR wegens checks); geen blokkade

## Tick 00:48 UTC
- Gemerged sinds vorige tick: #2497, #2479, #2473
- In queue: #2502, #2503
- Rest open: #2493 (rich link), #2504/#2506 (versiebeheer), #2505 (concept, niet aangeraakt), #2239, dependabot #2475/#2390

## Tick 01:30 UTC
- Gemerged sinds vorige tick: #2502 (soft unread badges)
- #2503 (Meet images): uit de queue gegooid, merge-group CI faalde op coverage-ratchet (coverage per package mag niet dalen). Nieuwe image-code mist tests. Sessie "Image upload in Meet chat" gevraagd tests toe te voegen en opnieuw ready te zetten. Daarna queue ik hem.
- Buiten merge: #2493, #2504, #2506 (versiebeheer), #2505 concept, #2239, dependabot

## Tick 01:50 UTC
- #2503 (Meet images): coverage-fix gepusht (dafb45f), goedgekeurd, maar BEHIND. Bijgewerkt + ready-toggle, review loop draait. Daarna queue.
- #2504 (versiebeheer) stond door een andere sessie in de merge-queue: eruit gehaald, sessie gewaarschuwd. Niet gemerged.

## Tick 02:08 UTC
- #2503 (Meet images): head 593a739 goedgekeurd, fix-job klaar, auto-merge aangezet (pinned); wacht op api-quality
- Versiebeheer (#2504, #2506) staat uit de queue, bevestigd door de vh-sessies: wacht op Wouter

## Eindstand 03:10 UTC
**Gemerged vannacht (13):** #2496 Sheets-footer, #2488 recovery-burst spreiden, #2343 team-sim, #2498 Tags in lijstrij, #2494 DAV 404 zonder Basic-dialoog, #2499 Sheets-header toggle, #2501 Meet-threads (paneel of inline), #2500 presence-leiderschap, #2497 presence-roster, #2479 Notes "Access lost", #2473 rtc signaling-lane, #2502 lichtere count-badges, #2503 afbeeldingen in Meet-chat (na coverage-fix).

**Bewust niet gemerged:** #2493 rich link spec (CHANGES_REQUESTED), #2504 en #2506 versiebeheer A1/A2 (goedgekeurd en groen, wachten op Wouter; #2504 heb ik uit de queue gehaald omdat een sessie hem had ingequeued).

**Niet aangeraakt:** #2505 (concept, DAV-tests), #2239 (concept, conflict), dependabot #2475 en #2390.

**Wat er gebeurde onderweg:** #2502 en #2503 conflicteerden na #2501; hun sessies losten dat op. #2503 faalde in de queue op coverage-ratchet; de sessie voegde tests toe.
