# Interstate '82 — Level Mechanics, Engine Hacks & Advanced Patterns (Part 2)

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Archive-verified technical analysis of **Interstate '82 (`Mods/interstate/`, v1.8)** community levels (`117` unique maps scanned across `Mods/interstate/Archives/bf1942/levels/`, with `27` technically standout levels deep-dived). Documents how map authors pushed **Refractor 1** far beyond stock Battlefield 1942 using level-embedded objects, state-machine PCOs, negative `SupplyDepot` math, in-place template hijacking, mechanical lighting rigs, and extreme physics/world configurations.
>
> **Companion files:**
> - [./01-mod-overview-and-mechanics.md](./01-mod-overview-and-mechanics.md) — Interstate base mod archives (`Objects.rfa`, `game.rfa`, hydraulics, stunt physics, core vehicles)
> - [../../vanilla-bf1942/02-objects-and-archetypes.md](../../vanilla-bf1942/02-objects-and-archetypes.md) — Vanilla vehicle, weapon & physics baseline
> - [../../vanilla-bf1942/04-levels-and-gamemodes.md](../../vanilla-bf1942/04-levels-and-gamemodes.md) — Vanilla level structure & terrain baseline
> - [../xpack2/01-vehicles-and-mechanics.md](../xpack2/01-vehicles-and-mechanics.md) — DICE's own late-Refractor 1 mechanics (`ActiveKitPart`, `SonarObject`, `InverseHeatBar`)

---

## 1. Ecosystem Overview

Interstate '82 (`game.addModPath Mods/interstate/` → `Mods/bf1942/`) became a sandbox for pushing Refractor 1's scripting engine to its absolute limits. Unlike vanilla BF1942 maps—which mostly place mod-level assets—Interstate levels routinely embed entire self-contained mini-mods directly inside the level `.rfa`:

- **Full asset embedding in levels:** Top maps bundle custom `.sm` meshes, `.rs` shaders, `.dds` textures, `.wav`/`.ssc` audio, `MaterialManager` damage tables, and even full skeletal rigs (`.ske`/`.skn`/`.baf`)—peaking in ApacheThunder's **`dystopia_city`** (`dystopia_city.rfa` + `_001.rfa`: `5,437` files, `1,195` templates across `35` classes, `275` `.baf` animations, `31` `.ske` skeletons, `42` `.skn` skins, and `15` custom material scripts).
- **Cross-level dependency hazard:** Because Battlefield 1942 mounts archives into a single flat VFS, several Interstate maps reference textures or objects belonging to *other* levels (for example, `wingsuit` sets `textureManager.alternativePath /bf1942/levels/kartman/texture`, and `radio_controlled_cars` loads `bf1942\levels\deathrace\Textures\ENVMAP_G_.rcm`). Missing the referenced peer map causes silent missing meshes/textures or crashes.

---

## 2. Interactive World State Machines (`Objects/Global/` Framework)

Pioneered across ApacheThunder's **`dystopia_city`**, **`burnout`**, **`sixteen_squares`**, and reused in **`alpine_rally`** and **`deathrace_rcc`**, this pattern creates triggerable, animated, multiplayer-synced world contraptions without native scripting.

### 2.1 The `1 HP` PCO "Alive vs. Wreck `AnimatedBundle`" State Machine
Refractor 1 has no general-purpose trigger volumes or scriptable animation playback. Authors emulate two-state interactive machinery by spawning a **1 HP `PlayerControlObject`** with `hasDestroyedLod 1` whose alive LOD plays State A and whose wreck LOD plays State B:

