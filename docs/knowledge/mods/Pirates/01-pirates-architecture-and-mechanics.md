# Battlefield: Pirates 1.0 (`Mods/Pirates`) — Architecture & Refractor 1 Mechanics

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope & Provenance:** Archive-verified technical analysis of **Battlefield: Pirates 1.0** (`Mods/Pirates/`). Every archive size, material ID, weapon spread table, fleet stat, gate mechanism, and level override below was read directly from the mod's `.rfa` archives.
>
> **Related references:** [Vanilla Objects & Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Vanilla Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Vanilla Material Damage Matrix](../../vanilla-bf1942/03-material-damage-matrix.csv) · [Vanilla Animations](../../vanilla-bf1942/06-animations.md) · [Throw Architecture](../Throw/01-throw-architecture-and-mechanics.md) · [GRIT Architecture](../GRIT/01-grit-architecture-and-mechanics.md) · [DEV_GHIBLIMOD Architecture](../DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md)

---

## 1. Mod Cascade & Archive Footprint

`Mods/Pirates/init.con` declares a two-tier cascade over vanilla `bf1942` with `game.customGameFlushArchives 0` so vanilla assets remain available as fallback:

```text
game.setCustomGameName Pirates
game.addModPath Mods/Pirates/
game.addModPath Mods/bf1942/
game.customGameFlushArchives 0
game.setCustomGameVersion 1.0
```

| Archive / Asset | Size | Entries | Highlights |
|---|---:|---:|---|
| `archives/objects.rfa` | `3.44 MB` | `1,660` | `472` Vehicle files, `470` Building files, `419` Effect files, `85` HandWeapon files, `77` Soldier files, `75` Stationary_Weapon files, `32` Item files (`BPKit`, `RPKit`, `Chests`, `Flag`) |
| `archives/standardmesh.rfa` | `42.75 MB` | `1,177` | Full Age-of-Sail ship fleet, fortresses, operable gates, hot-air balloon, Komodo dragon, 1775 Turtle sub, period flintlocks & cutlasses |
| `archives/texture.rfa` | `129.20 MB` | `367` | Ship hulls, sails, tropical stone/wood forts, pirate skins, custom HUD/weapon icons |
| `archives/sound.rfa` | `106.67 MB` | `1,124` | Full voiceover/radio replacement, cannon fire, flintlocks, ambient ocean/jungle/storm audio |
| `archives/treemesh.rfa` | `12.89 MB` | `209` | Extensive custom compiled tropical palm, jungle, and vegetation `TreeMesh` library |
| `archives/menu.rfa` | `9.50 MB` | `271` | Custom pirate UI, loading screens, and class/weapon HUD icons |
| `archives/animations.rfa` | `3.06 MB` | `573` | Custom flintlock/blunderbuss/cutlass/thrown-weapon/flag animations |
| `archives/bf1942/game.rfa` | `0.89 MB` | `53` | Rebuilt `materialManagerdefine.con`, **25 dedicated `damage_system/*.con` tables**, custom `ScoreManagerSettings*`, `CTF.ssc`, AI strategies |
| `archives/bf1942/levels/*.rfa` | `52` maps | `3.4–65.2 MB` | Conquest, CTF (*Capture the Booty*), and TDM maps; ~10 maps embed custom map-side `Objects/` overrides |
| `movies/background.bik` + `music/*.bik` | `30.27 MB` | `5` | Custom menu video and Bink music suite |

---

## 2. Custom Material & Damage System (`game.rfa`)

`bf1942/game/materialManagerdefine.con` and `25` custom `damage_system/*.con` files (`12pdr_Tower`, `24pdr`, `8pdr`, `BalloonBuster`, `Blunderbuss`, `CoastalMortar`, `Cutlass`, `DucksFoot`, `Falconet`, `FortressCannon`, `Galleon`, `GalleonSternGun`, `Gnat_Cannon`, `GrenadeAllies`, `Komodo`, `MontgolfierKeg`, `Musket`, `Pistol`, `PowderKeg`, `Privateer`, `Sloop`, `SwivelCannon`, `Tankard`, `ThrowingKnives`, `Turtle`) cleanly partition pirate weapons and destructible structures away from vanilla WW2 groups:

