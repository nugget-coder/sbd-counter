# Landmark Orchard Pop-Up counter

Telegram Mini App for the TC Acoustic Christmas Pop-Up at Landmark Orchard (12–27 Dec).
Promoters count engagements (and where people heard about the pop-up), record items sold, fix mistakes in the Basket,
look up pop-up prices, and see their own totals. Opened from the bot @sbd_robert_bot.

- `index.html`, `config.js`, `landmark-bg.jpg`, `thumbs.json`: the app (static, hosted on Vercel).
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

## Name, emoji and the list in the group

The first time a promoter taps Get Started, the app asks two things: the name to show, and an emoji they type
themselves (one per promoter; a taken one is refused with a short note). Both are saved on the Promoters tab and can be
changed from Profile.

Whenever the items sold change, the bot posts today's list to the promoter group, one line per item with the seller's
emoji (`1. Arc Ultra White 🔥`), and deletes its previous list, so the newest list is always the last message. Item
names and colours only: no prices and no customer details. Engagements are never posted. The bot must stay an
admin of the group so it can delete its old list.

## Which station they visited

After "How did they first hear about the pop-up?", the app asks "Which station did they visit?" with the four
stations (Christmas Gifts, Sonos, Santa's Mail Room, Marshall / Bowers & Wilkins). The promoter ticks any that apply and
taps Done, or taps Skip if the visitor went to none (the engagement still counts); closing the box counts nothing. Each engagement row gets a 1 under every ticked station (Engagements
columns I to L, added by the backend on older sheets). Taking an engagement back with − writes -1 under the same
stations, and Undo puts them back, so each column's total is always the number of visitors counted at that station.

## Prices tab

The Prices tab shows the pop-up price list with a search box and brand buttons. Prices are never in the app's code
(this repository is public): they live in a **Prices** tab in the sheet, and the backend sends them only to signed-in
members of the promoter group. Columns: Brand, Category, Product, RRP, Pop-up price, Voucher, Final price. Leave
Final price blank for items with no pop-up offer. The app shows Final price, RRP crossed out, the % off (worked out
from the two) and "incl. $X off" when there is a voucher. Edit the tab any time; promoters see changes the next time
they open Prices.

## Viewing as a promoter (admins only)

Add `ADMINS` in Apps Script > Project Settings > Script Properties: the Telegram IDs (comma-separated) of the people allowed to see the app as any promoter. Their Me tab then lists every promoter; tapping one shows that promoter's Home, Sold and Me for today, with a gold "Viewing as" banner. It is read-only: the counting buttons do nothing and nothing is saved. "Back to me" returns to your own numbers. Anyone not in `ADMINS` never sees the list, and the backend refuses their requests to view others. With no `ADMINS`, nobody can.

## How saving works
Each tap is an event with its own ID, queued on the phone until the backend confirms it. A weak signal never loses a tap,
and a retried request never counts twice. The sheet keeps every change as a +1 or −1 row.

## Running the checks
```
node tests/run-all.js      # backend + static + 3 rounds of end-to-end in Chromium (Playwright)
```