```con
rem Example from burnout / Objects/Global/Doors/Objects.con
ObjectTemplate.create ObjectSpawner AnimatedDoor_Spawner
ObjectTemplate.setObjectTemplate 0 AnimatedDoor
ObjectTemplate.minSpawnDelay 7
ObjectTemplate.maxSpawnDelay 7
ObjectTemplate.timeToLive 30
ObjectTemplate.setTeam 0

ObjectTemplate.create Bundle AnimatedDoorFrame
if v_arg1 == host
  ObjectTemplate.addTemplate AnimatedDoor_Spawner
else
endIf

ObjectTemplate.create PlayerControlObject AnimatedDoor
ObjectTemplate.geometry DoorCollision_m1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasMobilePhysics 0
ObjectTemplate.hasArmor 1
ObjectTemplate.hitpoints 1
ObjectTemplate.maxhitpoints 1
ObjectTemplate.material 2015
ObjectTemplate.timeToLiveAfterDeath 2.1
ObjectTemplate.addArmorEffect 1 e_DoorClose 0/0/0
ObjectTemplate.addArmorEffect 0 e_DoorOpen 0/0/0
rem *** Turning this on causes Wreck mesh animation to not work. ***
rem ObjectTemplate.noCollisionAsDestroyed 1
ObjectTemplate.addTemplate lodAnimatedDoor

ObjectTemplate.create LodObject lodAnimatedDoor
ObjectTemplate.addTemplate AnimatedDoorClose   rem AnimatedBundle: DoorClose.baf
ObjectTemplate.addTemplate AnimatedDoorOpen    rem AnimatedBundle: DoorOpen.baf
ObjectTemplate.lodSelector DoorSelector        rem DistCompareSelector2, hasDestroyedLod 1
```

**How the loop executes:**
1. **Trigger via custom `MaterialManager` IDs:** Vehicle wheel materials (`37`, `95`, `2018`) or bumpers are assigned high `damageMod` (`10`) against the trigger's custom material (`2014` CarWash, `2015` Door) in `Objects/Global/DamageSystem.con`.
2. **Death = Activation:** Driving into the trigger kills the `1 HP` PCO instantly, swapping `LodObject` to its wreck `AnimatedBundle` (`CarwasherDeploy` / `AnimatedDoorOpen` / `BillardDoorOpen`), firing `addArmorEffect 0` (wash bubbles/audio or door-open sound), and holding the animation for `timeToLiveAfterDeath` (`34 s` for CarWash brushes, `2.1 s` for doors).
3. **Respawn = Reset:** Once the wreck expires, the host-only (`if v_arg1 == host`) `ObjectSpawner` spawns a fresh alive PCO, which plays `AnimatedDoorClose` + `addArmorEffect 1 e_DoorClose`.
4. **Critical engine quirk:** Setting `ObjectTemplate.noCollisionAsDestroyed 1` disables skeletal animation playback on the wreck mesh—authors must leave it disabled and handle pass-through collision via the mesh/material instead.

### 2.2 Frustum-Culling Bounding-Box Inflation (`NULL_OBJECT`)
Large animated props (such as `carwasher_brushes` and `CarwasherDeploy`) can pop out of view prematurely when the PCO's pivot leaves the camera frustum. Authors attach four `DummyObject NULL_OBJECT` children at the outer corners to expand the engine's bounding sphere:
```con
ObjectTemplate.create DummyObject NULL_OBJECT
ObjectTemplate.addTemplate NULL_OBJECT
ObjectTemplate.setPosition 8/0/8
ObjectTemplate.addTemplate NULL_OBJECT
ObjectTemplate.setPosition -8/0/8
ObjectTemplate.addTemplate NULL_OBJECT
ObjectTemplate.setPosition 8/0/-8
ObjectTemplate.addTemplate NULL_OBJECT
ObjectTemplate.setPosition -8/0/-8
```

### 2.3 Custom High-ID Materials & Invisible Force-Field Walls
Level scripts can register brand-new `MaterialManager` IDs above vanilla's range (`2014`+) at map load:
- **Force-field walls (`burnout`, `dystopia_city`, `deathrace_rcc`):** `SimpleObject` walls with `createInvisible 1`, `addToCollisionGroup c_CGProjectiles`, `damageMod 0`, and custom `material 2016` (`materialFriction 2`, `materialElasticity 0`, `materialResistance 0.01`) mapped to `e_Collision_Metal_ForceField` (sparks + energy hum on scrape).
- **Full minigame material tables (`dystopia_city`):** Registers `15` dedicated material scripts (`CarWasher`, `DoorMaterial`, `ForceFieldMaterial`, `ForkLiftForks`, `DeLoreanLaser`, `GoldenGun`, `MoonrakerLaser`, `ProximityMine`, `RemoteMine`, `Wheels`, `Banana`, `CarBomb`, `CustomExplosion`, `KoopaShells`, `KoopaShells2`) to support a working forklift + pallet physics system, James Bond weapons, and a Mario Kart minigame inside one map.
- **Template replacement (`ObjectTemplate.delete`):** Levels override base Interstate props cleanly by deleting the stock template before recreating it (`ObjectTemplate.delete carwasher`, `arenableecher`, `Crowd`).