| Material ID Range / ID | Role | Base `materialDamage` | Key Interactions |
|---|---|---:|---|
| `210` / `212` | `CutlassProjectile` / `TankardProjectile` | `3` | Identical melee tables (`8×` vs `40`, `4×` vs `41`, `2×` vs `42`/`299`, `10×` vs `43` `ammoKegs`, `0.5×` vs `60` `Montgolfier`) |
| `211` | `throwingKnifeProjectile` & `Stone_AxeProjectile` | `10` | Thrown mid-range melee projectiles (`gravityModifier 0.25`, `velocity 30`) |
| `216` / `218` | `dfPistolProjectile` / `BlunderbussProjectile` | `5` (`218`) | Multi-pellet/volley flintlocks; `Blunderbuss` deals `10×` vs `defGroup 299` (Komodo Dragon) |
| `239` | `turtleBomb_Projectile` & `Powderkeg_Projectile` | heavy | `Turtle.con` assigns **`damageMod 100.0`** against all ship armor groups (`54–66`), letting the fragile `10 HP` submarine one-shot full-size galleons |
| `299` | **Komodo Dragon** collision armor (`REM Komodo Dragon`) | `0` | Assigned on the Komodo's `.sm` collision mesh; vulnerable to `Blunderbuss` (`10×`), `DucksFoot` (`3.5×`), `PowderKeg` (`3.0×`), and rival `Komodo` bites (`2.5×`) |
| `301–360` & `401–460` | Custom naval/fortress artillery & creature projectiles | `5–20` | Dedicated attack groups (`350` Fortress Cannon, `352` Falconet, `353` Swivel Cannon, `354` 24pdr, `355` Komodo bite, `356` Balloon Buster, `360` Montgolfier Keg bomb) |
| `499` / `500` / `501` | Destructible structures (`LogGate` / `gate_01` / `Cannon Metal 01`) | `1` / `1` / `0` | Used by `fort_destwall` (`499`), `Gate01`/`waterDoor01` (`500`), and `DestPortWallA*`/`LogGate01`/`StoneBridgeGrate` (`501`); `PowderKeg` (`204`) deals `3.4×` to `499`/`500` and `10.0×` to `501` |
| `502` | `bell01Working` | `0` | Shootable bell surface triggering `e_BellRing` impact effect on hit |

---

## 3. Handweapons, Multi-Pellet Shotguns & Asymmetric Kits

### 3.1 True Multi-Pellet Shotguns via `ObjectTemplate.addFireArmsPosition`
Because Refractor 1 lacks BF2's `nrOfPellets` property, `Pirates` achieves authentic single-click multi-projectile shotguns and volley pistols by registering multiple angled muzzle vectors on a single `HandFireArms` template and matching `magSize` to the barrel count:

- **`Blunderbuss`** (`objects/HandWeapons/Blunderbuss/Objects.con`):
  - `magSize 13`, `numOfMag 6`, `fireOnce 1`, `autoReload 1`, `reloadtime 3.4`, `velocity 1000`, `material 218`, `minDamage 0.1` (`distToStartLoseDamage 10`, `distToMinDamage 80`).
  - Declares **13 `ObjectTemplate.addFireArmsPosition 0/0/0 <yaw>/<pitch>/0`** lines spanning `-2.5°..+2.5°` yaw and `-5.0°..+1.3°` pitch. One click fires all 13 pellets simultaneously, consuming all 13 rounds and triggering reload.
- **`DucksFoot_Pistol`** (`objects/HandWeapons/DucksFoot_Pistol/Objects.con`):
  - `magSize 5`, `numOfMag 3`, `fireOnce 1`, `autoReload 1`, `reloadtime 4`, `velocity 400`, `material 216`.
  - Declares **5 horizontal fan vectors** at **`-18°, -6°, 0°, +6°, +18°`** yaw so a single trigger pull fires a wide 5-shot anti-boarding spread.

