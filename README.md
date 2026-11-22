# TOY BLASTERS — Phase 2 online gameplay

This project adds a server-authoritative online team match to the existing browser game. The original offline game remains available from **Play** and is still run by its original browser simulation. Online matches use a separate Node.js simulation; the browser sends inputs but cannot tell the server that a hit, damage, kill, score or pickup happened.

## What is implemented

- Private five-character room codes, host and Ready status, and 30-second disconnect reservations remain.
- The host sets map and team size. Seats are assigned by the server, with at least one player per team. Uneven teams such as 3v2 are supported.
- `MAX_ROOM_PLAYERS` is a server setting from 2 to 12. Default is **6**. A room cannot exceed that configured maximum.
- Only real connected players occupy seats. There is no bot fill. A match starts only when every selected seat is occupied, connected and ready.
- Online movement, jumping, crouch, prone, ladders, aim, firing, all eight existing weapons, weapon/ammo/health pickups, grenades, grenade-launcher shells, destructible cover and barrels, damage, deaths, assists, killstreaks, respawns and match results are simulated by the server.
- The server advances at a fixed 60 simulation steps per second and sends room snapshots at 20 per second. The browser interpolates player snapshots and uses the existing sprite, map, sound and HUD drawing.
- Server validates input fields and sequence numbers, applies event and connection rate limits, and does not accept client hit/damage/score claims.
- A disconnected player is removed from the field during the 30-second reservation; reconnecting restores their reserved slot and returns them to the match at a fresh spawn. Once the reservation expires, the seat is released.
- All four existing maps and all eight weapon definitions are retained. The untouched Phase 1 source backup is in `backup/toy-blasters.original.html`.

## Important limits and unfinished details

- This is real-time online gameplay, but it does not include lag-compensated hit rewind. A player may need to lead moving opponents on a slow connection.
- The client does not predict its own movement from unacknowledged input. It interpolates snapshots about 90 ms behind and adds only a small extrapolation. The server applies the most recent validated input rather than replaying a tick-by-tick acknowledged input history.
- Bullets are included in every 20 Hz snapshot rather than sent as separate spawn/end events. This works but uses more network data than an event-based projectile stream.
- Online start has no countdown or starting-class loadout selection. The regular death/kill feed is present, but there is no killstreak announcement feed, floating damage number or dedicated hit-flash UI.
- Match end is the 30-kill limit or five-minute timer; it does not end early when one team disconnects or empties. After results, the room remains ended. The **Again** button leaves the room; there is no in-room rematch/reset flow.
- The server currently uses a 135-unit crate-break radius for explosions rather than preserving the original per-explosion differences.
- Offline play still follows the original local simulation, but three small, `NET.on`-guarded integration points were added to route online actions, prevent browser auto-pause during online play, and select the online frame loop. Offline behavior was not visually or behaviorally regression-tested in a browser here.
- Lobby and match state are in server memory. A server restart or redeploy ends active rooms and matches; it does not persist scores or rooms.
- Run a single Render instance for this version. The in-memory Socket.IO adapter is not a multi-instance shared session store.
- The current sandbox did not have Socket.IO installed and has no network access. The real Socket.IO integration test is included but **was skipped here**. A Node VM smoke test with a stub DOM did load the online browser hooks, start a match, send input, receive a snapshot and stop cleanly; it does not verify real rendering or touch behavior. A real server boot, browser-runtime smoke test, Render deployment, physical phones, Android Chrome and iPhone Safari could not be tested from this environment.

## Run locally

Requirements: Node.js 18 or newer and npm.

```sh
npm install
npm start
```

Open `http://localhost:3000` in a browser. To run automated tests:

```sh
npm test
```

After dependencies are installed, this runs the deterministic room/simulation tests and the real Socket.IO integration test. The integration test starts an actual local server, connects five Socket.IO clients, creates a 3v2 room, readies/starts the match, and checks that server movement appears in client snapshots.

## Deploy on Render