### 2.4 Self-Destructing Race Start Gates & Immortal Fire Props
Setting `criticalDamage` **greater than or equal to** `maxhitpoints` forces a PCO into permanent critical bleed (`hpLostWhileCriticalDamage 1` = `-1 HP/sec`) from the exact moment it spawns:
- **Timed / shootable race start gates (`ftrack_nights` `breakfence`, `kartman` `STARTINGBLOCKS`):** `hitpoints 60` (or `30`), `criticalDamage 1000`, `hpLostWhileCriticalDamage 1`, `TimeToLiveAfterDeath 0`, wreck `geometry nothing` (no collision). The gate drops automatically after 60 s (or immediately if shot/rammed) and respawns cleanly via `ObjectSpawner`.
- **Immortal static fire torches (`church_fever` / `maze_of_horrors` `fire`, `alpine_rally` `campfire`):** `hitpoints 60000`, `criticalDamage 60000`, `hpLostWhileCriticalDamage 1`, `addArmorEffect 60000 e_willyFire` — burns continuously for 60,000 seconds (~16.6 hours) on a non-enterable static PCO.

### 2.5 Multi-Mode `Init.con` Switching (Day / Night / Gameplay Modes)
`dystopia_city/Init.con` reads the active game mode into a script variable and dynamically branches terrain lighting, skyboxes, ambient soundscapes, and kits:
```con
Var v_playmode
game.gamePlayMode -> v_playmode

if v_playMode == GPM_CQ
  run Init/LightingDay
  run Init/SkyAndSun
  run Sound/Day
  ...
else
endIf
```

---

## 3. Clocks, Stopwatches & Negative-`SupplyDepot` Math

### 3.1 Continuous-Rotation Mechanical Clocks & Odometers (`ftrack`, `ftrack_nights`)
Using `RotationalBundle` `setContinousRotationSpeed` (degrees/second):
- **Wall clock (`f_clock`):** `sechand` at `6/0/0` (`360° / 60 s`) and `minhand` at `0.1/0/0` (`360° / 3600 s`).
- **3-reel mechanical odometer (`f_clock.bak`):** `reel1/2/3` rotating at `0/0.36/0`, `0/3.6/0`, and `0/36/0`.
- **24-hour respawning clock wrapper (`f_clock_spawner` in `ftrack_nights`):** `hitpoints 86400` (`24 × 3600` seconds), `criticalDamage 1000`, `hpLostWhileCriticalDamage 1`.

### 3.2 HP-Driven Digital Stopwatches (`tiktoki_island_circuit`, `deathrace_time_trial`, `pilot_wings`)
Refractor 1 has no HUD timer API for lap times. Mappers turn **vehicle hitpoints into a digital stopwatch** by pairing a huge HP pool with thousands of `addArmorEffect` thresholds and **negative-healing `SupplyDepot` drainers**:

1. **Map-wide time drainer (`drainer/Objects.con`):**
   ```con
   ObjectTemplate.create SupplyDepot CarRepairpointdrain
   ObjectTemplate.radius 300000
   ObjectTemplate.team 0
   ObjectTemplate.addVehicleType Spitfire -1 -500 0   rem NEGATIVE heal = -500 HP/sec!
   ObjectTemplate.workOnVehicles 1
   ObjectTemplate.workOnSoldiers 0
   ```
2. **Start/finish pause & reset zones (`antidrainersmall` + `antidrainerbig`):** Two smaller positive depots (`radius 60` and `radius 69`, each `+500` HP/s) sit at the start/finish zone. Inside both spheres, `+500 + 500 - 500 = +500` HP/s heals the vehicle back to `3,600,000` HP (resetting the clock to `00:00`); inside one sphere, `+500 - 500 = 0` pauses the clock; outside both, `-500` HP/s ticks the stopwatch down!
3. **3D floating digit display:** The vehicle defines thousands of `addArmorEffect` entries spawning `EffectBundle`s (`e_digit_0..9` / `e_clockbig`) at cockpit-relative offsets (`0.1/0.4/5.0` on `pilot_wings`'s `Spitfire` — **`14,400` entries**; **`36,003` entries** on `deathrace_time_trial`'s `stratosvigi`/`stratosking`; 4-digit `dashboard_clock` in `tiktoki_island_circuit`).