### 3.2 Deployable Artillery & Buoyant Naval Mines
- **Portable 8-Pounder Field Cannon (`HandWeapons/8_Pounder` & `8pdrH`):**
  - Cannoneer's primary tool is a `HandFireArms` weapon (`magSize 1`, `velocity 6–10`) whose `Projectile` (`8pdrH_Projectile`, `timeToLive 2`, `material 37`) embeds **`ObjectSpawner 8pdrH_spawner`** (`holdObject 1`, `setObjectTemplate 1/2 8pdr`, `TimeToLive 1`, `damageWhenLost 50`). Firing deploys a manned `8pdr` artillery piece onto the ground.
- **Floating Powder Kegs (`HandWeapons/PowderKeg`):**
  - `PowderKegProjectile` (`500 HP`, `timeToLive 6`, `radius 10`, `material 70`, `material2 204`) attaches **`2× FloatingBundle PowderKegFloater`** at `0/0/2` and `0/0/-2`. Thrown into water, the keg floats on the surface like an improvised contact/timed sea mine before detonating.
- **Thrown Melee (`ThrowingKnife` & `Stone_Axe`):**
  - Both fire high-arc thrown projectiles (`magSize 6`, `velocity 30`, `gravityModifier 0.25`, `timeToLive 3`, `material 211`, `e_throwingKnife`/`e_Stone_Axe` spinning visual trails).
- **Period Firearms (`Musket`, `Musketoon`, `Pistol`) & `RepairPack`:**
  - Single-shot flintlocks (`magSize 1`, `numOfMag 6`, `reloadtime 3.2–5.0`, `velocity 1000` for muskets / `400` for pistol); `RepairPack` (`magSize 18000`, `roundOfFire 10`) maintains ships, cannons, and gates.

### 3.3 Class Loadouts (`BPKit` vs. `RPKit`)
Blue (`BluePirate`) and Red (`RedPirate`) teams mirror 5 standard classes (with Blue getting `throwingKnife` and Red getting `Stone_Axe`), plus special mode kits:

| Kit Slot / Name | Hat `KitPart` | Loadout |
|---|---|---|
| **0 — Huntsman** (`*_Scout`) | Tricorn Hat | `Blunderbuss`, `throwingKnife` (Blue) / `Stone_Axe` (Red), `Cutlass` (`KnifeAxis`), `Binoculars` |
| **1 — Raider** (`*_Assault`) | Pirate Hat | `Musket`, `Pistol`, `Cutlass` (`KnifeAxis`), `GrenadeAxis` |
| **2 — Cannoneer** (`*_AT`) | Feathered Hat | `8_Pounder` (deployable cannon), `DucksFoot_Pistol`, `Cutlass` (`KnifeAxis`) |
| **3 — Engineer** (`*_Medic`) | Bandana | `Musketoon`, `throwingKnife` / `Stone_Axe`, `Cutlass`, `PowderKeg`, `RepairPack` |
| **4 — Drunkard** (`*_Engineer`) | Eyepatch | **`Tankard` only** (melee rum mug, `material 212`) |
| **Boarding Kits** (`bBoardingKit` / `rBoardingKit`) | Pirate Hat | `Musket`, `throwingKnife` / `Stone_Axe`, `Cutlass`, `GrenadeAxis` (used on close-quarters ship maps) |
| **Island Marauder** (`RedIslandMarauder`) | Pirate Hat | `Musket`, `DucksFoot_Pistol`, `Cutlass` |
| **Camera Kit** (`BluePirate_Camera` / `RedPirate_Camera`) | Pirate Hat | `Binoculars1x`, `Binoculars5x`, `Binoculars10x`, `Binoculars20x` (machinima/spectator kit) |

> **Capture the Booty (`Objects/Items/Chests`):** CTF mode swaps vanilla flagpoles for animated treasure chests (`BlueBase`/`RedBase` `FlagBase` + `chestBase` + `chestLidClosed`/`chestLidBlue`/`chestLidRed`).

