# SOCCER MOD 2026 (`Mods/soccer`) — Sports Physics, 3D Drawing & High School Sandbox

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope & Provenance:** Archive-verified technical analysis of the sports physics engine, 3D drawing tools, musical instruments, RC vehicles, gadgets, and `The_Highschool.rfa` campus inside **SOCCER MOD 2026** (`Mods/soccer/`).
>
> **Companion document:** [SOCCER MOD 2026 Declarative Computing & Board Games](./01-declarative-computing-and-games.md) · **Related references:** [Vanilla Objects & Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Vanilla Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Ohanami Vocaloid Piano](../ohanami/01-ohanami-architecture-and-mechanics.md) · [Throw Architecture](../Throw/01-throw-architecture-and-mechanics.md) · [GCMOD Remote Droids](../GCMOD/01-mod-overview-and-mechanics.md)

---

## 1. Soccer Physics Engine: Ball, Kicking, 7-Color Trail Bus & Catching

### 1.1 The Physics Soccer Ball (`HandWeapons/Balls/soccer_ball/` & `futsal_ball/`)
- `soccer_ball` (`497` lines) and `futsal_ball` (`33` lines) are ultra-light rigid-body `PlayerControlObject`s (`mass 1`, `drag 0.01`, `gravityModifier 1`, `hasMobilePhysics 1`, `hasCollisionPhysics 1`, `hasResponsePhysics 1`, `explosionRadius 0`, `explosionDamage 0`, `hpLostWhileUpSideDown 0`, `timeToLiveAfterDeath 0`).
- `collision_Armor/Soccer_Ball.con` zeros out terrain/impact damage against `defGroup 258` so the ball can bounce violently across grass, walls, and crossbars (`collision_Armor/crossbar.con`) without exploding.
- `Buildings/soccer_goal/Objects.con` uses `ObjectTemplate.addToCollisionGroup c_CGProjectiles` so goal nets interact predictably with ball/projectile collisions.

### 1.2 Impulse Kicking via Ephemeral `KickCollision` PCOs (`HandWeapons/Kick/` & `KickCollision/`)
Because Refractor 1 soldiers cannot natively impart strong controllable kick impulses to a physics PCO, `HandFireArms Kick` synthesizes kicking physics on demand:
- **Pass (`c_PIFire`, `Kick`, `velocity 40`)** and **Power Shot (`c_PIAltFire`, `Shoot`, `velocity 80`)** fire **`4` simultaneous `addFireArmsPosition` `KickProjectile`s** (`0/-1.5/-3`, `0/-1.5/-2`, `0/-1.5/-1` pitched `-30°`, plus `0/0/-1.5` pitched `+10°`, `timeToLive 0.034 s`).
- Each `KickProjectile` embeds `ObjectSpawner KickCollisionSpawner` (`TimeToLive 0.001`) that spawns **`PlayerControlObject KickCollision`** (`hitpoints 1`, `criticalDamage 1`, `hpLostWhileCriticalDamage 1`, `material 55`, `timeToLiveAfterDeath 0`).
- This transient invisible foot-collider spawns directly behind/beneath the `1 kg` ball at `40` or `80 m/s`, imparting a clean rigid-body impulse that launches, chips, or passes the ball before self-deleting in a single tick.

### 1.3 7-Color Team-Touch & Ball-Trail HP Memory Bus (`soccer_ball/Objects.con`)
`soccer_ball` encodes which jersey color (`Red`, `Blue`, `Yellow`, `Green`, `Orange`, `Sax`, `Purple`) last touched the ball inside a `10,000 HP` register:
1. Each color's kick carries a dedicated proximity `SupplyDepot` (`soccer_ball_1..7_damager_depot`, `radius 2`, dealing `-1` through `-7 HP`), dropping the ball from `10,000` to `9999..9993`.
2. At `HP 9999..9993`, `soccer_ball`'s `addArmorEffect` decoder spawns the matching color mark (`e_soccer_ball_mark_red..purple_spawner`) and fires a calibrated secondary damager (`e_ball_healer10damager`..`70damager`) to jump HP into that team's dedicated trail slot:
   - `9990` → `e_ball_trail_red` · `9980` → `e_ball_trail_blue` · `9970` → `e_ball_trail_yellow` · `9960` → `e_ball_trail_green` · `9950` → `e_ball_trail_orange` · `9940` → `e_ball_trail_sax` · `9930` → `e_ball_trail_purple`.