### 3.3 Negative & Extreme `SupplyDepot`s as Proximity Triggers, Hazards & Global Buffs
Because `SupplyDepot` checks distance on every tick and accepts negative repair/health values for specific vehicle templates or soldiers, Interstate maps repurpose it for four completely different gameplay systems:

| Map | Template | Radius | Target & Rate | Effect |
| :--- | :--- | :-: | :--- | :--- |
| **`pilot_wings`** | `bubblepopper` *(mounted on `Spitfire`)* | `20 m` | `bubble_green -1 -1000000 0` | Flying within 20 m of a 10 HP checkpoint ring PCO kills it instantly, firing `e_checkpoint` fireworks! |
| **`church_fever`** | `shark_bite_t` *(6× on counter-rotating `RotationalBundle`s at `±15°/s`)* | `2 m` | `workOnSoldiers 1`, `setHealth -1 -18 0` | Orbiting underwater shark fins deal `-18 HP/s` bite damage to swimmers! |
| **`deathrace_time_trial`** / **`pilot_wings`** | `CarRepairpointdrain` + `anti*` | `30 km`–`300 km` / `52`–`600 m` | `-500` vs `+500` HP/s | World-wide stopwatch tick with localized start/pause/reset zones. |
| **`radio_controlled_cars`** | `CarRepairpointhuge` (`huge_health_bubble`) | `200 km` | `buggyred -1 1000000 0`, `AddAmmoType 0 -1 1000000 0` | Map-wide invincibility and infinite laser ammo for every RC buggy. |

---

## 4. Zero-Copy Overrides, Unmanned Traffic & Unconventional Spawning

### 4.1 Unmanned Self-Driving Traffic Without Copying Vehicles (`frogger`)
Inside `Conquest/ObjectSpawnTemplates.con`, `frogger` uses `ObjectTemplate.active` to repurpose **16 existing Interstate vehicles** in place—requiring **zero copied vehicle folders**:
```con
ObjectTemplate.Active AlpineA110Engine
ObjectTemplate.setEngineType c_ETRocket
ObjectTemplate.Active buggyEngine
ObjectTemplate.setEngineType c_ETRocket
...
ObjectTemplate.Active CessnaEngine
ObjectTemplate.setEngineType c_ETRocket
ObjectTemplate.Active CessnaWheel
ObjectTemplate.Grip c_PGFRollGrip
ObjectTemplate.Active CessnaBodyWingVertical
ObjectTemplate.setWingLift -0.5

rem Anti-hijack: move every EntryPoint 50 m into the sky so players cannot press E!
ObjectTemplate.Active AlpineA110Entry
ObjectTemplate.setPosition 0/50/0
ObjectTemplate.Active buggyEntry
ObjectTemplate.setPosition 0/50/0
```
- Because `c_ETRocket` thrusts automatically on spawn with no driver, every vehicle spawned along the highway edges rockets across the lanes on its own (`TimeToLive 45`, `Distance 40`).
- Moving `EntryPoint` to `0/50/0` prevents players from boarding the hazards, while `-0.5` wing lift keeps rocket-propelled Cessnas skimming the ground.

### 4.2 Parachute Vehicle Airdrops via `ObjectSpawner` Inside a `Projectile` (`40_thousand_feet`, `happy_cactus_tours`)
The `blimp`'s `FireArms ParacarRack` (`c_PIAltFire`, `velocity 0`) drops a `Projectile B17ParaTank` (`setHasPointPhysics 0`, `TimeToLive 90`, `dieAfterColl 1`) equipped with:
- A `Wing` (`B17ParaTankWing`) + spinning canopy (`RotationalBundle parachuterot` at `0/-40/0`) to slow its descent, and
- A child **`ObjectSpawner B17ParaTankSpawner` (`holdObject 1`)** that spawns a drivable vehicle (e.g., DeLorean) mid-air as the crate descends!

