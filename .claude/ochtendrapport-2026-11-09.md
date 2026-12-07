# Morning report 2026-11-09

## Overview (coordinator, 08:55)

Epic #1915, Teams visibility. Five sessions built overnight. Status per chunk:

| Chunk | PR | State |
|---|---|---|
| Spec | #1931 | merged |
| B colleague check | #1952 | **merged** |
| Bug #1930 Docs comments | #1953 | **merged** |
| Bug #1929 CalDAV invite email | #1957 | **merged** |
| D refuse DMs/shares | #1964 | **merged** |
| C people lists | #1965 | approved; timed out in the queue at 09:11, **re-queued** on the same approved head |
| H invites as external guest | #1966 | approved, **waits for you** (see decision 2) |
| E1 hide shares (calendar family) | #1968 | approved, **waits for you** (see decision 1) |
| E2 hide shares (Drive/Docs) | #1971 | approved; stacked on E1, so waits with it (being rebased on E1's latest) |
| G CalDAV directory | #1967 | approved; lands after H, so waits with it |
| F presence per Team | #1972 | approved; merges only after J |
| A rename (UI) | #1969 | conflict resolved, approved again, **waits for your test** |
| J admin role (UI) | #1960 | approved, **waits for your test** |
| I empty states (UI) | #1970 | review asked for changes, fix pushed; **waits for your test** |

**Decisions (Wouter followed both recommendations, 2026-11-08 morning):** Team shares hide per grant; the DAV mail to non-colleagues stays. Issues updated, spec PR #1973. E1/E2 and H/G may land after approval, CI and e2e.

**Decisions for you (answered)**
1. **E1, Team shares after the sharer leaves the Team.** The code hides the share for every member of that Team (sharer and members always agree). The spec's edge case says members who still share another Team with the sharer keep seeing it. I kept the code's rule for tonight; E1 and E2 wait for your call.
2. **H, email to a non-colleague invited from a calendar app.** Your rule was "exactly like an external address". Since #1929 merged tonight, external addresses now get an email from calendar apps, so a non-colleague does too. The spec still says "no mail" (written when there was no route). My advice: keep the code and update the spec line.
3. Wording and other choices are listed under "Decisions to review" in each PR (A: 7, J: 8, F: 5).

