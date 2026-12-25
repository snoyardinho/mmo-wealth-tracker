# PoE2 flip tracker

A small local program for flipping items on the Path of Exile 2 Currency Exchange: buy with Exalted, sell for Chaos.

## Start it

You need [Node.js](https://nodejs.org) (LTS, version 20 or newer). Double-click `start.bat`. It opens http://localhost:5178. Keep the black window open while you use it. There is nothing to install.

## The four pages

- **Find items** reads poe.ninja when you press Refresh and lists items that sell for more in Chaos than they cost in Exalted. poe.ninja gives daily averages, so use it to choose what to check in game. New prices are fetched at most every 5 minutes.
- **Calculator** turns the live prices you type into exact swap, buy and sell orders, with profit and gold cost.
- **My trades** keeps open and finished trades. "I placed the buy order" in the calculator adds one and updates your Chaos, Exalted and gold.
- **What to focus on** ranks your own finished trades by item and method. It sorts by profit %, which is profit divided by the chaos you put in.

The game has no public price feed for live orders, so live prices are typed by hand.

## Your data

Everything is in `data/flips.json`, on your PC only. The first change of each day also keeps a copy in `data/backups`. When you update to a newer version, copy your `data` folder across.

The first start loads the 8 rounds traded on 2026-12-24 and the open Omen order.

## Rules it uses

- Bid 1 Exalted above the top buyer, or 2% on pricier items. Sell just under the first seller.
- A gap of 15% or more is a go, 8 to 15% is small, less is a skip.
- "Rough profit per round" is limited by your money and by about 0.5% of what sells per day.
- Gold fees come from poe2db.tw (read 2026-12-24). Items without a known fee are marked, and the fee you type is remembered.

Tests: `npm test`