---

## 4. Naval Fleet, Hot-Air Balloon, Submarine & Amphibious Creature

### 4.1 Naval Fleet Matrix (`objects/Vehicles/Sea/`)
Every ship class scales mass, armor material (`54`–`65`), buoyancy hull height, onboard mobile spawn points, and cannon battery count:

| Vessel | Mass | HP | Mat | Torque / Diff | `hullHeight` | Mobile Spawns | Guns | Role / Notes |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `blueGalleon` / `redGalleon` | `3,000,000` | `1,400` | `58` | `2.5` / `2` | `6.0` | `2` | `9` | Capital ship; **staggered ripple broadsides** (`roundOfFire 1.4 / 0.91 / 1.19 / 0.77` across Starboard/Port A–D barrels) |
| `anchoredGalleon` | `3,000,000` | `1,600` | `58` | `2.5` / `2` | `6.0` | `0` | `9` | Stationary/coastal siege galleon variant |
| `BlueBrig` / `RedBrig` | `200,000` | `900` | `58` | `6` / `3` | `6.5` | `1` | `5` | Mid-size warship with onboard mobile `SpawnPoint` |
| `blueSloop` / `redSloop` | `100,000` | `430` | `57` | `6` / `3` | `6.0` | `0` | `5` | Agile frigate/sloop |
| `BlueCutter` / `RedCutter` | `100,000` | `350` | `57` | `6` / `3` | `5.5` | `0` | `3` | Fast light raider |
| `Blue_Privateer` / `Red_Privateer` | `100,000` | `275` | `57` | `6` / `3` | `6.0` | `0` | `4` | Light skirmisher |
| `Runabout` | `20,000` | `120` | `54` | `23` / `0.7` | `1.0` | `0` | `0` | High-speed unarmed boarding skiff |
| `Gnat` | `8,000` | `100` | `56` | `3` / `0.7` | `0.2` | `0` | `1` | Gunboat with bow cannon |
| `Dinghy` | `3,500` | `80` | `56` | `3` / `7` | `0.2` | `0` | `0` | Rowboat landing craft |
| `Mosquito` | `4,500` | `60` | `56` | `5` / `0.7` | `0.22` | `0` | `1` | Light swivel-gun skiff |
| `floatingBarrel` | `5,000` | `30` | `65` | `1` / `1` | `2.0` | `0` | `0` | Playable novelty barrel boat stabilized by `5× FloatingBundle` outriggers |
| **`Turtle`** | `800` | `10` | `55` | `6` / `40` | `4.3` | `0` | `1` | **1775 Bushnell wooden submarine** (see §4.3) |

### 4.2 `Air/Montgolfier` — Flyable Hot-Air Balloon & Launch Pad
`objects/Vehicles/Air/Montgolfier/` builds a controllable hot-air balloon without plane wings:
- **Near-Zero Gravity + High-Ceiling Buoyancy:** `gravityModifier 0.01`, `mass 2500`, `100 HP`, `material 60`, with `FloatingBundle Montgolfier_Floater` (`setHullHeight 1250`).
- **Burner-Controlled Climb + Constant Wind Drift:**
  - `MontgolfierLiftEngine` (`c_ETPlane`, `torque 8`, `diff 2`) binds **`setInputToRoll c_PIfire`** (`minRotation 0/0/0`, `maxRotation 0/0/2`, `setAutomaticReset 1`) so holding **left-click fires the burner to ascend**.
  - `MontgolfierThrustEngine` (`c_ETPlane`, `torque 5`, `diff 5`) locks **`setMinRotation 0/0/1` and `setMaxRotation 0/0/1`**, applying a constant forward breeze regardless of throttle.
  - `RotationalBundle MontgolfierComplex` (`setInputToYaw c_PIYaw`, `setMaxSpeed 30/0/0`) lets the pilot steer the wind direction.
