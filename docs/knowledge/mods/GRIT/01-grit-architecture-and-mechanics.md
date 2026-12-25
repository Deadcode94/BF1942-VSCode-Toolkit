# GRIT — Progressive Unlock Engine, Checkpoint Timers & 6DOF Broadcast Drones

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Complete, archive-verified technical reference for **`Mods/GRIT/`** (*"The Quintessential BF42 Driving Mod"*, v1.0, by Flamin/fo0k). Documents its standalone fork from Interstate '82, its **8-tier deterministic car-unlocking state machine** (`FireArms` → `ObjectSpawner` dispensers + remote finish-line `EffectBundle` unlocks + `*_locked` placeholder vaporizers), **arcade OutRun-style checkpoint fuel/timer drain** (`e_carsoldierdrainer` anti-bail reset), **6DOF hovering broadcast drone camera** (`CamUnit` / `CamUnitAssist1`), **30-second 3D countdown starting gate**, high-torque soft-spring AWD desert rally physics across all 8 GRIT vehicles, and `grit_black_rock_circuit.rfa`.
>
> **Companion files:**
> - [../interstate/01-mod-overview-and-mechanics.md](../interstate/01-mod-overview-and-mechanics.md) — Base Interstate '82 (`game.rfa` & vehicles inherited by GRIT)
> - [../interstate/02-level-mechanics-and-patterns.md](../interstate/02-level-mechanics-and-patterns.md) — Interstate level patterns (stopwatches, negative `SupplyDepot` triggers)
> - [../interstateEpic/01-interstate-epic-delta.md](../interstateEpic/01-interstate-epic-delta.md) — Contrasting stiff tarmac AWD (`Astra`) vs. GRIT's soft desert AWD

---

## 1. Mod Architecture & Exact Diff vs. `Mods/interstate/`

### 1.1 Cascade & Footprint (`Mods/GRIT/Init.con`)
```con
game.setCustomGameName GRIT
game.addModPath Mods/GRIT/
game.addModPath Mods/bf1942/
game.setCustomGameVersion 1.0
game.setCustomGameUrl "http://www.gritmod.com"
game.setCustomGameInfo "The Quintessential BF42 Driving Mod"
```
Unlike `interstateEpic` (which cascades through `Mods/interstate/`), **`GRIT` is a standalone fork** that cascades directly to vanilla `Mods/bf1942/` while bundling Interstate's core `game.rfa` and vehicle/weapon base:

| Archive / File | Size | Exact Delta vs. `Mods/interstate/` |
| :--- | :-: | :--- |
| **`Archives/objects.rfa`** | `3.77 MB` (`1,764` files) | **`+431` added** under `Objects/GRIT/` (`24` folders); **`-523` removed** (strips most legacy Interstate `Objects/Buildings/*`, leaving only `bigrock1..3` & `trackstartlight`); **`4` modified** (`CamaroZ28` & `delorean` bump `addLodDistance 1000`). |
| **`Archives/bf1942/game.rfa`** | `0.91 MB` (`60` files) | **Byte-identical** to `Mods/interstate/Archives/bf1942/game.rfa` (`18` tuned surface/hull materials including `mat 15` friction `2.0` & `mat 45` `materialElasticity -1`, `332` changed `damageMod` cells). |
| **`Archives/standardmesh.rfa`** | `75.90 MB` (`1,067` files) | Custom meshes for all `8` GRIT off-road racers, `yacht`, `Dispenser` booths, `CamUnit`, `timer/timer_01..10`, and `wireframes`. |
| **`Archives/texture.rfa`** | `199.85 MB` (`458` files) | High-res DDS vehicle/dispenser/desert textures (`447` `.dds`). |
| **`Archives/sound.rfa`** | `60.64 MB` (`320` files) | `44kHz`-only WAV bank (`320` files). |
| **`Archives/animations.rfa`** | `2.62 MB` (`471` files) | Minor tweak to `3pAnimationsTweaking.con`; `0` added `.con`/`.inc` files. |
| **`Archives/bf1942/levels/grit_black_rock_circuit.rfa`** | `54.25 MB` (`130` files) | Showcase `worldSize 2048` desert rally circuit (`yScale 1.0`, `ViewDistance 900`, `lodDistance 2500`, `0` embedded level objects — all logic lives cleanly in `Objects/GRIT/`). |

**Engine command diff vs. vanilla `Objects.rfa` (`4` commands):** `GeometryTemplate.scale`, `ObjectTemplate.setAutomaticRollStabilization`, `ObjectTemplate.setBlastAmmoCount`, and `ObjectTemplate.spawnDelay`.