### 4.3 Seatless & Direct-Entry Vehicle Spawning (`radio_controlled_cars`, `parklands_coast`)
- **No foot soldiers (`radio_controlled_cars`):** `SoldierSpawns.con` and `ObjectSpawns.con` are completely empty. Static `buggy_spawn_support` bundles (`ObjectSpawner` with `holdObject 1`, `MaxNrOfObjectSpawned 16`) spawn miniature RC buggies whose PCOs embed `Entry_SoldierSpawn1` (`setGroup 75`, `setEnterOnSpawn 1`) and `Entry_SoldierSpawn2` (`setGroup 85`, `setEnterOnSpawn 1`). Players spawn directly inside an RC car.
- **Hidden driver hack (`radio_controlled_cars`):** Because a 1.8 m soldier would tower out of a 28 cm toy car, `buggySeat` (`SeatObject`) is **intentionally omitted** (`rem ObjectTemplate.addTemplate buggySeat`). Without a `SeatObject`, the driver model is completely hidden while controls and camera (`0/0.26/0`) work normally.
- **Mobile vehicle spawns (`parklands_coast`):** `Econoline` (ambulance with internal `carmedic` `SupplyDepot`) and `H2_Limo` embed `setEnterOnSpawn 1` driver `SpawnPoint`s.

---

## 5. Mechanical Car Lights, CCTV Networks & Visual Engineering

### 5.1 Working Brake / Tail Lights via Chained `RotationalBundle` Pop-Out
Used across **`akina_mountain`** (all 8 JDM cars), **`happy_cactus_tours`**, and **`parklands_coast`**. Since Refractor 1 cannot dynamically swap shaders on player input, lit taillight geometry is hidden just behind the rear hull and snapped outward by a **2-stage `RotationalBundle` linkage** bound to `c_PIThrottle`:
```con
rem Example from akina_mountain / objects/AE86Taillights/Objects.con
ObjectTemplate.create RotationalBundle AE86Taillights
ObjectTemplate.setMinRotation 0/0/0
ObjectTemplate.setMaxRotation 0/0/0.75
ObjectTemplate.setMaxSpeed 0/0/450000
ObjectTemplate.setAcceleration 0/0/-850000
ObjectTemplate.setInputToRoll c_PIThrottle
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.Addtemplate AE86Taillights2
ObjectTemplate.setPosition 0/1/0
ObjectTemplate.setRotation 180.0/0.0/0.0

ObjectTemplate.create RotationalBundle AE86Taillights2
rem (same clamp/speed/negative acceleration, child AE86Taillights3 at 0/-0.5/0)
```
With negative acceleration (`-850000`) and `[0, 0.75]` clamp, pressing brake/reverse (`c_PIThrottle < 0`) instantly pops the glowing taillight mesh flush out of the housing; releasing snaps it back inside.

### 5.2 Blinking Hazard Lights & Emergency Lightbars (`FireArms` + `AddChild 1` 3D `Emitter`)
Used in **`akina_mountain`** (`AE86_Hazard`) and **`parklands_coast`** (`P71_Marked` / `P71_Unmarked` police cruisers & `Econoline` ambulance):
```con
ObjectTemplate.create FireArms AE86_Hazard
ObjectTemplate.projectileTemplate AE86_HazardProjectile  rem velocity 0, material -1
ObjectTemplate.magSize 1
ObjectTemplate.numOfMag -1
ObjectTemplate.autoReload 1
ObjectTemplate.reloadtime 1
ObjectTemplate.fireingForce 0
ObjectTemplate.setInputFire c_PIAltFire
ObjectTemplate.Addtemplate e_AE86hazard
ObjectTemplate.startoneffects 1

ObjectTemplate.create Emitter e_AE86hazard
ObjectTemplate.template AE86hazard           rem SimpleObject 3D mesh!
ObjectTemplate.TimeToLive CRD_NONE/0.5/0/0
ObjectTemplate.noPhysics 1
ObjectTemplate.AddChild 1                    rem Attaches emitted mesh to the moving car!
```
- The emitter's `0.5 s` lifetime against the weapon's `1.0 s` reload cycle creates a **0.5 s ON / 0.5 s OFF blink** synced to the moving chassis.
- `parklands_coast` pairs alternating red/blue `0.5 s` emitters with a zero-velocity `FireArms P71Siren` (`magSize -1`, `Sounds/P71Siren.ssc`) on `c_PIFire` for working sirens + flashing lightbars.
- Simpler rotating beacons (`deathrace_rcc` `redlight`/`bluelight`) bind `RotationalBundle` `SetInputToYaw c_PIAltFire`.