- **Armament & Counter:** Carries a swivel gun (`montSwivelCannon_barrel`, `material 353`) and right-click (`c_PIAltFire`) `Mont_BombRack` keg bomber (`Mont_Bomb`, `material 360`, `radius 20`, `velocity 0`). Countered from the ground by the stationary multi-barrel **`Balloon_Buster`** AA turret (`magSize 5`, `roundOfFire 6`, `material 356`).
- **Launch Pad (`Buildings/balloonLauncher01`):** Bundles `HotAirBalloon_Spawner` (spawns `Montgolfier` at `0/13.3/0`, `holdObject 1`), a dedicated balloon repair zone (`SupplyDepot Mont_repairPoint`, `radius 20`, `addVehicleType Montgolfier -1 1.7 0`), and a **live flame-pit hazard** (`SupplyDepot Fire_Damage`, `radius 2.5`, `workOnSoldiers 1`, `setHealth -1 -2 0` — drains `-2 HP/s` from soldiers stepping in the burner pit).

### 4.3 `Sea/Turtle` — 1775 Bushnell Wooden Submarine
`objects/Vehicles/Sea/Turtle/` adapts Refractor 1 submarine buoyancy into a tiny `800 kg`, `10 HP` one-man wooden sub:
- `2× FloatingBundle Turtle_Floater` (`setHullHeight 4.3`, `setInputToPitch c_PIPitch`, `setMinRotation 0/0/0`, `setMaxRotation 0/180/0`) lets the pilot pitch-control diving depth.
- Armed with a single mine/bomb launcher (`turtle_Ex`, `magSize 1`, `reloadtime 45`, `fireDelay 2`, `velocity 100`, `material 239`). Because `Turtle.con` gives `attGroup 239` a **`damageMod 100.0`** multiplier against every ship hull material (`54–66`), a single successful underwater attack destroys even a `1,400 HP` galleon.

### 4.4 `Land/komodo_dragon` — Rideable Amphibious Creature
`objects/Vehicles/Land/komodo_dragon/` implements a playable giant lizard (`mass 1200`, `20 HP`, `damageFromWater 0`) capable of both land sprinting and swimming:
- **Dual-Medium Propulsion:** Combines a 4-wheel **`c_ETCar` land engine** (`komodo_dragonEngine`, `torque 20`, `diff 2`) with a **`c_ETShip` water engine** (`kdragon_WaterEngine`, `torque 3`, `diff 0.7`), `4× FloatingBundle kdragon_floater` (`setHullHeight 0.1`), and bow/stern rudders (`kdragon_Rudder_Bow`/`Stern`).
- **Melee Bite Attack:** Dual `FireArms` (`kdBite`/`kdBite2`, `roundOfFire 3`, `velocity 57`) fire invisible `kdBite_Projectile` rays (`timeToLive 0.04 s` → `2.28 m` chomp reach, `material 355`).

---

## 5. Interactive Fortresses, Supply Tricks & Ambient Storm Loops

### 5.1 Operable & Destructible Fortress Gates (`Gate01`, `waterDoor01`)
`objects/Vehicles/Land/Gate01/` (`300 HP`, `material 500`) and `waterDoor01/` (`400 HP`, `material 500`) are interactive fortress doors built as stationary `PlayerControlObject`s:
- **Player-Operated Crank:** Entering `Gate01Entry` (`radius 2`) places the player at `handle_Seat` facing a lever (`RotationalBundle Gate01_actuator`, `-8°..+8°` pitch, `setAutomaticReset 1`). Pressing forward/back (`c_PIPitch`) drives two mirrored door wings (`Gate01_door_left` & `Gate01_door_right`, `setInputToYaw c_PIPitch`, `setMinRotation -90/0/0`, `setMaxRotation 0/0/0`, `setMaxSpeed 20/0/0`) smoothly open or shut.
- **Breachable Wreck State:** Blasting the gate with cannons or `PowderKeg`s (`3.4×` vs `material 500`) destroys it into `Gate01_wreck` (`timetoliveafterdeath 0`), opening the breach permanently until respawn.