---

## 2. The 8-Tier Progressive Car-Unlocking State Machine

GRIT builds a complete **multiplayer campaign progression ladder** inside pure Refractor 1 `.con` scripts—requiring zero Python, zero server plugins, and zero custom executable patches:

```text
Tier 1: rally_raid      (Unlocked at round start)
  └─> Finish line kills mitsub_pajero_prize_spawner -> unlocks Tier 2 Dispenser
Tier 2: mitsub_pajero
  └─> Finish line kills nissan_pickup_prize_spawner -> unlocks Tier 3 Dispenser
Tier 3: nissan_pickup
  └─> Finish line kills mitsub_L200_prize_spawner   -> unlocks Tier 4 Dispenser
Tier 4: mitsub_L200
  └─> Finish line kills kamaz_prize_spawner         -> unlocks Tier 5 Dispenser
Tier 5: kamaz
  └─> Finish line kills freightliner_prize_spawner  -> unlocks Tier 6 Dispenser
Tier 6: freightliner
  └─> Finish line kills celica_pikes_prize_spawner  -> unlocks Tier 7 Dispenser
Tier 7: celica_pikes
  └─> Finish line kills stratosnew_prize_spawner    -> unlocks Tier 8 Dispenser
Tier 8: stratosnew      (Final reward car!)
```

### 2.1 Stage 1 — Initial Round State (`grit_black_rock_circuit/Conquest/ObjectSpawns.con`)
At map load, **only Tier 1** (`rally_raiddispenserspawner`) spawns as an active dispenser in the paddock. Tiers 2–8 spawn in two places:
- **In the starting paddock:** `*_locked` placeholder billboard PCOs (`Objects/GRIT/dispenser_placeholders/`).
- **At the finish line:** `20,000 HP` trophy podium PCOs (`Objects/GRIT/prizecarspawners/*_prize_spawner`).

### 2.2 Stage 2 — Finish-Line Vehicle-Specific Kill Trigger
Every Tier *N* vehicle carries a mounted negative `SupplyDepot` targeting **only Tier *N+1*'s finish-line trophy podium** (for example, inside `celica_pikes/Objects.con`):
```con
ObjectTemplate.create SupplyDepot stratosnew_prize_spawnerdrainer
ObjectTemplate.radius 20
ObjectTemplate.team 0
ObjectTemplate.addVehicleType stratosnew_prize_spawner -1 -1000000 0
ObjectTemplate.workOnVehicles 1
ObjectTemplate.workOnSoldiers 0
```
Because `SupplyDepot` matches by exact template name, driving Tier 1 to the finish can **only** unlock Tier 2—preventing sequence skipping!

### 2.3 Stage 3 — Remote Paddock Spawner via Death `EffectBundle`
When Tier *N* enters the 20 m finish zone, Tier *N+1*'s `*_prize_spawner` (`hitpoints 20000`, `TimeToLiveAfterDeath 0`) dies instantly and triggers `addArmorEffect 0 e_<next>_prize_spawner`:
```con
rem Objects/GRIT/prizecarspawners/celica_pikes_prize_spawner/e_celica_pikes_spawner/Effects.con
ObjectTemplate.create EffectBundle e_celica_pikes_prize_spawner
ObjectTemplate.timeToLive CRD_NONE/-1/0/0        rem Permanent for rest of round!
ObjectTemplate.addTemplate celica_pikesDispenserbuild
ObjectTemplate.setPosition 172/-16.5/340         rem Offset hundreds of meters back to paddock!
ObjectTemplate.setRotation -90/0/0

ObjectTemplate.create ObjectSpawner celica_pikesDispenserbuild
ObjectTemplate.setObjectTemplate 1 celica_pikesDispenser
ObjectTemplate.setObjectTemplate 2 celica_pikesDispenser
ObjectTemplate.minSpawnDelay 1
ObjectTemplate.maxSpawnDelay 1
ObjectTemplate.TimeToLive 999999
ObjectTemplate.Distance 999999
ObjectTemplate.MaxNrOfObjectSpawned 1
```
- **Breakthrough pattern:** Embedding an **`ObjectSpawner`** inside a permanent (`timeToLive -1`) **`EffectBundle`** at a large relative offset (`172/-16.5/340`) lets an event at the finish line remotely spawn interactive infrastructure back at the starting paddock!

