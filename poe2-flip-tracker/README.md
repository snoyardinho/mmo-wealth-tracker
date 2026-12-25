# PoE2 flip tracker

A small local program for flipping items on the Path of Exile 2 Currency Exchange: buy with Exalted and sell for Chaos, or buy with Chaos and sell for Divine.

## Start it

You need [Node.js](https://nodejs.org) (LTS, version 20 or newer). Double-click `start.bat`. It opens http://localhost:5178. Keep the black window open while you use it. There is nothing to install.

## The six pages

- **Plan** answers "I have this much chaos and gold, what now?". It spreads your money over a few items and shows the swap, what to buy, what to sell for, and the worst prices you should accept. Skip takes an item out of the plan until you bring it back.
- **Find items** lists items that sell for more than they cost, both ways. Prices come from the game's own trades of the last 8 finished hours. Items marked "daily" only have poe.ninja's daily average. New prices are fetched at most every 5 minutes, and the first time takes longer because it downloads 8 hours. "Your result" is the profit % you really made with that item. The live price in game always decides.
- **Trade** does the numbers. Hold Alt in game, take a screenshot, press Ctrl+V. It reads the item names, both price lists, and the Chaos, Exalted and gold in your bag. Then it plans how many to buy, starts a round, and shows one order at a time.
- **My trades** keeps every finished trade. "Start counting from now" is a clean slate: older trades stay in the list and in the ratings.
- **Item ratings** ranks your own finished trades by profit %, which is profit divided by the chaos you put in. An item is proven after 3 trades.
- **Gold** tells you which vendor items deserve a Regal Orb and an Omen of Bartering. The limits follow the Omen price: it uses the poe.ninja average, or the price you typed for the next 2 hours. Add your items with their vendor price, and it says what to do with each one. "Finish and learn from these" adds your results to the odds.

## How it decides

- It buys the cheap sellers right away when the gap is 15% or more. Waiting in line above the top buyer is offered too, and is picked when it earns more than twice as much.
- It asks just under the first big group of sellers. A handful of cheaper ones is ignored.
- Swaps are set about 1.5% worse than the list so they fill at once. The change comes back.
- A swap fits in the bag (60 slots of 20) and stays around 1,000 Exalted. Bigger buys are split.
- The next order always comes from what you hold, so a half-filled order needs no extra thinking: enter what you got, or paste a screenshot with your bag visible and confirm.
- Prices older than 6 minutes are not used for a new order.

## Screenshots

Reading happens on your PC by comparing pixels, without any online service. It is made for a 1080-line screen, where the game draws its text the same way every time. Other screen sizes are shrunk first and can be misread, so the program tells you to check. A new item asks for its name once. Every list has a Fix button.

The program never clicks or types in the game, and the game has no public feed for live orders (only for finished hours), so you place every order yourself.

## Your data

Everything is in `data/flips.json`, on your PC only. The first change of each day also keeps a copy in `data/backups`. When you update to a newer version, copy your `data` folder across.

The first start loads the 8 rounds traded on 2026-12-24 and the open Omen order.

## Rules it uses

- Gold page: one Omen costs its chaos price in gold plus the 120 fee. One chaos counts as the gold your own trades used to earn it. "From" is the item price where 10 items with one Omen each end in profit 80% of the time, "safe" is 95%, based on your measured sales. Low results are bought back and sold normally, and a second Omen on the same item gives the same price again.
- Bid 1 Exalted above the top buyer, or 2% on pricier items. Sell just under the first seller.
- A gap of 15% or more is a go, 8 to 15% is small, less is a skip.
- One round never plans more than a tenth of what an item trades in an hour (the slower side of the two).
- Hourly prices are careful: the worse of the last 2 hours and the middle of the last 8, so a few crash sales can't fake a gap.
- A plan needs a gap of 15% now, open in at least 6 of 8 hours, 20 trades per hour, and a known gold fee. The gold for a Divine sale includes swapping the Divines back to Chaos.
- `seed/ids.json` links the game's internal item ids to names. It was made by comparing prices and sales with poe.ninja, so a new league's items need to be added there.
- Gold fees come from poe2db.tw (read 2026-12-24). Items without a known fee are marked, and the fee you type is remembered.

Tests: `npm test`