3. Guard thresholds immediately below each slot (`9992`, `9989`, `9979`, `9969`, ..., `9929`) trigger `e_soccer_ball_healer_spawner`, resetting the ball's HP back to `10,000` so the next player's touch writes a fresh color cleanly.
4. `damage_system/Catch_Ball.con` uses the same integer-encoding trick (`attGroup 259 / 440..443 → defGroup 258` dealing `9900`, `9902`, `9903`, `9904`, `9905`) to trigger team-colored catch effects (`e_hand_red / yellow / green / orange`).

### 1.4 Ball Catching, Holding & Placing (`Catch_Ball` → `e_BallSupply` → `Put_Ball`)
- **`Catch_Ball`** fires `CatchBallProjectile` (`timeToLive 1`) carrying `SupplyDepot ball_killer_depot` (`radius 2`), destroying the live ball on the ground.
- As the ball reaches `4..0 HP`, `addArmorEffect` fires **`e_BallSupply`** (`Objects/Effects/e_BallSupply/Effects.con`), which spawns `BallSupply` (`BallSupplyDepot`, `radius 2`, `BallCatchDepot`, `radius 30`) to refill the catcher's `AmmoType 2` ammo — immediately enabling **`Put_Ball`** (visually holding the ball in hand via `soccer_ballLod` + `Free_Throw`).
- **`Put_Ball` (`damage_system/put_ball.con`):** Aiming at the ground fires `attGroup 438` (`damageMod 0.0`, `setEffectTemplate e_put_soccer_ball`) to place a fresh live physics ball right where you point.

### 1.5 Goalkeeper Diving Shield (`gk_step`), Throttle-Triggered Sprint & Multi-Sport Arsenal (`107` HandWeapon Folders)
- **Goalkeeper Lateral Dive & Physical Blocking Shield (`HandWeapons/gk_step/Objects.con`):**
  - Mounts two zero-damage `FireArms` — **`jump_left` rotated `90/-65/0`** (`c_PIFire`) and **`jump_right` rotated `-90/-65/0`** (`c_PIAltFire`) — each firing `WhistleProjectile` with **`ObjectTemplate.fireingForce 10000`**. Left-click physically catapults the goalkeeper sideways-and-up (`65°` pitch) to the left, right-click dives to the right.
  - Simultaneously attaches **`SimpleObject keeper_collision`** (`hasCollisionPhysics 1`, `geometry keeper_collision_blue`) directly onto the handweapon so equipping `gk_step` projects an expanded physical blocking hitbox in front of the goalkeeper's hands.
- **Throttle-Triggered Infinite Sprint (`Items/Common/Objects.con`):**
  - Unlike GCMOD's jetpack-button sprint, `ActiveKitPart sprint` binds **`ObjectTemplate.setTrigger PIThrottle`** (standard `W` forward key!) with `ActiveHeatIncrement 0` (no overheat), `burstFrequency 100`, `setInAirAnimOverride GrenadeAxisFire`, and `setActiveAcceleration 0/14.731/1` — turning normal forward movement into a continuous athletic sprint.
- **Referee Suite:**
  - **Vanishing Free-Kick Foam (`vanishing_spray.con`):** `attGroup 314` stamps temporary white `e_vanishing_spray` foam lines onto grass/dirt.
  - **Offside Line (`offside.con`) & 10-Yard Marker (`10yards_marker.con`):** `attGroup 323 → defGroup 10` projects `e_offside` across the pitch; `RedCard`, `YellowCard`, `Whistle`, `RefereeFlag`, and `StarterPistol`.
  - **Randomized Bib Numbers:** Every `SoccerPlayer*` kit mounts `bibs_numbers` with **`ObjectTemplate.setRandomGeometries 15`**, automatically assigning random squad numbers (`1–15`) across players without needing 15 separate kits.
