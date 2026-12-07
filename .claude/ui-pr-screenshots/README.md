# UI PR screenshots (2026-11-15)

Light theme. Desktop 1440×900; phone 375×812 (shown at 2×). Taken headless with Playwright on my own local stack (API :9471, app :5471, production preview :4471, all stopped now) using the `admin`/`member` seed accounts. Each PR was screenshotted at its head as it is now (detached checkout); "main" means `origin/main` at f43341bc9.

## #2108 Meet: "call is full" (head 2b64003ac)

To reach the cap I set a local cap of 2 (admin + member in the call); a second admin tab then pressed Join.

- `2108-call-full-main-desktop.png`: main. The toast says `room_full`.
- `2108-call-full-pr-desktop.png`: PR. The toast says "This call is full. Try again when someone leaves."
- `2108-call-full-main-phone.png` / `2108-call-full-pr-phone.png`: the same on a phone. The toast sits over the message box (on main too).

## #2107 Meet cap 4 → 6 (head 58dfd2205): skipped

No screenshot. Apart from how many tiles fit, the only visible change is the Meet install description ("Video conferencing for up to 6 people."). That text only shows in an install or link preview. The 6-person call was already tested with six clients in session 1626-meet-six (6 seated, 7th refused).

## #2098 Meet chat: Sending… / Not sent + sync bar (head 15fbd6266)

To make the states appear I blocked the network for the first message, then the server answered 403 when the queue replayed it; the third message stayed offline.

- `2098-chat-sending-not-sent-pr-desktop.png`: the red "Some changes could not sync. They are saved on this device." bar with Retry. "Not sent" (red, alert icon) under the first message. "Sending…" (grey, clock icon) under the last message.
- `2098-chat-sending-not-sent-pr-phone.png`: the same at 375px. The bar wraps to two lines and Retry stays on the right. "Morning all" appears twice because both my runs posted it.
- Worth a look: a "Not sent" message has no Retry or Discard of its own. Retry is only on the bar (the open question in the PR). Also, the bar says "saved on this device" for a message the server refused with 403, which a retry will not fix.

## #2185 Offline first visit, draft (head c899c1761)

Production build. I signed in online, the service worker took control, then I went offline and opened each app for the first time.

- `2185-offline-first-visit-{notes,tasks,contacts}-pr-{desktop,phone}.png`: PR. "Not available offline yet / Open this app once while you're online. After that it works offline too. / Retry".
- `2185-offline-first-visit-{notes,tasks,contacts}-main-{desktop,phone}.png`: main, for comparison. "Could not load live notes / No cached notes available offline" and a developer hint ("Use .env.local from .env.example … restart npm run dev").
- Worth a look: the PR's panel is the whole page. It has no app name, no sidebar and no way back to Home. The text is small and sits at the top, unlike the other empty states, which are centred and have an icon. It also doesn't say which app it is. All three apps look exactly the same.

## #2103 Settings → Calendar → Invitation replies (head fb69b1345, DIRTY against main, shot as is)

The real Settings app, with the `/calendars/reply-mailbox` responses mocked in the browser. I used no IMAP server. The password `wrong` gets a 422 `auth_failed` back.

- `2103-invitation-replies-empty-pr-{desktop,phone}.png`: nothing connected yet. The form and the Connect button.
- `2103-invitation-replies-wrong-password-pr-{desktop,phone}.png`: "The mail server did not accept this username and password." in red under Connect.
- `2103-invitation-replies-connected-pr-{desktop,phone}.png`: connected. The status line "Reading replies. Last checked Nov 15, 2026, 9:21 PM." Below it, Save (greyed until something changes), Check now and Disconnect (red). The password field hint reads "Leave empty to keep the saved password".
- `2103-invitation-replies-phone-opens-with-drawer-pr.png`: on a phone, Settings opens with the sidebar drawer covering the page. This is the known #2114 bug, not from this PR.
- Worth a look:
  - The status line is plain text squeezed between the intro and "Mail server", with no icon or spacing.
  - The date includes the year.
  - On a phone the label column takes half the width, so the hints wrap to 2–3 lines and the inputs are narrow.
  - In dev mode, opening the pane fetched the mailbox 6 times. That may be React StrictMode; I did not check it in a production build.