**For you to test:** A (#1969), J (#1960), I (#1970); each has a pre-run test script in the PR.

## teams-a-rename

**PR [#1969](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1969): "Group" is now "Team" everywhere it means a team (closes #1916).** Ready for your review; labelled `ready-for-human`; not merged (visible UI).

- Admin ("Users & Teams", "New team", toasts), Settings ("Teams", card "Your teams"), all share dialogs ("Add people or teams…", "No people or teams found", from one source), owner/move copy ("{name} (Team)"), the Drive Teams root label, and the API error messages the app shows.
- Nothing else changed: URLs and paths still use `Groups/`, no API or OpenAPI change. Contact groups in Contacts still say "Groups".
- Before/after screenshots of every surface, light and dark, are in the PR. The 17-step test script in the PR passed end to end on my own stack.
- Checks: typecheck clean; Vitest 1241 files pass (one unrelated logout test timed out under load, passes alone); touched PHP tests pass; pre-push done gate passed.
- **Decide:** the 7 wording choices under "Decisions to review" in the PR (main one: Settings card says "Your teams" so the page doesn't show "Teams" twice).
- **Bugs found on the way (not from this PR):** in Admin, a team created in the first second after the page opens disappears from the list until reload; an early Settings nav click is dropped. Worth a bug issue.
- Review loop round 1 found two "Group" labels I had missed: the Drive access drawer and the move dialog at the Teams root. Both are fixed, tested and screenshotted. Round 2: **approved** on 144c4e4. After #1964 and B landed, I merged main in (one conflict in `DriveShareRules`, resolved to "Unknown team."), re-ran the affected tests and the full test script, and got a third **approval** on 0188bdc9c. Waits only for your review.
- **Update 2026-11-10:** you approved landing. After J, I and F merged, I merged main in (13 conflicts, resolved as in the test build: admin follows J, share copy keeps one source plus I's empty states), and also changed the OpenAPI text to "Unknown team." (decision #8 is now done here). All API tests (3190), the touched app tests and stories, typecheck and lint pass. Pushed b53dbda82; review loop restarted. The overview session queues the merge.

## teams-bugs

**Both bug fixes are approved and on pinned auto-merge; they enter the merge queue once their re-run CI finishes (runners were backed up at 01:55 UTC).** No UI change in either, so neither waits for you.

- **[#1953](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1953) — Docs comments stop updating after an expired sync state (closes #1930).** Pinned to `462de9be8`.
  - When the server says the comment sync state is too old (`cannotCalculateChanges`), the Docs comments panel now takes a fresh state and reloads the list once, like the other offline caches. Before, it got the same error every few seconds forever and new comments never showed up.
  - Proof: a unit test and a new live browser test (`docs-comments-expired-state`) both fail on main and pass on the fix. The browser test passed 5 times on the final commit on my own stack.
  - The review loop first flagged a timing flaw in the browser test (not the fix); I rewrote the test, re-ran it, and the next review approved.
- **[#1957](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1957) — invites from Apple Calendar / Thunderbird (CalDAV) to external addresses send no email (closes #1929).** Pinned to `300c89bd7`.
  - CalDAV invites to people outside the instance now go out as iMIP email through the same service as the web app, with the same rules: external invites off or no mail transport → no email (same as today), per-event and hourly/daily caps apply, cancels still go out. Calendar clients see status 1.1 when a mail went out, 3.7 when not.
  - Proof: 9 new feature tests (6 fail without the fix); Calendars + DAV suites green (366). On my own stack with a local mail sink: CalDAV PUT → exactly one invite email to the guest; invites off → none; delete → one cancel email.
  - **Coordination with Teams chunk H (#1923):** H adds a guard that stops CalDAV delivery to non-colleagues. Agreed with that session: whichever PR lands second adds one line so non-colleagues get the same email path as external addresses, and fixes a small conflict in `CalendarImipService::deliver()`.
- **Check in the morning:** that both PRs merged. If one dropped out of the queue (e.g. a conflict with H), it needs a rebase and a new review round.

## teams-j-admin

**J — admin becomes a role (#1925): [PR #1960](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1960).** Has visible UI, so it waits for you. Not merged.
- Ready for review, with screenshots (light/dark, desktop/375 px) and a short test script in the PR body. I ran that script end to end myself first: 8/8 on an instance upgraded from main, 5/5 on a fresh install.
- Overnight: CI caught that J added a migration without raising the schema version (fixed, `10c9136e5`). B landed on main, so I merged main into J and resolved the one conflict (`GroupDirectoryService`), plus adapted B's `TeamColleaguesTest` to the role (290 related API tests green).
- The review loop asked for one fix: the last-admin guard counted disabled admins, so deleting yourself could leave only a disabled admin. Its fixer changed the guard to count enabled admins only and added a test; I checked the change. At the time of writing the loop is re-reviewing that commit. When it approves it adds `ready-for-human`; if that label is missing in the morning, the loop is still running or asked for more.
- One CI job (`apps-quality`) also had a teardown race in `admin-mcp-pane.test.tsx` (a file J does not touch). It looked flaky; watch it on the new run.

**F — presence per Team (#1921): [PR #1972](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1972).** Non-UI, but it merges only after #1960. No auto-merge set.
- The instance-wide presence room is gone (refused for everyone, admins included). Each user joins one small room per own Team; the app merges the lists into one.
- My own browser e2e (4 users, 2 Teams): 6/6. Users in different Teams never see each other online, admin included; removing someone from a Team drops them from the room within one poll; adding a Team shows up after a reload.
- Load check (polls per minute, one tab): 1 Team = same as today (14.7). 4 Teams = 2.0× today (30.0 vs 14.9 over 10 minutes, alone; 5.3 vs 3.0 with a colleague). That is on the plan's "more than 2×" line, not over it, so no combined poll was built (see Decision 1 in the PR).
- The 4 CI browser specs that used the old room pass locally. The full API gate passes except one Drive test that needs a case-sensitive disk (fails on macOS, F does not touch Drive). The review loop starts on the PR now.

**Open points for you**
- Run J's test script (in #1960) and decide on its 8 "Decisions to review".
- F's 5 "Decisions to review", mainly the poll budget (4 Teams = 2× today) and that Team additions show up on reload/visibility/5 min, not instantly.
- After #1960 merges: update #1972 from main and let it land.

### teams-j-admin — F update (07:30–08:10)
- F #1972: the review loop's fixer resolved the blocking items itself (a targeted message reached a tab once per shared Team, in follower windows too; new live spec `presence-team-rooms`). The loop approved `650529fb6`.
- I added the stale `meet-chat-client.md` text (flagged in every round) and the small `targetPeerIds` cleanup. Head is `b8260671d`, pushed, and the loop is retriggered. The `ready-for-human` label is still from the approval of `650529fb6`.
- Own e2e on the final head: 4-user presence 6/6; `presence-team-rooms` + `mesh-check-now` 4/4. Earlier: one `mesh-check-now` mesh-up timeout, which passed twice on rerun (flaky).
- F still merges only after J (#1960); no auto-merge.

## teams-c-h-g

**C is in the merge queue; H waits for your decision; G is approved and lands after H; I waits for your review.**

- **C — people lists show colleagues only (#1918): [PR #1965](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1965).** In the merge queue, pinned to `0783a4763`.
  - The DM list, share searches and the calendar people list only offer people who share a Team with you. Admins can still find and invite everyone, but DM and share pickers follow their own Teams.
  - Review round 1 asked for two ownership-test updates. The review bot pushed them; I added the matching spec and API-doc lines. Round 2 approved.
  - My checks on that commit: API e2e 7/7, browser 4/4 (dave's and admin's DM list), ownership/calendar/Drive suites 1080/1080. In the full API suite only the macOS-only Drive copy test fails (same on main).
  - My earlier full run on C (01:40) had been cut off by a Composer timeout. That is why the ownership failures slipped past me to the review loop.
- **H — invites to people outside your Teams go out like external invites (#1923): [PR #1966](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1966).** Not merged: **waits for you**.
  - **Decide:** a non-colleague invited from a calendar app now gets an email, like any external address, since #1957 merged. I updated the spec line that said "no mail" in the PR. If you want no mail, it's a one-line change.
  - Since last night: H now sends that email (agreed with the #1957 session). It also carries a test fix for three calendar-list tests that broke on its shared fixture Team; the review bot had first put that fix on G. New review round running on `3bd355255`.
  - My e2e on H (before these last two commits): 14/14, including VFREEBUSY. A new calendar-app invite check (bob local, carol one email) is added and runs with the final gate.
- **G — calendar apps see only your Teams and colleagues (#1922): [PR #1967](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1967).** Approved on `4c7397b86`; no auto-merge, because it must land after H.
  - The review bot added one fix: a colleague's Team list in calendar apps no longer shows Teams you're not in.
  - I left G on its approved commit. It merges cleanly onto the new H and onto main.
  - After H merges: retarget G to main, then pinned auto-merge on `4c7397b86`.
- **I — empty states for people in no Team (#1924): [PR #1970](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1970).** Visible UI, label `ready-for-human`, not merged.
  - It shows "You're not in a Team yet. Ask your admin to add you." in Meet DMs, the share dialogs, the event participants field and Settings.
  - The PR has screenshots (light and dark) and an 11-step test script; I ran the script end to end myself.
  - Review loop restarted at 08:15 after the restack onto C.
  - Overlaps with A (#1969) in `share-labels.ts`; whichever lands second resolves a small conflict.

### teams-c-h-g — update 12:45
- **C #1965:** dropped out of the merge queue at 09:11 (reason: CI checks timed out); someone re-added it at 11:22. Still pinned to `0783a4763`.
- **H #1966:** CI on `3bd355255` failed 9 tests from D (#1964, merged after H's base): H's fixture Team made D's non-colleagues colleagues. I merged main into H and opted D's two test files out of the fixture Team (`789d89a8d`, tests only; 44/44 locally). New review round started. My e2e on `3bd355255`: 14/14, including the calendar-app invite (bob delivered `1.2`, carol emailed `1.1`, one mail) and VFREEBUSY. Still **waits for your decision** on the email.
- **G #1967:** e2e 6/6 on `4c7397b86`, and H's 14 checks pass with G on top. When H lands, G (retargeted to main) runs CI against main again before the pinned auto-merge.
- **I #1970:** the loop approved `703f3dad1` (its own two fixes: an unloaded Teams list counts as unknown, not "no Team"). It asks you one thing, also under "Decisions to review" in the PR: rename the Settings "Groups" card here, or leave it to A (#1916); my pick is A. One CI job failed on the known flaky `admin-mcp-pane.test.tsx` teardown (not I's file); rerun started. I have not re-run the test script on `703f3dad1`.
- **Not done:** the full API suite (done-gate) on H and G. The shared heavy-run lock has been an empty *file* since 08:12 (the rule uses a directory), with no heavy run active; I'm not allowed to remove another session's lock. CI runs the full suite instead. Please remove `.claude/heavy-run.lock` if nobody owns it.
- **H #1966, 14:20:** you chose to keep the email. On `789d89a8d`: loop approved, CI green, my full API suite 6995 tests (only the macOS-only Drive test fails), e2e 14/14. Pinned auto-merge is on. G follows once H is on main.
- **H #1966 landed on main** at 14:49 (`f16b9b49b`).
- **C #1965, afternoon:** the merge queue dropped C twice because its tests broke on top of the new main, not because of slow runners. Two causes, both in tests only: #1964 put every ownership-test user in one shared Team (so the "other user" in C's Drive check became a colleague), and H's shared calendar Team made two users in C's invitee test colleagues. Fixed in `c7af3ac75` and `5b524e4dd`; review loop running on the new head. Not re-queued yet.
- **G #1967:** now based on main (moved automatically when H landed), merges cleanly, approved on `4c7397b86`. Waiting on a local run of G together with C before the pinned auto-merge.
- **C #1965 and G #1967 are in the merge queue (00:55), pinned to `5b524e4dd` and `4c7397b86`.** Both approved on those heads, CI green. My checks: C full API suite 7038 tests (only the macOS-only Drive test fails), e2e 7/7 + browser 4/4; on the latest main with C and G together, the Dav/Ownership/Calendars/Teams/Drive/Contacts suites pass (3806 tests) and e2e C 7/7, G 6/6, H 14/14.
- Note: since #1959, free/busy (VFREEBUSY) only answers for people who switched on availability sharing (off by default), so a colleague's free/busy reads like an unknown address until they switch it on. That is #1959's rule, not a bug; my e2e now switches it on first.
- **C #1965 and G #1967 landed on main** at 01:14 and 01:16 (`62e164d8f`, `27a298151`). All of C, H and G are now on main; I (#1970) still waits for your test.

## teams-b-gates

**B, D, E1 and E2 are all merged. Your per-grant decision is built in and tested in both E1 and E2.**

- **B — who counts as a colleague (#1917): [PR #1952](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1952).** Merged last night.
- **D — you can only share with colleagues and your own Teams (#1919): [PR #1964](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1964).** Merged, `87d6a3fc1` (merge commit `4c283e901`).
  - Sharing with someone outside your Teams gets the same answer as an unknown name, in the app and from calendar apps. You can still remove an old share with a former colleague.
- **E1 — calendars, tasks, notes, address books and chats from people you no longer share a Team with disappear for both sides (#1920): [PR #1968](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1968).** Merged on `911644e17` (merge commit `ec4a139e1`).
  - Nothing is deleted: rejoining a Team brings everything back.
  - After your decision I added the test #1920 promises: the owner leaves the Team the calendar was shared with, and a member who still shares another Team with the owner no longer sees it.
  - My live check: hidden for admin while member was out of the shared Team, even though they still shared another Team; back on rejoin.
- **E2 — the same for Drive files, folders and Docs (#1926): [PR #1971](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/1971).** Merged on `4bad17e33` (merge commit `6b780ec0f`).
  - Added today: the owner's "shared" badge drops while the only share is hidden. Plus the two tests the spec review asked for (calendar and Drive folder shared with a Team stay hidden until the owner rejoins that Team; sharing some other Team does not bring them back). And the `TeamColleagues` docblock row now names `grantIsVisible`.
  - My live check on `4bad17e33`: the folder is gone from "shared with me", by path (404) and from the owner's share list and badge while the owner is out of the Team; it is back on rejoin.

**Smaller choices (in the PR bodies, no action needed unless you disagree):**
- Every Drive client does one full resync after the deploy (the sync-state format changed).
- A change from view to edit on a share also makes that person's Drive client resync.
- An accepted email invite becomes a normal member share, so it follows the Team rule too.
- Address books shared with you were never shown in contact apps, so there was nothing to hide there.

**Follow-ups worth an issue (not done):**
- Speed: Drive share checks for Team shares look up the owner's Teams once per owner; this could be cached per request.
- D: the share check lets a request through when it can't tell who is asking (only internal calls do this today), and accepting a Drive email invite has no Team check of its own.
- Local only: one Drive copy test fails on macOS because the disk ignores upper/lower case (`Pics` vs `pics`). It passes in CI.

### teams-j-admin — J and F merged with main (11:00–13:00)
- J #1960: main merged in (`9a7d47685`). Conflicts: schema version 86, and CalendarsTestFixtures keeps both sides. Full API gate 7103 tests, with only the known macOS-only Drive case failure. Apps unit tests 505/505. Loop retriggered.
- F #1972: J and main merged in, plus a spec change (`61b604f87`). Since #1918 the Meet DM list shows Team mates only and paints a cached list first, so `presence-team-rooms` now reloads twice. Own e2e 6/6; live presence specs pass on a fresh server. Loop retriggered.
- To note for the test: a new Team mate appears in the Meet DM list only on the second load after the Team change. This comes from main's #1918, not J/F.