- **Baseball (`Baseball_Bat`, `Bunt`, `Baseball_Pitching`, `Baseball_Catch`, `pitching_machine`):**
  - `Baseball_Bat` swings `KickProjectile` at **`velocity 2000`** (`roundOfFire 13`) for home-run hits, with alt-fire `Bunt` (`c_PIAltFire`) for soft taps; `pitching_machine` fires `velocity 45` pitches (`roundOfFire 5`).
- **Single-Click 10-Pin Bowling & 12-Pin Mölkky Rack Setters (`HandWeapons/bowling/`, `molkky/`):**
  - `bowling_pin_setting` registers `10` exact equilateral-triangle `(x, 0, z)` offsets via `addFireArmsPosition` (`0/0/0`, `±0.15/0/0.26`, ...) so one trigger pull spawns a geometrically exact 10-pin rack onto the lane; `molkky_setting` uses the same trick for Finnish Mölkky pins.
- **Additional Playable Sports:** **Volleyball** (`collision_Armor/volleyball.con`, `Volley_Ball_Throw`/`Receive`, `volleyball_net`), **Basketball** (`Basket_Ball_Throw`/`Catch`), **Tennis** (`Tennis_Racket`/`Serve`, `tennis_court`/`net`), **Kendo** (`Kendo_Shinai`, `budojo`), **Archery / Kyudo** (`damage_system/bow.con`, `kyudojo`), **Beam Rifle** (`beamrifle.con` + `crown.bik`), **Fishing** (`Vehicles/fishing/`, `c_PIAltFire`-cast articulated rod + `setMinDev 10` random catch), **Tamaire** (`tamaire.con`), **Active Jump Rope (`Vehicles/nawa/`, `1 kg` PCO spinning `nawa_rot1` via `c_PIThrottle`)**, **Hurdles**, **Vaulting Box**, and **Suikawari (`watermelon_set` blindfolded watermelon smashing)**.

---

## 2. Live 3D Drawing & Erasable Surfaces

`Mods/soccer` turns BF1942's projectile impact-effect table into a multi-color freehand drawing system:

| Tool | `damage_system` Table | Mechanism |
|---|---|---|
| **Chalks** (`White`, `Red`, `Yellow`, `Blue`, ...) | `Chalk_Draw.con` (`224` lines) | `roundOfFire 100`, `velocity 50` stream firing color-coded `attGroup 264..270` → `defGroup 15` (`e_chalk_draw_*`) |
| **Whiteboard Markers** (`Black`, `Red`, `Blue`, `Green`) | `whiteboard.con` | `attGroup 395..398` → `defGroup 394` (`e_marker_*`) |
| **Calligraphy Brush (`shodo_fude` + `shodo_paper`)** | `fude.con` / `drawing.con` | Ink strokes stamped onto shodo paper |
| **Field Line Painter (`LineCar`)** | `Line_Draw.con` | Pushable chalk cart drawing crisp white pitch markings |
| **Chalkboard Eraser (`HandWeapons/Eraser`)** | `Eraser.con` | Fires `attGroup 265` dealing **`damageMod 1000` to `defGroup 266`** (the destructible chalk-mark objects!) while triggering `e_eraser_beat` chalk dust |

---

## 3. Playable Musical Instruments & Sliding Piano Bench

