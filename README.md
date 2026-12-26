# Agent Cricket Darts

Smart TV scoreboard, Cloudflare Workers backend, and ESP32 firmware for modding a **WIN.MAX WMG08580** electronic soft-tip dartboard to broadcast live scores onto a TV.

## Features
- **Authentic Pub Chalkboard UI (Default):** Weathered Welsh slate surface, mitered dark pub oak frame, bottom wooden chalk ledge with chalk & felt duster, and rough hand-drawn chalk marks (`/`, `X`, `⊗`).
- **3 Rotatable Display Views (`V` key or top-right `Classic` pill):**
  1. **Classic** — Full Cricket grid (`20–15` + `BULL`) and scores.
  2. **Big Scores** — Every player's total score huge across the screen.
  3. **Turn Focus** — Active thrower takes center stage with giant score & live Cricket marks strip.
- **All 20 WIN.MAX WMG08580 Games (`G01–G65`):** Cricket, Cut-Throat Cricket, No-Score Cricket, Scram, 301–901 (with Checkout Hints), Count Up, High Score, Round the Clock, Shanghai, Double Down, Killer, All Fives, Golf, Baseball, Bowling, Football, Steeplechase, Shove a Penny, Nine Dart Century, and Green vs Red.
- **Big Pull-Darts Countdown Timer:** Pops up after Dart #3 (`10s` default, `15s` patio pace, `6s` quick, or `Manual Hold`) with a circular chalk countdown ring, `+5 Sec` button, `Undo Last`, `Ready Now` skip, and automatic **Board Shield** bump absorption (`+3s` on accidental bumps while pulling soft-tip darts).
- **Agent Cricket Celebration Cutaways & Hall of Fame Top 3:** Retro bowling-alley-style stinger animations on Bullseyes, Hat Tricks, 100+ turns, Closed numbers, Busts, and breaking into the All-Time Top 3.
- **Outdoor Alexa Lights Hook:** Fires a Voice Monkey / IFTTT webhook via the Cloudflare Worker proxy to flash outdoor patio lights on Bullseyes, Hat Tricks, or Game Wins.

## Project Structure
- `public/index.html` — Complete Pub Chalkboard TV & phone-responsive scoreboard web app.
- `public/assets/` — Custom **Agent Cricket** emblem (`agent-cricket-logo.png`) and slate texture assets.
- `src/worker.js` & `wrangler.toml` — Cloudflare Worker serving static assets, receiving live ESP32 hits (`/api/hit`), syncing All-Time Top 3 records in KV (`/api/records`), and proxying Alexa Routine webhooks (`/api/alexa-trigger`).
- `esp32/agent_cricket_dartboard.ino` — Starter Arduino IDE 2.x firmware for a 38-pin `ESP-WROOM-32` (`WiFiManager` + `ArduinoJson`) with serial matrix calibration mode.

## Quick Deploy to Cloudflare Workers
```bash
npx wrangler kv namespace create DARTS_KV
# Paste the returned KV id into wrangler.toml, then:
npx wrangler deploy
```
