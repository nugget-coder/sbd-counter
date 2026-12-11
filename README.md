# Landmark Orchard Pop-Up counter

Telegram Mini App for the TC Acoustic Christmas Pop-Up at Landmark Orchard (12–27 Dec).
Promoters count engagements (and where people heard about the pop-up), record items sold, fix mistakes in the Basket,
see the floorplan and Santa's Mailroom, and see their own totals. Opened from the bot @sbd_robert_bot.

- `index.html`, `config.js`, `mailroom.js`, images, `thumbs.json`: the app (static, hosted on Vercel).
- `backend/Code.gs`: the backend. It lives in the Google Sheet "Landmark Pop-up Data" (Extensions > Apps Script).
- `tests/`: backend, static and end-to-end checks. Not deployed (see `.vercelignore`).

## Connecting the backend (once)
1. Open the sheet > Extensions > Apps Script. Paste `backend/Code.gs` over the default code. Save.
2. Project Settings > Script Properties: add `BOT_TOKEN` (from @BotFather, same bot) and `GROUP_ID` (the promoter group's chat ID).
   Never paste the token into the code, the repo or chat.
3. Pick `doGet` in the function menu and press Run once, to allow access.
4. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Copy the URL ending in `/exec`.
5. Put that URL in `config.js` as `API_URL`.

"Anyone" only lets the app reach the script: every request must carry launch data signed by Telegram for this bot,
from a member of the promoter group, or it is refused.

## How saving works
Each tap is an event with its own ID, queued on the phone until the backend confirms it. A weak signal never loses a tap,
and a retried request never counts twice. The sheet keeps every change as a +1 or −1 row.

## Running the checks
```
node tests/run-all.js      # backend + static + 3 rounds of end-to-end in Chromium (Playwright)
```