### 5.2 Destructible Walls, Forward Spawn Tunnels & Spawn Cottages
- **Breachable Walls & Grates:** `DestPortWallA10x20/20x20/40x20` (`300 HP`, `material 501`), `LogGate01` (`450 HP`, `material 501`), `StoneBridgeGrate` (`450 HP`, `material 501`), and `fort_destwall` (`300 HP`, `material 499`) allow siege cannons and powder kegs to blow permanent openings in coastal fortresses.
- **Destructible Tunnel Spawns (`bTunnelExit01` / `rTunnelExit01`):** `400 HP` PCOs (`material 57`) whose working LOD embeds `SpawnPoint bTunnelExit01_spawner` (`setGroup 89`, `minimap_icon_TunnelBlue_16x16.dds`). Destroying the tunnel entrance switches to `bTunnelExit01_wreck`, disabling that team's forward spawn until rebuilt/respawned.
- **Spawn Cottages (`cottage01_BlueSpawn` / `RedSpawn`):** `10,000 HP` (`material 100`) PCO wrappers around a `SpawnPoint`, enabling `ObjectSpawner`-managed spawn huts independent of `ControlPoint` flags.

### 5.3 Creative `SupplyDepot` & Self-Draining Ambient Patterns
- **Scriptless Ambient Storm Lightning (`Stationary_Weapons/LightningFX`):**
  - A `40 HP` stationary `PlayerControlObject` (`material 43`, `explosionDamage 0`, `explosionRadius 0`, `timeToLiveAfterDeath 0`) with **`criticalDamage 40`** and **`hpLostWhileCriticalDamage 10`**.
  - The instant it spawns, it begins draining `10 HP/s` (`4 s` total lifetime), triggering pre-strike lightning sheet flashes at `12 HP` and `6 HP` (`e_Lightning_flasher`) and a full bolt at `0 HP` (`e_Lightning`), before despawning and letting its `ObjectSpawner` fire the next storm cycle.
- **Roast-Lizard Campfire Healing (`Buildings/lizardLunch`):**
  - Static campfire mesh (`lizardCampFire` + `e_lizardLunchFire`) carrying `SupplyDepot Lizard_Medicpoint` (`radius 3`, `workOnVehicles 0`, `workOnSoldiers 1`, `setHealth -1 4.0 0`) — standing by the roasting Komodo heals `+4 HP/s`.
- **Explosive Sabotageable Ammo Depots (`Stationary_Weapons/ammoKegs`):**
  - `60 HP` PCO (`material 43`, `explosionRadius 12`, `explosionDamage 25`, `explosionForceMod 60`) wrapping `SupplyDepot AmmoKegsSupplyDepot` (`radius 3`, resupplies soldiers & vehicles). Because `Cutlass` (`210`) and `Tankard` (`212`) deal `damageMod 10` against `material 43`, raiders can silently sabotage enemy ammo piles in melee — or shoot them to blast nearby defenders.

---

## 6. Notable Map-Embedded Overrides Across the `52` Levels

While most of the `52` maps rely purely on base `Objects.rfa`, ~`10` levels pack map-side `Objects/` trees to preserve legacy versions, fix bugs, or customize rules:

