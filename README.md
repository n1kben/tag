# Rooftop Fu

A 3D game of tag on a cardboard city. Race over ruler bridges, bounce off drums and double back on binder-clip ladders. When a chaser lines up a big jump, drop Frost behind you just before takeoff.

## Play online

1. Choose **Create room**. It starts with 15 wind-up bots. The invite button copies a link, or friends can enter the five-character code under **Join room**.
2. Pick a toy and open **Loadout**. Equip three distinct items for the running half. Each player keeps their kit in their browser.
3. Open **Rules** to pick the first role, each side’s time (15 seconds to five minutes) and bot difficulty. By default everyone chases Normal bots for 90 seconds, then runs from them for another 90. The host can adjust rules and the bot count between matches. Saving changed rules clears ready checks.
4. Ready up. Each side starts with a three-second countdown. Getting tagged or falling costs you about a second and ends your streak. You respawn on the same side.
5. Win with the **longest single life as a runner**. Total time alive breaks ties, followed by tags and chasers sent off the roof. The board only ranks people. Your current run, personal best, total and leader are on screen. Hold Tab or Select for the full board.

**Play solo** starts with five bots and no invite code. Local players can still join. Rooms fit 24 players including up to 20 bots. Use the + and − next to the robot to tune the crowd. At zero bots, people alternate teams in join order. The timers are for the host’s side, so use equal times for a fair race between friends. Anyone joining mid-match takes their side's current role. The arena scales with the starting roster and stays put until the next match.

## Controls

| Action | Keyboard | Xbox layout |
| --- | --- | --- |
| Move or aim | WASD or arrows | Left stick or D-pad |
| Jump | Space | A |
| Tag | J, K, L or Enter | Any item button |
| First item | J or Enter | X or RT |
| Second item | K | Y or LB |
| Third item | L | B or RB |
| Scores | Hold Tab | Hold Select |
| Match menu | Esc | Start |
| Choose in menus | WASD or arrows, then Enter or Space | Stick or D-pad, then A |
| Back or cancel | Esc | B |
| Change a rule or volume | Left or right | Left or right |

Follow the focus ring to **Rules**, **Loadout** or the top-right audio gear. Select the pencil to edit your name with the on-screen keyboard. You can also type directly. Back returns to the button you came from.

On Nintendo and Xbox layouts, **A selects and B goes back**. The buttons sit in different places. In a match, press + or Start to open the menu. Esc opens it on keyboard and goes back one screen at a time.

Optional Xbox shortcuts include X for Rules, Y for Loadout, Select for audio and the bumpers to change toys. Start saves a kit or rules, or readies up in the lobby. Rebind jump and all three actions at the gamepad on your card or in the match menu. The browser remembers keyboard bindings and each pad model. M toggles music. P shows network and render stats. The match keeps going with a menu open.

For split screen, join on another controller with A or Start, or with Enter or Space on a free keyboard. B on that pad or Esc on that keyboard drops that seat in the lobby. Up to four local players can join an online room. Touch controls appear after a tap on phones and tablets.

## How to get away

- **Keep momentum.** Tap jump for a short hop, hold for a full leap. Jump within 50 ms of landing for an extra 8% top speed per hop, up to 40%. The pitch climbs with the streak. Steer in the air or reverse to fake a landing.
- **Use height.** Hold up against the front of a fort, let go to hang, then jump sideways. A lower ladder can save a fall. Jump on a star drum for a high bounce. Jump off a teammate for extra height or land on a chaser to stun them.
- **Bait a chase.** Step onto a clipped ruler to start it cracking. You have 0.65 seconds to get off, then it takes six seconds to come back. Guarding the far lip can bounce a chaser into the gap.
- **Sell a landing.** Jump on a blue fan to follow the wind dots, or run past it and watch the interceptors head the wrong way. On a belt, jump near the end. On a spinning record, run with the arrows and jump when the rim points at the next roof.
- **Time the crossing.** Ride a sliding book, jump off a rotating ruler, or go straight across a red drawer before the lights flash. Traps travel with moving floors. A frozen chaser on a closing drawer is in trouble.
- **Double back.** Walk through either face of a star or diamond door to come out at its match. Chasers can follow. Throwables travel through too, so tap Frost as you come out to catch the next toy in line.
- **Read the bots.** Red bots chase, mint bots run. A chaser leans back and shows an exclamation mark before committing to a tag. Dodge late at the lip and you get a Fake-out if the bot misses and falls. When chasing, aim to meet a runner at the next landing. Tags need close contact and an open line of sight.
- **Tune both halves.** Easy chasers follow your heels and signal tags early. Easy runners pause briefly after landing and use fewer items. On Normal, some chasers try to meet you at shortcut exits. Hard bots turn sooner, sidestep a head-on chase and chain items more often. Bait a dodge and catch the landing. Speed, reach and cooldowns stay the same.

## Runner kits

Tap a throwable to drop it behind you at a run. Hold to plant your feet, turn with movement and charge a longer throw. The camera follows your aim. The dotted arc shows the flight and the dashed ring marks the reach of the burst. Release to throw. Press once to set a trap or use an instant item. Timers recharge independently, and respawning refreshes your kit.