### 2.4 Stage 4 — Locked-Billboard Cleanup & On-Demand Car Dispenser (`FireArms` → `ObjectSpawner`)
1. **Placeholder vaporizer:** The newly spawned `celica_pikesDispenser` (`1,000,000 HP` booth PCO) embeds `SupplyDepot celica_lockeddrainer` (`radius 5`, `addVehicleType celica_locked -1 -1000000 0`), immediately deleting the "LOCKED" sign right where the dispenser appeared.
2. **Direct `FireArms` → `ObjectSpawner` dispensing (`Weapons.con`):**
   ```con
   ObjectTemplate.create FireArms celica_pikesDeployer
   ObjectTemplate.projectileTemplate celica_pikesSpawner   rem Directly fires an ObjectSpawner!
   ObjectTemplate.projectilePosition 0/0/0
   ObjectTemplate.magSize 1
   ObjectTemplate.numOfMag 9999
   ObjectTemplate.velocity 0
   ObjectTemplate.autoReload 1
   ObjectTemplate.reloadtime 10
   ObjectTemplate.setInputFire c_PIFire

   ObjectTemplate.create ObjectSpawner celica_pikesSpawner
   ObjectTemplate.setObjectTemplate 1 celica_pikes
   ObjectTemplate.setObjectTemplate 2 celica_pikes
   ObjectTemplate.minSpawnDelay 99999
   ObjectTemplate.maxSpawnDelay 99999
   ObjectTemplate.TimeToLive 2
   ObjectTemplate.Distance 1
   ObjectTemplate.DamageWhenLost 100000000
   ```
   Entering the dispenser booth (`EntryRadius 1.5`) and left-clicking spawns a brand-new `celica_pikes` `4.78 m` in front of the booth (`0/0.159/4.78`), with a 10 s cooldown between dispenses and automatic cleanup (`DamageWhenLost 100000000`) if left abandoned.

---

## 3. Arcade "OutRun" Checkpoint Fuel/Timer System

Every GRIT car enforces a strict **~31-second checkpoint timer** using a self-mounted negative `SupplyDepot`, paired with 24 trackside checkpoint refills and an automatic driver reset on timeout:

1. **Self-draining car timer (`CarRepairpointdrain_<car>`):**
   - Mounted inside every car's `*Complex` bundle: `radius 5`, `addVehicleType <car> -1 -4 0` (`-4 HP/s` on `125 HP` cars = **`31.25 s`**; `-40 HP/s` on `1250 HP` `rally_raid` = **`31.25 s`**).
2. **Wide checkpoint gates (`big_wrench` × `24` + `big_wrenchspinner` × `23`):**
   - Each `big_wrench` places **4 overlapping `SupplyDepot CarRepairpoint5`** nodes (`radius 20`, at X = `-10`, `-3.3`, `+3.3`, `+10`) healing all 8 GRIT cars at `+1,000,000 HP/s` — creating a ~60 m wide invisible checkpoint ribbon across the road, visually marked by `big_wrenchspinner` (`150°/s` spinning wrench + `10°/s` rings).
   - *(GRIT also ships `huge_health_bubble` — `radius 200000` — for optional non-draining free-roam maps.)*
3. **Anti-bail fail-state (`Objects/GRIT/e_carsoldierdrainer`):**
   - Triggered at `ObjectTemplate.addArmorEffect 5 e_carsoldierdrainer 0/0.1673/-0.2843`:
     ```con
     ObjectTemplate.create EffectBundle e_carsoldierdrainer
     ObjectTemplate.timeToLive CRD_NONE/1/0/0
     ObjectTemplate.addTemplate carsoldierdrain

     ObjectTemplate.create SupplyDepot carsoldierdrain
     ObjectTemplate.radius 5
     ObjectTemplate.workOnVehicles 0
     ObjectTemplate.workOnSoldiers 1
     ObjectTemplate.setHealth -1 -400000.0 0
     ```
   - When the car's countdown hits `5 HP`, the driver is immediately killed so players respawn cleanly back at the paddock instead of wandering miles of desert on foot.

---

## 4. Free-Flying 6DOF Broadcast Spectator Drone (`Objects/GRIT/Cameras/`)

GRIT includes a complete **4-unit flying cameraman/spectator drone system** (`CamUnit`..`CamUnit3` + `CamUnitAssist1/2`):