| Level Archive | Size | Modes | Map-Embedded Technical Highlights |
|---|---:|---|---|
| `bfp_scurvy_cove_classic.rfa` | `65.2 MB` | Conquest | Embeds a full **`18`-directory legacy object snapshot** (`blueFort`, `blueSloop`, `redSloop`, `CoastalMortar`, `Musket`, `Pistol`, `BPKit`, `RPKit`, `Gate01`, `boatHouse*`) inside the map `.rfa` so players can run classic Scurvy Cove alongside the revamped `bfp_scurvy_cove.rfa` (`51.2 MB`) |
| `bfp_uncharted_waters.rfa` | `27.9 MB` | Conquest, CTF | `22` custom `.con` files overriding `8_Pounder`, `RedCutter`, `Mosquito`, and both teams' `Cannoneer` kits |
| `bfp_sanctuary.rfa` | `40.1 MB` | Conquest, CTF | Custom `Sarcophagus` static mesh (`CustomObjects/Sarcophagus`) plus full naval + Komodo + gate sandbox |
| `isle_of_woe.rfa` | `6.4 MB` | Conquest | Overrides `BlueBrig`/`RedBrig` to inject `ObjectTemplate.AddPcoPosId 0` (documented inline as a Refractor 1 PCO seat-ID fix) |
| `bfp_dead_calm.rfa`, `bfp_short_on_supplies.rfa`, `pirates_playhouse.rfa`, `bfp_mr_coconuts_island_getaway.rfa` | `5.3–12.8 MB` | Conquest | Custom kit-restricted combat modes (`rBoardingKit`/`bBoardingKit` ship-boarding battles, `RedIslandMarauder`) plus map-local `ammocrate`/`signB` props |
| `bfp_king_of_the_caribbean.rfa`, `bfp_mysterious_mountain.rfa`, `the_crossing.rfa`, `trauma.rfa`, `visby_ruins.rfa` | `3.4–23.9 MB` | Conquest, CTF | Map-local `.sm` props (`KOTC_island_block`, `MountainArch01`, custom signage, `ammocrate`) |

---

## 7. Key Refractor 1 Patterns Worth Reusing

| Pattern | Mechanism | Where Used |
|---|---|---|
| **True multi-pellet shotgun / volley fan** | Multiple `ObjectTemplate.addFireArmsPosition 0/0/0 <yaw>/<pitch>/0` vectors with `magSize` equal to barrel count + `fireOnce 1` + `autoReload 1` | `Blunderbuss` (13 pellets), `DucksFoot_Pistol` (5-shot fan) |
| **Rolling cinematic ship broadsides** | Asymmetric `roundOfFire` (`1.4`, `0.91`, `1.19`, `0.77`) across parallel cannons on the same fire input | `blueGalleon` / `redGalleon` |
| **Deployable field artillery from infantry kit** | `HandFireArms` → short-lived `Projectile` → child `ObjectSpawner` (`holdObject 1`, `TimeToLive 1`) | `8_Pounder` / `8pdrH` |
| **Floating naval mine / buoyant thrown keg** | Attaching `FloatingBundle`s directly onto a `Projectile` template (`timeToLive 6`) | `PowderKegProjectile` (`2× PowderKegFloater`) |
| **Flyable hot-air balloon** | `gravityModifier 0.01` + `FloatingBundle` (`setHullHeight 1250`) + burner `c_ETPlane` on `c_PIfire` + locked-rotation constant-wind `c_ETPlane` | `Air/Montgolfier` |
| **Amphibious creature vehicle** | Combining `c_ETCar` 4-wheel drive + `c_ETShip` water engine + `FloatingBundle`s + short-TTL melee bite `FireArms` | `Land/komodo_dragon` |
| **Player-cranked & breachable fortress gate** | Stationary PCO (`material 500`) with `EntryPoint` + `RotationalBundle` doors bound to `setInputToYaw c_PIPitch` (`-90°..0°`) + wreck breach LOD | `Gate01`, `waterDoor01` |
| **Destructible forward spawn tunnel** | Embedding a `SpawnPoint` inside a PCO's working LOD so destroying the structure disables the spawn | `bTunnelExit01`, `rTunnelExit01` |
| **Scriptless periodic ambient FX loop** | Self-draining PCO (`criticalDamage == hitpoints`, `hpLostWhileCriticalDamage 10`, `timeToLiveAfterDeath 0`) triggering staged `addArmorEffect`s + `ObjectSpawner` respawn | `Stationary_Weapons/LightningFX` |
| **Environmental heal/hazard props & explosive depots** | Static `Bundle` or destructible PCO wrapping `SupplyDepot` with positive (`+4 HP/s`), negative (`-2 HP/s`), or sabotageable ammo parameters | `lizardLunch`, `balloonLauncher01` (`Fire_Damage`), `ammoKegs` |