### 5.3 Map-Wide Multi-Camera CCTV Networks (`happy_cactus_tours`, `sun_city_raceway`)
`AirportSecurityCamera` (`happy_cactus_tours`) and `SecurityCamera` (`sun_city_raceway`) are single stationary `PlayerControlObject`s with up to **6 child `PassengerPCO` seats** whose cameras are positioned **up to 450 meters away** (`182/16/-131`, `-450/87/-297`, `-358/48/-445`). One player entering the security booth can press keys `1`–`6` to cycle live pan/tilt (`c_PIMouseLookX`/`Y`) surveillance cameras across the entire map.

### 5.4 Visible Cargo-Bed & Physics-Solid Projectiles (`visibleDummyProjectileTemplate` + `setHasPointPhysics 0`)
- **`parklands_coast` (`3500OilDrum` / `SilveradoOilDrum`):** Combines `setAsynchronyFire 1`, `visibleDummyProjectileTemplate 3500OilDrumDummy`, and 5 staggered `addFireArmsPosition` coordinates along the pickup bed. Five barrels sit visibly in the truck bed and vanish one by one as tumbling, collision-solid (`setHasPointPhysics 0`) oil drums are launched onto the track behind the truck.
- **`happy_cactus_tours` (`Fleetwood_Hearse` `Casket`):** Uses the same `visibleDummyProjectileTemplate` + `setHasPointPhysics 0` setup to eject a rolling, 4,000-damage explosive coffin (`explosionRadius 30`).

### 5.5 Other Clever Visual Tricks
- **`TreeMesh` wind sway on non-trees (`ftrack` `f_vw`):** Defining a custom prop as `GeometryTemplate.create TreeMesh` with `swayEnable 1` and `swayRangeDegrees 3` adds effortless gentle motion with zero animations or physics bundles.
- **Large livery pools & LOD crowds:** `setRandomGeometries` scales up to **`20`** randomized chassis skins (`Diablo` in `happy_cactus_tours`, `13` on `Murcielago` in `sun_city_raceway`), and `Objects/Global/Spectators/` pairs `setRandomGeometries 5` with LOD transitions from skeletal `AnimatedBundle` (`Spectator_Idle`/`Clap`/`Wave`) to static `SimpleObject` at distance.
- **Skeletal car flags (`happy_cactus_tours` `XF530D`):** Mounts two `AnimatedBundle` children (`flag.ske`, `setAnimationState FlagBlow`) directly onto a moving vehicle chassis.

---

## 6. Extreme Physics, Propulsion & World-Scale Engineering

### 6.1 Recoil-Driven Propulsion (`NO2`, `Jumper`, Rocket-Jump `M79`)
Because Refractor 1 applies `ObjectTemplate.fireingForce` directly to the parent vehicle/soldier even when the projectile has no collision (`hasCollisionPhysics 0`, `material -1`, `TimeToLive 0.1`):
- **Nitro (`NO2`):** Rear-facing (`180°` yaw) `FireArms` with `fireingForce 50`–`100`, `roundOfFire 10`, and heat-bar limits (`heatAddWhenFire 0.04–0.05`, `coolDownPerSec 0.3`).
- **Stunt Jumpers (`chopjumper`, `mangustajumper`, `stratosjumper`):** Downward-facing `FireArms` with `fireingForce 20`, `recoilSize 14`, `recoilSpeed 100` to launch cars/helicopters vertically.
- **Infantry Rocket-Jump (`is_construct`, `church_fever`, `gads_challenge`):** `HandFireArms m79` tuned to `fireingForce 90`.