1. **PCO-as-projectile launch booth (`CamUnitAssist1`):**
   - A stationary cameraman station (`Icon_CamUnit.dds`, standing soldier with IK hands on camera controls at `0/-9.86/0.165`, `NameTagOffset 0/30000/0`).
   - Left-clicking fires `FireArms CamUnitAssist1Start`, whose **`projectileTemplate` is `CamUnit1` (`PlayerControlObject`)** — directly transferring the player into the flying camera drone (the same Refractor 1 engine mechanism used by XPack2's `WasserfallRocket`).
2. **Zero-inertia 6DOF hover physics (`CamUnit/Objects.con` + `Physics.con`):**
   - `mass 1000`, **`drag 10`** (instant stop when keys are released), **`inertiaModifier 0/0/0`** (zero rotational drift), `setEntryRadius 0` (cannot be boarded from outside), `NameTagOffset 0/30000/0` (hides cameraman nametag 30 km above the map).
   - **Exact gravity cancellation:** `FloatingBundle CamUnitFloat` with **`setFloatMaxLift 9.81`** and **`setFloatMinLift 9.81`**.
   - **4 orthogonal `c_ETPlane` thruster engines:**
     - `CamUnit_engine` (`c_PIThrottle`, `torque 1000`): forward / backward.
     - `CamUnit_engine_leftright` (`90°` yaw, `c_PIYaw`, `torque 1000`): left / right strafe.
     - `CamUnit_engine_up` (`-90°` pitch, **`c_PIFire`**, `torque 10000`): vertical climb.
     - `CamUnit_engine_down` (`+90°` pitch, **`c_PIAltFire`**, `torque 10000`): vertical descend.
   - `CamUnitComplex` (`RotationalBundle`) yaws freely on `c_PIMouseLookX` (`MaxSpeed 150`, `Accel 150`).

---

## 5. 30-Second 3D Visual Countdown Starting Gate (`Objects/GRIT/startgate`)

Upgrades Interstate's silent `breakfence` into a full **3D billboard countdown gate**:
```con
ObjectTemplate.create PlayerControlObject startgate
ObjectTemplate.hitpoints 30000000
ObjectTemplate.maxhitpoints 30000000
ObjectTemplate.criticalDamage 30000000
ObjectTemplate.hpLostWhileCriticalDamage 1000000   rem 1,000,000 HP/sec = 30 s exact countdown!
ObjectTemplate.addArmorEffect 30000000 e_timer_ready 0/0/0
ObjectTemplate.addArmorEffect 10000000 e_timer_10 0/0/0
...
ObjectTemplate.addArmorEffect 1000000  e_timer_01 0/0/0
ObjectTemplate.addArmorEffect 0        e_timer_go 0/0/0
ObjectTemplate.TimeToLiveAfterDeath 0
```
Each `e_timer_10`..`e_timer_01` `EffectBundle` (`timeToLive 1.1 s`) displays a giant collisionless 3D numeral mesh (`timer/timer_10`..`timer_01`) until `0 HP` triggers `e_timer_go` and drops the gate (`geometry nothing`).

---

## 6. GRIT Vehicle Roster & Soft-Travel AWD Desert Physics

Whereas `interstateEpic`'s `Astra` uses stiff tarmac suspension (`Strength 40 / Damping 5 / Torque 25`), all **8 GRIT desert rally vehicles** share a unified **high-torque, plush long-travel AWD rally setup** (`c_PGFEngineGrip` on all 4 wheels, `torque 75`, `differential 20`, `6` gears, `GearUp 0.8`, `GearDown 0.3`, **`setStrength 12`, `setDamping 8`**) built to absorb high-speed desert jumps and dunes:

| Tier | Vehicle | HP | Mass / Drag | Drivetrain & Suspension | Mounted Drain / Unlock Trigger |
| :-: | :--- | :-: | :-: | :--- | :--- |
| **1** | **`rally_raid`** | `1,250` | `1,200` / `1.0` | 4× `c_PGFEngineGrip`, `tq 75`, `diff 20`, `6` gears, `str 12`/`dmp 8` | Self `-40 HP/s`; unlocks `mitsub_pajero_prize_spawner` |
| **2** | **`mitsub_pajero`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s`; unlocks `nissan_pickup_prize_spawner` |
| **3** | **`nissan_pickup`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s`; unlocks `mitsub_L200_prize_spawner` |
| **4** | **`mitsub_L200`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s`; unlocks `kamaz_prize_spawner` |
| **5** | **`kamaz`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s`; unlocks `freightliner_prize_spawner` |
| **6** | **`freightliner`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s`; unlocks `celica_pikes_prize_spawner` |
| **7** | **`celica_pikes`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s`; unlocks `stratosnew_prize_spawner` |
| **8** | **`stratosnew`** | `125` | `1,200` / `1.0` | Same AWD rally chassis | Self `-4 HP/s` *(final tier)* |
| *Sea* | **`yacht`** | `1,500` | `30,000` / `0.488` | 4× `FloatingBundle`, 4 seats, `exitTimer -0.5` | Deck prop `babeandtowel`, dual `carammo` |