| Try this kit | Play |
| --- | --- |
| Frost, Gong, Dash | Freeze a jumper, shatter the ice with Gong if they land, then dash across the next gap. |
| Bubble, Gust, Sky Step | Float a chaser, turn and blow them sideways. Use your extra jump to escape. |
| Vortex, Chain Zap, Firework | Pull the pack together, chain a stun and scatter them. |
| Snow Trap, Parry, Magnet | Cover the landing, reflect a tag and draw a chaser off balance. |
| Spring, Slam, Hot Feet | Launch high, slam down for a stronger shockwave and sprint out. |
| Syrup, Pinwheel, Peel | Slow a crossing, blow chasers off line and leave a slippery landing. |

Flash dazzles nearby chasers. Pop Trap goes off underfoot. Spring and Peel can catch friends too, and the strongest blasts give teammates a smaller shove. A brief recovery window prevents repeated freezes and stuns. Send multiple chasers off the roof within three seconds for a combo.

## Develop

Use Node 22 and npm. The dev client runs at http://localhost:8080 and proxies the WebSocket to port 3001.

```sh
npm ci
npm run dev
npm run check
npm run build
npm start
```

`npm run check` type-checks the game and runs the simulation, parkour, tag, item, match, input, network and codec tests. For repeatable tuning, run these without a browser.

```sh
npx tsx scripts/sim-match.ts 4 15 1337
npx tsx scripts/balance.ts 6 4 15 Hard
npx tsx scripts/net-bench.ts all 186 3 4 15 both
```

The first two use simulated players to measure tags, falls, stalls, pressure and survival across both halves. For the balance script, select Easy, Normal (default) or Hard. The simulated friends always play at Normal. The network bench runs the game and client prediction through simulated delay, jitter and packet loss. The stand-ins use bot inputs and cannot measure how a real group feels.

With a local server running and Chrome installed, run the browser checks headlessly. The full test covers custom timers, difficulty, the switch, respawns, results and rematch. The shorter one starts four clients, including one on WebSocket, and tests joining mid-game.

```sh
npm run e2e
npx tsx scripts/dm-e2e.ts http://localhost:8080 /tmp
npx tsx scripts/check-udp.ts http://localhost:8080
npx tsx scripts/check-pad.ts http://localhost:8080
npx tsx scripts/check-rules.ts http://localhost:8080 /tmp
npx tsx scripts/check-runner-pad.ts http://localhost:8080
npx tsx scripts/check-combo.ts http://localhost:8080 /tmp
npx tsx scripts/check-touch.ts http://localhost:8080
npx tsx scripts/check-name-input.ts http://localhost:8080
npx tsx scripts/check-you-label.ts http://localhost:8080
```

The combo check stages a 19-player chase and sends the simulation's packets to Chrome. It saves the Frost hit and the follow-up Gong as `combo-frost.png` and `combo-shatter.png` in the output directory.

## Under the hood

- `src/shared/map.ts` defines the roof layout. `routes.ts` computes moving surfaces from the 60 Hz simulation tick for prediction, rendering and throw previews. `nav.ts` checks candidate jumps with real movement inputs. `src/server/bots.ts` and `shortcuts.ts` plan timed crossings and intercepts from visible motion.
- `src/shared/items.ts` defines the catalog and flight. `sim.ts` runs movement, button edges, cooldowns and aim on both sides. `src/server/items.ts` handles contact, effects and combos. `src/server/match.ts` owns the two halves, player history and scores.
- The server steps at 60 Hz and sends binary snapshots at 30 Hz. WebRTC sends the four newest pending inputs in each unordered packet. Sequence numbers let the server ignore repeats. The WebSocket carries the lobby, events and fallback gameplay. The client predicts its own movement, replays unacknowledged inputs and interpolates other players.
- Close tags use the attacker's view time, bounded to 16 ticks (267 ms). Each lunge tick can flag a clear miss on the chaser’s screen, so a correction during a stall won’t turn an empty swing into a hit. The server checks reach, angle, current gap and both sight lines. A same-tick parry wins independently of join order.
- `src/client/world.ts` batches the 3D scenery by roof. `paper.ts` paints the textures, `characters.ts` builds and animates the toys and `stickers.ts` holds the item artwork. The title illustration in `public/toybox.png` was generated with OpenAI's image tool from the toy rooftop concept. The game and portraits render live in Three.js.
- `/?practice` starts a solo match directly. `/?cam=0,-3,40&players=19` shows the arena. Use `?udp=0` to force WebSocket. `?dpr=1` pins render resolution, `?noaa` disables antialiasing and `?noshadow` disables shadows. `?lite` uses half resolution without shadows.

## Hosting

The production server serves the page and WebSocket on port 8080. The supplied systemd service binds to loopback behind an HTTPS proxy.

```sh
git clone https://github.com/n1kben/tag.git ~/projects/rooftop-fu
~/projects/rooftop-fu/deploy/update.sh
```

Running `update.sh` pulls, builds and restarts the user service, ending active matches. For the service to survive logout, enable lingering with `loginctl enable-linger $USER`.

For direct WebRTC gameplay, route UDP port 40000 (`RTC_PORT`) to the server as well. `RTC=off` disables the channel. The existing TCP-only setup also works with `tailscale funnel --bg --https=10000 http://127.0.0.1:8080`. Press P in a match to see whether you have UDP or WS.
