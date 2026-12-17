# False Colours

A hidden-team turf war played around a house with phones and QR codes.

Two secret teams, Red and Blue, fight over 10 sites. Nobody knows who is on which team. Players scan a site, hold for 5 seconds to **arm** it, and **trigger** the claim later from anywhere. Bullets come from a generator, but shooting a teammate kills you too. Each team has a secret **watchword** for finding each other.

## Running it

```
npm start        # http://localhost:3000
npm test         # rules checks + end-to-end server check
```

No dependencies: plain Node.js (18+). Deploy to Render as a Web Service with `render.yaml` (free plan works; the app pings itself during a game to stay awake).

## Files

- `game.js` — the rules engine. Decides who may know what: living players never receive site colours, teams or live scores. A site's colour is only sent in reply to a camera scan.
- `server.js` — HTTP server, live updates by Server-Sent Events. Scans and arms only update ghosts and the acting phone, so nobody can notice an update arriving when someone else acts.
- `public/` — the phone app (lobby, briefing, home, site screen, generator, Ghost Mode, game over replay, printable QR cards).
- `test/` — rules and end-to-end tests.

## Setting up a game

1. Host taps **Print QR cards** in the lobby and prints them once. The codes are permanent, so the same cards work every game.
2. Put the 10 site cards around the house and the generator card somewhere central.
3. In the lobby, the host names each site after where its card is (e.g. Site 3 = Laundry). Names are kept for the next game and can change any time in the lobby; the QR codes never change.
4. Everyone joins with the 4-digit code (or scans the lobby QR).
5. Host sets the options and starts.

**Debug mode** (host, in the lobby) adds bots and buttons to fake scans, so the whole game can be tested alone.

## Key rules in the app

- Site screen opens only from a camera scan, closes after 3 s untouched (checked by the server too).
- Arming needs a full 5 s hold, checked by the server.
- One arm and one bullet per player.
- Triggering is blocked while the site is locked; the arm stays valid until it expires.
- Wins: all 10 sites (instant) · 7+ sites held for 60 s · points target · eliminate the other team · time up → most sites, then points.
- Eliminated players get Ghost Mode: everything, live, plus a ghost chat.