## List series: meant to look the same as main

Big lists: 955 notes, 1000 contacts, 240 tasks, and a Drive folder with 20 folders and 240 files. For each app I took a "selected" shot (click a row) and a "keyboard" shot (then ↓ 40 times, or 15 times in the Drive grid), on main and on the PR. I pixel-compared every pair.

| Images | Result |
|---|---|
| `2089-notes-{main,pr}-{selected,keyboard-40-down}.png` (#2089, head ca214aab0) | Same. Some rows sit 1px lower (rounding; you can't see it). The other difference is the presence avatar in the note header loading. |
| `2096-contacts-{main,pr}-{selected,keyboard-40-down}.png` (#2096, head 219090de0) | Pixel-identical. |
| `2112-drive-{list,grid}-{main,pr}-{selected,keyboard}.png` (#2112, head 7437381cd) | Same. The only differences are the small spinning icons next to the files, which were mid-animation. |
| `2112-drive-folder-picker-{main,pr}[-keyboard].png` (#2112) | Same ("Move to folder" dialog, Folder 03 clicked, then ↓ to Folder 09). |
| `2115-tasks-{main,pr}-{selected,keyboard-40-down}.png` (#2115, head cca4aca02) | Same. The only differences are anti-aliasing on two checkbox circles and the blur behind the search box. |

Notes on the list series (none of these are new in the PRs):
- In Notes, Contacts and Tasks, after ↓ the selected row stops at the very bottom, half under the floating search box. It is the same on main.
- Contacts: after ↓ on main, keyboard focus fell back to the page; on the PR it stayed on the row I clicked. Neither shows a focus ring, so this is not visible in the shots. I only saw it in a DOM check.
- Drive shows a small spinner next to every file I uploaded over WebDAV, on main and on the PRs.
- No phone shots for the lists. The layout code did not change, and the earlier phone and touch shots are in the notes folder (`1641d-*-shots/`).

## #2196 Tasks on a phone: swipe buttons under every row (fixes #2195, head 63a13f63e)

Production builds of `main` (61fdf7649) and the PR, phone 375×812 with touch. Each app was opened first in a new, cold browser context, so no other app's code was loaded. Tasks shows a list of 1000 tasks.

- `2195-tasks-main-phone.png`: main. Under every task, "Delete" (red) and "Mark complete" are stacked, so the list is about three times as long. Tapping one of them opens "Delete task?".
- `2195-tasks-pr-phone.png`: PR. Plain rows, the same as Notes and Contacts.
- `2195-tasks-main-phone-swipe.png`: main, while Task 0002 is swiped 120 px to the left. The row moves, but every row's buttons stay in the list.
- `2195-tasks-pr-phone-swipe.png`: PR, the same swipe. Task 0002 slides aside and "Delete" shows on its right; the other rows don't move.
- `2195-{notes,contacts,calendar-list}-pr-phone.png`: PR, each opened first. Contacts and the Calendar list are pixel-identical to main. Notes has the same layout; its rows differed only because my swipe in the main run moved a note to the trash (put back afterwards).

## #2218 Chat log windowing (head 51a413f77), 2026-11-16

Production builds of main (1f1fb90fe) and the PR against the same local API, desktop 1440×900, light theme. Admin's DM with Member, about 1,050 messages over 10 days. No visual change is intended.

- `2218-chat-{main,pr}-top.png`: scrolled to the oldest message. The "Friday Nov 6, 2026" header is above Message 0001. Pixel-identical.
- `2218-chat-{main,pr}-middle.png`: halfway up. Same messages and layout; text up to 0.6 px apart (a sub-pixel shift).
- `2218-chat-{main,pr}-bottom.png`: the newest messages with the "Today" header. Same; the content sits up to 0.6 px higher on the PR (the spacer above is an estimate with a fractional height).
- `2218-chat-{main,pr}-new-messages.png`: scrolled up while Member posts. The "New messages" chip appears and the view stays put, on both.