Expanding beyond [Ohanami's bullet-played Vocaloid synthesizer](../ohanami/01-ohanami-architecture-and-mechanics.md), `Mods/soccer` ships an entire school music room (`piano`, `piano_d1`, `drumset`, `timpani`, `marimba`, `vibraphone`, `guitar`, `trumpet`, `recorder`, `tambourine`, `metronome`, `music_selecter.con`):
- **3-Stage Linear-Slide Piano Bench (`Vehicles/piano/` & `piano_d1/`):** Because Refractor 1 seats only rotate (not translate linearly), `piano` and `piano_d1` chain **three nested `RotationalBundle` linkages** (`piano_chair_rotation1`, `piano_chair_rotation2`, `piano_chair_rotation3`, all bound to `c_PIMouseLookX`) so moving the mouse left/right glides the player smoothly sideways across the full keyboard width while `pianogunbase` (`c_PIMouseLookY`) aims at black vs. white keys (`damage_system/piano.con`).
- **Vertical Straight-Line Stadiometer (`Vehicles/height_meter/`) & 2-Seat Optometry Chart (`Vehicles/eye_test/`):**
  - `height_meter` applies the same 3-link geometry vertically — chaining **`height_meter_rotation1` (`-90..0°`), `rotation2` (`0..+180°`), and `rotation3` (`-90..0°`)** on `c_PIMouseLookY` (a mechanical **1:2:1 Scott-Russell straight-line scissor linkage**) to slide the height bar strictly vertically up and down.
  - `eye_test` pairs a two-seat PCO (`eye_test` + `eye_test_pco`) where seat 1 points `eye_test_stick` (`±5°` yaw, `±15°` pitch) at a Japanese Landolt-C vision chart.

---

## 4. RC Vehicles, Gadgets, Animals & `The_Highschool.rfa`

- **Pocket-Deployed RC Toys, Recoil-Hopping Animals & Rocket Furniture:**
  - `RC_Tiger_Controler`, `RC_CopterEagle_Controler`, and `RC_Molcar_Controler` are `HandFireArms` controllers spawning `ObjectSpawner` projectiles that deploy miniature vehicles (`RC_Tiger`, `CopterEagle` with `c_ETPlane` + `c_ETRocket` hover lift, `molcar`).
  - **Recoil-Powered Action Moves (`fireingForce`):** `skebo` skateboard **ollie jump** (`skebo_jump`, `fireingForce 200`), `monkey` tackle/leap (`200`/`220`), `rabbit` hop (`140`/`160`), `chair03` rocket office chair (`Boost`, `fireingForce 200`), and `school_buildings/tables` rocket-propelled flying school desk (`rocket_boost`, `fireingForce 100` + `e_rocketfumeback`).
  - Also includes rideable `bicycle_albelt` (dual-engine `c_ETCar`), `jog` scooter (using **`setRandomGeometries 4`** on a `Bundle` for randomized vehicle paint variants!), `wheel_chair`, `Land/panjan` (WW2 Panjandrum rocket wheel), and flyable `pigeon` (`c_ETPlane` wings + alt-fire `pigeon_poop` `material 542`).
- **DSLR Camera & Smartphone (`HandWeapons/D3400/`, `iphone*`):**
  - `D3400_24mm` uses **`ObjectTemplate.useScope 1`**, `setScopeIcon "camera.tga"`, `zoomFov 2.082`, `camera_af_1` autofocus overlay, and `Sounds/shatter.ssc` shutter click to function as a working in-game DSLR camera.
  - `iphone` provides dedicated `iphone_photo`, `iphone_movie`, and `iphone_selfie` handweapons.
- **Defibrillator (`AED`), `microwave` & `Fire_Extinguisher`:** `AED` deploys an automated defibrillator (`damage_system/aed.con`: `attGroup 541 → defGroup 40..42`, `damageMod 1000`); `cyalume` concert glowsticks render live `Movies/cyalume.bik` animation.
- **Campus Hub (`The_Highschool.rfa`):** `ViewDistance 500`, hosting `71` unique spawned interactive systems/kits (all sports venues, classroom PCs, board games, music room, gym, pool, budojo, kyudojo, and WW2 tank playground). Team 1 spawns in 5 `SoccerPlayer*` colors; Team 2 spawns as `Referee`, `Supporter`, `soldier_squid`, `soldier_horse`, and `soldier_niwaka`.

---

## 5. Master Summary of Groundbreaking Refractor 1 Techniques in `Mods/soccer`

| Pattern | Mechanism | Where Used |
|---|---|---|
| **Asymmetric distributed leader election (anti-duplication merge)** | `10` indexed PCO templates (`_0.._9`, `2 HP`) where index `k` only damages `0..k-1`; `HP 1` spawns exactly 1 next-tier object + dual killer | `Suika Game` (`fruits/cherry..melon`) |
| **Sampling-without-replacement hardware RNG** | `136` destructible target slices arranged around a `360°` wheel at `2.647°` increments shot by a `setMinDev 10` gun (hit slice deals tile & self-destructs) | `mahjong/random` (`136` tiles), `daifugo` (`magSize 108`), `suika_randomer` |
| **8-directional cellular automaton** | 8 compass wave-front PCOs + `radius 0.01` `destroyed 1` / `TTL 0.1` `SupplyDepot` logic pulses | `othello/piece_reversing` |
| **High-precision digital clock / scoreboard register** | Single `3,100 HP` PCO binding `addArmorEffect` digit meshes at every integer (`11,425` lines) ticked at `-1 HP/s` | `timer/Timer` (`timer_time`), `othello_piece_rest` |
| **HP-encoded color/channel memory bus with auto-reset** | Unique `-1..-7 HP` codes jump a `10,000 HP` PCO into color-specific `addArmorEffect` slots before a guard healer resets HP to `10,000` | `soccer_ball`, `pc_desk` (`40 HP` `.bik` channel switcher) |
| **On-demand impulse kicking** | `4×` `addFireArmsPosition` `0.034 s` projectiles spawning `1 HP` `TTL 0.001` `KickCollision` PCOs behind a `1 kg` ball | `Kick` / `Shoot` / `Baseball_Bat` → `soccer_ball` |
| **Catch-and-hold inventory handoff** | `Catch_Ball` `SupplyDepot` kills ball → ball death emits `e_BallSupply` refilling catcher's `Put_Ball` ammo | `Catch_Ball` → `e_BallSupply` → `Put_Ball` |
| **Erasable 3D drawing & coin-op button mapping** | `roundOfFire 100` color-coded `attGroup`s stamping `MaterialManager.setEffectTemplate` decals (`defGroup 266`) destroyed by `Eraser` (`damageMod 1000`); per-button `.sm` `defGroup`s | `Chalks`, `Markers`, `Eraser`, `vanishing_spray`, `vending_machine` |
| **Goalkeeper lateral dive + handheld collision shield** | Dual angled `FireArms` (`±90/-65/0`, `fireingForce 10000`) on LMB/RMB + `SimpleObject` (`hasCollisionPhysics 1`) attached directly to the `HandFireArms` | `HandWeapons/gk_step` (`jump_left`, `jump_right`, `keeper_collision`) |
| **Throttle-triggered infinite sprint** | `ActiveKitPart` with `setTrigger PIThrottle`, `ActiveHeatIncrement 0`, `setActiveAcceleration 0/14.731/1` | `Items/Common` (`ActiveKitPart sprint`) |
| **Single-click geometric formation spawner** | `10` exact `(x, 0, z)` triangle offsets on `addFireArmsPosition` firing `ObjectSpawner` projectiles | `bowling_pin_setting`, `molkky_setting` |
| **Accelerating pacer / countdown appliance** | Self-draining PCO (`criticalDamage == hitpoints - 1`) with shrinking `addArmorEffect` intervals (`9 s → 8 s → 7 s...`) or open/spin/ding states | `shuttle_run` (`1,460 HP`), `microwave` (`40 HP`) |
| **3-stage horizontal & vertical straight-line linkages** | Chaining `3` `RotationalBundle`s (`-90°/+180°/-90°` Scott-Russell scissor or lateral slide) bound to `c_PIMouseLookX` / `Y` | `piano`/`piano_d1` bench, `height_meter` stadiometer |
| **Recoil-driven vehicle jumps & rocket furniture** | Downward/rearward `WhistleProjectile` `FireArms` with `fireingForce 100–220` | `skebo` ollie, `monkey`/`rabbit` hop, `chair03`, flying school desks |
| **Randomized squad jersey numbers & vehicle paint** | `KitPart` or `Bundle` with `ObjectTemplate.setRandomGeometries N` | `SoccerPlayer*` (`15`), `Vehicles/jog` (`4`) |