1. Extract the ZIP. Upload the **contents** of the `toy-blasters-online` folder to a GitHub repository (so `package.json` is at the repository root). Do not upload only the ZIP as an opaque file.
2. In Render, choose **New + → Web Service** and connect that GitHub repository.
3. Set the runtime to **Node**. Leave **Root Directory** empty if `package.json` is at the repo root; otherwise set it to the folder containing `package.json`.
4. Use these commands:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. Add this environment variable:
   - `MAX_ROOM_PLAYERS` = `6`
6. Optional: set the health-check path to `/healthz`. The route returns the active capacity and is suitable for a Render health check.
7. Create the Web Service and wait for the deployment to finish. Open the Render URL on each phone; all clients must use the same URL.
8. For LAN-only testing instead, run the server on a computer and open `http://COMPUTER-IP:3000` on the phones. Allow inbound TCP port 3000 on the private network firewall.

Render supplies `PORT`; the server binds to `0.0.0.0` and uses that value automatically. Do not set multiple instances for this in-memory version. Any restart/redeploy clears active rooms.

### Change the maximum capacity

In the Render service's **Environment** settings, set `MAX_ROOM_PLAYERS` to an integer from `2` to `12`, then redeploy. The default is `6`. The host's Team A and Team B sizes must each be at least one and their sum cannot exceed this server maximum. For example, with the default maximum, the host may configure 3v2 or 3v3.

## Test with phones

1. Deploy or start the server and open the same game URL on five phones (or use fewer phones to check a smaller host-selected team configuration).
2. On phone 1, tap **Online Lobby → Create room**. The host can set, for example, Team A `3` and Team B `2`.
3. On phones 2–5, join with the displayed room code. Confirm the player count and team lists show five connected human players.
4. Each phone taps **Ready** on its own row. The host starts the match only after all five selected seats are ready.
5. Move, jump, aim and shoot from multiple clients. The server snapshots should update every client. Test pickups, all map areas, weapons, grenade and grenade launcher; combat actions are server-resolved.
6. Disconnect one phone for less than 30 seconds, then reopen the same URL. It should return to its existing slot and re-enter at a fresh spawn. After the reservation expires, a new player can take that open lobby seat (a match already in progress does not accept new entrants).
7. To test rejection at capacity, configure a room to its chosen size, fill it, then try joining from one more phone.

The real Socket.IO integration test in `server/test/socket.integration.test.js` runs the core of this flow automatically after dependencies are installed. Browser rendering and touch controls still need hands-on phone testing.

## Tests performed for this build

- **Ran here:** 18 automated room/simulation and browser-hook tests passed. These test configurable capacity, 3v2 seat assignment, host/Ready gating, movement through the lobby to identical client snapshots, damage, kills, assists, respawns, scoring, mid-match disconnect/reconnect, match results, 30-second expiry, rate limiting, and event preservation across reconnect snapshots, and online browser-hook startup/input/snapshot/stop using a stub DOM.
- **Not run here:** the real Socket.IO multi-client integration test. Node.js, Express and the game's source were available, but `socket.io` and `socket.io-client` were not installed and network access is disabled. The test runner reported that test as skipped for that reason; it was not counted as passed.
- **Not run here:** real Socket.IO server startup/HTTP health route, Render deployment, physical-phone test, Android Chrome, iPhone Safari, or actual-browser rendering/touch/game-feel verification.

## Files

- `public/index.html` — existing game plus online lobby and browser renderer hookup
- `public/online-lobby.js` — room UI, reconnect flow and Socket.IO event handling
- `public/online-play.js` — validated input sending and snapshot interpolation using the existing renderer
- `public/lobby.css` — lobby and connection-status styles
- `server/index.js` — Express, Socket.IO, HTTP health route, connection limits and server factory
- `server/lobby.js` — private rooms, configurable seats, validation, reconnect lifecycle and fixed-step match loop
- `server/sim/game.js` — server-authoritative map, movement, physics, weapons, projectiles, damage, scoring and match simulation
- `server/test/` — deterministic tests and real Socket.IO integration test
- `backup/toy-blasters.original.html` — byte-for-byte original uploaded game