### 6.2 Unusual Drivetrains & Mass Extremes
- **16–25 gear drift/supercar transmissions:** `akina_mountain` (`setNumberOfGears 25`, `torque 75`, `differential 90`) and `sun_city_raceway` (`16`–`20` gears) smooth out high-speed acceleration curves far beyond vanilla's 5-gear cars.
- **Tank-tracked sports car (`alpine_rally`):** Rebuilds `AlpineA110` on `setEngineType c_ETTank` with `ShermanTrackL`/`R` `AnimatedMesh` treads.
- **5,000-ton physics boulder (`alpine_rally`, `chickenrun` `Ball`):** `mass 5000000`, `drag 0`, `damageFromWater 1` (`hpLostWhileDamageFromWater 200` for instant water despawn).
- **1:10 micro-scale vehicles (`radio_controlled_cars`):** `buggyred` wheelbase `±0.0874` X × `+0.15/-0.13` Z (~17 × 28 cm), `buggyCamera` at `0/0.26/0` with `fieldOfView 1.4` and `VehicleFov 1.5`.

### 6.3 World-Scale, Gravity & Visibility Extremes

| Map | `worldSize` | `yScale` | `ViewDistance` | Notable Physics / Atmosphere Override |
| :--- | :-: | :-: | :-: | :--- |
| **`40_thousand_feet`** | **`32,768`** | `3` | **`50,000`** (`lodDistance 250000`) | Extreme high-altitude skydiving & blimp-dropped DeLoreans (`waterLevel -57.473`). |
| **`wingsuit`** | **`8,192`** | **`20`** | **`5,500`** (`lodDistance 5000`) | **`Physics.gravity -5`** (low-G glide), `0` custom objects, spawns at **`Y = 4,958 m`** peak. |
| **`radio_controlled_cars`** | **`256`** | `0.6` | **`100`** | Backyard miniature scale (`rubbertyre` × 190 around a tiny RC dirt circuit). |
| **`maze_of_horrors`** | standard | — | **`100`** (`fogstart -30`, `fogend 100`) | Pitch-black horror fog (`fogColorVec 0/0/0`) inside one giant `maze_final` static mesh. |
| **`akina_mountain`** | standard | — | standard | Entire mountain touge road built from 3 huge static collision meshes (`akinaone`/`two`/`three`). |

---

## 7. Quick Reference Matrix of Deep-Dived Standout Levels (`27` Maps)

| Map | Primary Technical Contributions |
| :--- | :--- |
| **`dystopia_city`** (`+_001`) | Largest level (`5,437` files, `1,195` templates); `game.gamePlayMode` day/night `Init.con` branching; `15` custom `MaterialManager` scripts; forklift/pallets, hover DeLorean, RC drones, Mario Kart minigame, `SimpleGeom`, full `Objects/Global/` framework. |
| **`frogger`** | In-place `ObjectTemplate.active` override turning 16 base vehicles into unmanned `c_ETRocket` traffic + moving `EntryPoint` to `0/50/0` + `-0.5` Cessna wing lift (zero copied vehicle folders). |
| **`pilot_wings`** | Cockpit HUD stopwatch (`14,400` `addArmorEffect`s + `-500`/`+500` nested `SupplyDepot` drainer) + plane-mounted `bubblepopper` negative `SupplyDepot` popping 10 HP checkpoint rings. |
| **`deathrace_time_trial`** | 1-hour car stopwatch (`36,003` `addArmorEffect`s) driven by nested `-500`/`+500` `SupplyDepot` drainer zones. |
| **`tiktoki_island_circuit`** | 4-digit `dashboard_clock` (`e_timer` HP/armor-effect timer) + `AreaObject` ambient sound. |
| **`akina_mountain`** | Chained 2-stage `RotationalBundle` pop-out brake lights (`c_PIThrottle`), blinking `FireArms` + `AddChild 1` 3D `Emitter` hazard lights, 25-gear drift physics, 3-mesh touge road. |
| **`parklands_coast`** | Siren + flashing red/blue police & ambulance lightbars (`AddChild 1` emitters), 5-barrel `visibleDummyProjectileTemplate` oil-drum bed launcher (`setHasPointPhysics 0`), mobile `setEnterOnSpawn 1` SUVs/ambulances. |
| **`happy_cactus_tours`** | 6-seat map-wide CCTV network (`AirportSecurityCamera`, offsets to `450 m`), explosive rolling `Fleetwood_Hearse` `Casket`, waving skeletal flags (`flag.ske`) on `XF530D`, `setRandomGeometries 20` (`Diablo`), `Big_Ear` radar, blimp airdrop. |
| **`burnout`** | Clean standalone showcase of ApacheThunder's `Objects/Global/` `1 HP` PCO state machines (`CarWash`, `AnimatedDoor`, `NULL_OBJECT` cull expansion, `ForceFields` mat `2016`, animated LOD `Spectators`). |
| **`sixteen_squares`** | `Giant8Ball` rolling physics PCO + `BillardDoor` (`1 HP` PCO animated doors) + AI support (`AI=Y`, rare in Interstate). |
| **`radio_controlled_cars`** | 1:10 micro-scale RC cars, empty `SoldierSpawns.con`, `setEnterOnSpawn 1` inside PCOs, omitted `SeatObject` to hide giant drivers, `radius 200000` `huge_health_bubble`. |
| **`church_fever`** | Orbiting killer sharks (`RotationalBundle` + `-18 HP/s` soldier `SupplyDepot`), 5-class driveable `MK1_*_sheep` (including `SonarObject SheepRadar`), `hamsterZ`, `60,000 HP` `fire` PCO, `v1` rocket. |
| **`ftrack`** / **`ftrack_nights`** | Real-time mechanical clocks (`sechand` `6°/s`, `minhand` `0.1°/s`, 3-reel odometer `0.36/3.6/36`), `86,400 HP` `f_clock_spawner`, 60 s self-destructing `breakfence` race gate, `TreeMesh` swaying `f_vw`, `nowrench` kits. |
| **`40_thousand_feet`** | `worldSize 32768`, `ViewDistance 50000`, `blimp` parachute-dropping vehicles via `ObjectSpawner` (`holdObject 1`) embedded inside `Projectile B17ParaTank`. |
| **`wingsuit`** | `Physics.gravity -5`, `worldSize 8192`, `yScale 20`, `ViewDistance 5500`, `Y = 4,958 m` peak spawn, `0` custom objects (cross-level texture path to `kartman`). |
| **`alpine_rally`** | Tank-tracked `AlpineA110` (`c_ETTank` + `Sherman` treads), 5,000-ton `Ball` PCO, `campfire` PCO, `Objects/Global/` CarWash & Spectators. |
| **`sun_city_raceway`** | 16–20 gear supercars (`Murcielago` `setRandomGeometries 13`), `SecurityCamera` CCTV PCO, car-mounted `FrontPodRocket` / `RearPodRocket` (`c_ETRocket` + `Wing`). |
| **`deathrace_rcc`** | Hybrid combining `Objects/Global/` (`CarWash`/`Doors`/`ForceFields`/`Spectators`) + `buggy_spawn_support` + `c_PIAltFire` lightbars + `snowboard` (`Wing` ailerons + `c_CGProjectiles` anti-flip). |
| **`kartman`** (`+_001`) | 30 s self-destructing `STARTINGBLOCKS` gate (`criticalDamage 1000`), `engine_turbo` (`c_ETPlane`), custom mesh-particle water splashes (`e_WaterFront`). |
| **`chickenrun`** | `eggracer`, `Dauphin2_USCG` (6× `c_ETPlane` + jumper/NO2), `Ball`, `chickenknife` (`AddChild 1`), `jethover`, `podium_cup_big` `AnimatedMesh`, `chickenhat`. |
| **`gads_challenge`** | `Turbo` `FireArms` (`fireingForce 100`, `recoilSize 1000`), `bigface_kit` (`setBoneName A`), `gadraft` (`c_ETShip`), `stratos_gold`, vanilla WWII vehicles. |
| **`maze_of_horrors`** | `ViewDistance 100`, pitch-black fog (`fogstart -30`), single giant `maze_final` mesh, `60,000 HP` `fire` PCO torches. |
| **`is_construct`** | Construction sandbox with `fireingForce 90` rocket-jump `m79` and custom-tuned handweapons. |
| **`irace`** / **`disco_fever`** / **`deathrace_winter_wonderland`** | Stunt-cube `rbox_spinnerspinner` (`20°/s`), black-fog `kitdisco` (`afro`/`glasses_disco` `KitPart`s), and modular winter stunt tracks (`stunt_loop`/`stunt_tube`). |
