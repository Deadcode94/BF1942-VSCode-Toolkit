# Galactic Conquest 8.5 (`Mods/GCMOD`) — Levels, Space Objectives & Podracing

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope & Provenance:** Archive-verified technical survey of all **`30` levels** under `Mods/GCMOD/Archives/bf1942/levels/`, focusing on `ObjectiveMode` space/assault missions, one-way Conquest Push mechanics, Podracing physics, and map-embedded custom object packs.
>
> **Companion document:** [GCMOD Mod Overview & Mechanics](./01-mod-overview-and-mechanics.md) · **Related references:** [XPack2 Objectives & Levels](../xpack2/02-weapons-materials-objectives-and-levels.md) · [Interstate '82 Level Patterns](../interstate/02-level-mechanics-and-patterns.md) · [Battlefield: Pirates Levels](../Pirates/01-pirates-architecture-and-mechanics.md)

---

## 1. Full 30-Map Catalog & Game-Mode Taxonomy

`GCMOD 8.5` ships `30` `.rfa` levels (`3.39 MB` to `59.26 MB`), spanning four distinct architectural tiers: **4 `ObjectiveMode` space/assault missions**, **1 one-way Push Star Destroyer assault**, **2 custom racing worlds (Podracing & Starfighter Bonus Race)**, and **23 planetary Conquest / CTF / TDM battlefields** (including `7` `GC_Mini_*` small-scale maps).

| Map Archive | Size | Modes | Custom `.con`s | Map-Level Technical Highlights |
|---|---:|---|---:|---|
| **`GC_DeathStar.rfa`** | `12.18 MB` | `ObjectiveMode` | `12` | Death Star trench run targeting `ds_objective_new` (`DEATH_STAR_REACTOR`), `900 s` `TimerObjective`, `tieadvanced`, turbolasers, tramcars |
| **`GC_Taskforce.rfa`** | `3.42 MB` | `ObjectiveMode` | `0` | Pure deep-space fleet battle (`ViewDistance 3000`); symmetric `DestroyTargetObjective`s on `Carrack`s, `Lancer`s, `Runner`s, and `NebulonB`s |
| **`GC_Tanaab.rfa`** | `3.39 MB` | `ObjectiveMode` | `0` | 4-target space station assault (`COMM_DISH`, `LAUNCH_BAY_TEST`, etc., `ViewDistance 3000`, `NoCamo`/`NoDet` kits) |
| **`GC_Alaris_Prime.rfa`** | `32.40 MB` | `ObjectiveMode` | **`210`** | Massive planetary objective assault (`THE_SHIELD_GENERATOR` + `THE_ION_CANNON`, `Alaris_FuelTank`, `Ap_vent_shield`, `CrateTransporter`, `SM`) |
| **`GC_Judicator_Push.rfa`** | `17.49 MB` | Conquest (**Push**) | `25` | Linear Star Destroyer interior assault using **`onlyTakeableByTeam 2`**, `R2D2` (`destroyOnExit 1`), `droid_kill` anti-mouse-droid barrier, `ambient_jud_*` |
| `GC_Judicator.rfa` | `17.15 MB` | Conquest | `10` | Standard Star Destroyer interior conquest (`wLvl=180`) |
| **`GC_Podrace.rfa`** | `56.99 MB` | Conquest (Race) | `71` | Full Boonta Eve Podracing arena: `PodRacerV1`, `Gasgano`, `Teemto`, `Repaircraft`, `pod_shieldgate`, `ambient-crowd`/`stadium`, live `.bik` shaders |
| **`GC_BonusRace.rfa`** | `37.58 MB` | Conquest (Race) | `20` | Multi-class Star Wars vehicle/starfighter race (`EWing`, `MilleniumFalcon`, `RepGun`, `TieFighter`, `AWing`, `X-Wing`, `Cloudcar`, `Speederbike`, `Skyhopper`) |
| **`GC_Endor.rfa`** | `59.26 MB` | Conquest | **`160`** | Largest map archive; custom `endor_bunkerdoor` (`250 HP` `mat 811` breachable door), `endor_bunker_*`, `Endor_Lift`, `endor_log`, `EwokGlider_static`, `ATAT_Static` |
| **`GC_Mos_Eisley.rfa`** | `54.11 MB` | Conquest | **`124`** | Full Tatooine spaceport with custom `e_sandstorm`, modular multi-story `ME_building_*`, `sandcrawlerstatic`, `Ewebstationary` (`wLvl=-10`) |
| **`GC_Ryloth.rfa`** | `56.62 MB` | Conquest | `70` | Custom `D_rebtrans1`, `firehawk_pen`, `imp_wall`, `container`, `ewebstationary` (`SM` + custom `textures/init`) |
| `GC_Hoth.rfa` | `39.06 MB` | Conquest | `0` | Iconic Echo Base assault (`ATAT`, `ATST`, `Snowspeeder` `HSS` harpoon, `DestroyableSG` `1,400 HP` shield generator, `echo_contpan.rs` `.bik` screens) |
| `GC_BCanyon.rfa` | `45.29 MB` | Conquest | `2` | Beggar's Canyon vehicle/air combat |
| `GC_Lok.rfa` | `43.75 MB` | Conquest, CTF, TDM | `10` | Multi-mode planetary battle with custom `SM` |
| `GC_Dantooine.rfa` | `43.66 MB` | Conquest | `0` | Open planetary warfare (`wLvl=28`) |
| `GC_Corellia.rfa` | `39.58 MB` | Conquest | `5` | Corellia assault (`wLvl=65`) |
| `GC_Bespin_Night.rfa` | `34.62 MB` | Conquest | `5` | Night Cloud City variant with custom `SM` & AI overrides |
| `GC_Tatooine.rfa` | `30.13 MB` | Conquest | `12` | Tatooine desert warfare (`Sandcrawler`, `SailBarge`, `Skiff`) |
| `GC_Kryos.rfa` | `21.70 MB` | Conquest | `2` | Ice/water world (`wLvl=75`) |
| `GC_MonCal.rfa` | `15.73 MB` | Conquest | `0` | Mon Calamari aquatic/island battle (`wLvl=94`, `Amphibian` & `Waveskimmer`) |
| `GC_Anchorhead.rfa` | `12.60 MB` | Conquest | `2` | Tatooine outpost battle |
| `GC_Bespin.rfa` | `9.84 MB` | Conquest | `2` | Daytime Cloud City (`Cloudcar`, `Cloudbus`, `Uplift`) |
| `GC_Vanguard.rfa` | `5.10 MB` | Conquest | `0` | Space/orbital Conquest (`wLvl=35`) |
| `GC_Mini_Hoth.rfa` | `15.57 MB` | Conquest | `23` | Compact Hoth map borrowing `endor_bunkerdoor` & custom effects |
| `GC_Mini_Wasteland.rfa` | `11.81 MB` | Conquest | `5` | Compact map with custom `SM` |
| `GC_Mini_Dant.rfa` | `11.16 MB` | Conquest | `2` | Compact Dantooine with custom `SM` |
| `GC_Mini_Cove.rfa` | `10.25 MB` | Conquest | `0` | Compact coastal map (`wLvl=100`) |
| `GC_Mini_Chandrila.rfa` | `9.96 MB` | Conquest, CTF, TDM | `0` | Compact multi-mode arena |
| `GC_Mini_Wayfar.rfa` | `9.83 MB` | Conquest, CTF, TDM | `2` | Compact multi-mode Tatooine settlement |
| `GC_Mini_Caves.rfa` | `6.01 MB` | Conquest | `0` | Close-quarters cavern combat |

---

## 2. `ObjectiveMode` Space & Assault Architecture

`GCMOD` leverages Refractor 1's `ObjectiveMode` engine (originally introduced for Secret Weapons of WWII — see [XPack2 Objectives](../xpack2/02-weapons-materials-objectives-and-levels.md)) to stage four iconic Star Wars setpiece missions without custom executables:

### 2.1 `GC_DeathStar.rfa` — The Trench Run
- **Objective Graph (`ObjectiveMode/ObjectiveSpawnerTemplates.con`):**
  - **Rebel Win Condition (`Team 2`):** `ANDCompositeObjective Composite` wrapping `DestroyTargetObjective DestroyTurbine01` (`ObjectiveName DEATH_STAR_REACTOR`, `setTargetName Turbine01`), spawned via `TurbineSpawner` (`SpawnDelay 9999`) pointing to **`ds_objective_new`**.
  - **The Exhaust Port Target (`objects/Buildings/Common/DS_Objective_New/objects.con`):** A stationary **`900 HP` `PlayerControlObject`** (`material 821` capital armor, `criticalDamage 35`, `hpLostWhileCriticalDamage 4`, `timetoliveafterdeath 9999`, blank minimap icon) tucked inside the trench exhaust shaft so only capital/proton-torpedo ordnance can reliably destroy it.
  - **Imperial Win Condition (`Team 1`):** `TimerObjective Timer` with **`TimeLimit 900.0`** (`15` minutes) — Empire wins if the Death Star stays intact until countdown expiration.
  - **Defenses & Hero Craft:** Spawns Darth Vader's **`tieadvanced`** (`SpawnDelay 70`, `130 HP`, mobile spawn), `tiefighter`, `largeturbolaser` (`1..3`), `turbolaser`, `tramcar`, and Rebel `rogue` / `ywing` squadrons.

### 2.2 `GC_Taskforce.rfa` — Symmetric Capital-Ship Fleet Battle
- **`ViewDistance 3000`** open space battlefield where **both teams are registered as defenders** (`objectiveManager.setDefender 1` and `objectiveManager.setDefender 2`) with symmetric fleet-wide `DestroyTargetObjective`s:
  - Empire protects `Carrack`s (`CAR_VIGILANCE`, `CAR_TORMENT`) and `Lancer`s (`LancerSpawner01/02`).
  - Rebels protect `Runner`s (`RunnerSpawner01/02`) and `NebulonB` frigates (`NebSpawner01/02`).
- Every player spawns with dedicated space-pilot kits (`Empire_Taskforce` / `Rebel_Taskforce`) inside flyable capital ships (`2` mobile `SpawnPoint`s each) and launches starfighters from space.

### 2.3 `GC_Tanaab.rfa` & `GC_Alaris_Prime.rfa`
- **`GC_Tanaab.rfa`** (`ViewDistance 3000`): 4 Imperial space-station targets (`COMM_DISH`, `LAUNCH_BAY_TEST`, plus 2 more) combined in `AlliedANDCompositeObjectiveSpawner` against `AxisTimerObjectiveSpawner`, using balance-restricted kits (`Empire_Scout_NoCamo`, `Empire_Engineer_NoDet`, `Rebel_Scout_NoCamo`).
- **`GC_Alaris_Prime.rfa`** (`210` custom `.con` files): Full planetary objective raid requiring Rebels to destroy `THE_SHIELD_GENERATOR` (`Alaris_FuelTank` / `Alaris_shieldgen`) and `THE_ION_CANNON` (`ionobjective`), packing three standout scriptless Refractor 1 setpiece tricks:
  - **Remote Console-Linked Door & Remote Deflector Shield (`consoledoor`, `Alaris_shieldgen`):** Rather than trying to message a separate object, both PCOs mount the remote barrier **hundreds of meters away inside the same PCO hierarchy**: `consoledoor` (`100 HP` breakable panel at `0/0/0`) mounts `Bundle dadoor` (`material 84`) at **`-286.76/97.68/443.15` (`536 m` away)**, while `Alaris_shieldgen` (`900 HP`) mounts `holder` → `d_iondeflector` at **`23.08/30.13/-151.42` (`156 m` away)**. Destroying the console or generator switches the `LodObject` to its wreck LOD, **instantly dropping the remote blast door or Ion Cannon shield**.
  - **Timed Self-Opening Hazard Barrier (`Ap_vent_shield`):** `8,000 HP` PCO (`material 84`, `criticalDamage 8000`, `hpLostWhileCriticalDamage 400` → auto-opens after `20 s`) combining an `Obstacle` blocker with `SupplyDepot tabuzone` (`radius 2`, `workOnVehicles 1`, `workOnSoldiers 1`, `setHealth -1 -5 0`).
  - **Scriptless Auto-Firing Planetary Ion Cannon (`ion_autofire`):** `1 HP` PCO (`criticalDamage 1`, `hpLostWhileCriticalDamage 1`, `explosionDamage 0`) triggering `addArmorEffect 1 e_ion_autofire` (`15 s` emitter) on a repeating `ObjectSpawner` timer so the Ion Cannon periodically fires skyward automatically.

---

## 3. One-Way "Push" Mode (`GC_Judicator_Push.rfa`)

Vanilla BF1942 Conquest allows any team to recapture any flag. `GC_Judicator_Push` transforms an Imperial Star Destroyer interior into a **linear one-way Push assault** using three cleanly combined Refractor 1 mechanisms:

1. **Irreversible Checkpoint Locking (`ControlPointTemplates.con`):**
   ```text
   ObjectTemplate.create ControlPoint checkpoint_3template
   ObjectTemplate.team 1
   ObjectTemplate.onlyTakeableByTeam 2
   ObjectTemplate.loseControlWhenEnemyClose 1
   ObjectTemplate.loseControlWhenNotClose 0
   ```
   Setting **`onlyTakeableByTeam 2`** means Rebels (`Team 2`) can advance deck by deck through the Star Destroyer, and once a deck falls, Imperial defenders (`Team 1`) can never back-cap it.
2. **Self-Destructing Droid Escort (`objects/R2D2/Objects.con`):**
   - Map-local `R2D2` (`20 HP`, `VehicleFOV 1.8`) sets **`ObjectTemplate.destroyOnExit 1`** so abandoning the droid destroys it immediately instead of leaving abandoned droids clogging corridors.
3. **Anti-Droid Corridor Barrier (`objects/droid_kill/Objects.con`):**
   - Embeds `SupplyDepot Droid_death` (`radius 20`, `workOnVehicles 1`, `workOnSoldiers 0`, `addVehicleType mouse_droid -1 -100 0`) inside an ammo-box prop to instantly destroy remote `mouse_droid`s attempting to enter restricted Star Destroyer zones.
4. **Timed Self-Opening Laser Blast Door (`objects/jud_destr_door/Objects.con`):**
   - `8,000 HP` PCO (`material 84`, **`criticalDamage 8000`**, **`hpLostWhileCriticalDamage 200`** → auto-opens after `40 s`) combining `Obstacle destr_door_obst` with `SupplyDepot tabuzone` (`radius 2`, `workOnVehicles 1`, `setHealth -1 -5 0`) to damage vehicles touching the energy barrier.

---

## 4. Podracing & Starfighter Racing (`GC_Podrace.rfa` & `GC_BonusRace.rfa`)

### 4.1 `GC_Podrace.rfa` (`56.99 MB`, `71` Custom `.con`s)
Transforms BF1942 into a Tatooine Boonta Eve Podracing arena complete with `pod_finishlinearch`, `pod_finishlinetower`, `pod_shieldgate`, `pod_stadiumseats`, `ambient-crowd`, `ambient-stadium`, `pod_cave`, and custom racers (`PodRacerV1`, `Gasgano`, `Teemto`, plus `Repaircraft` and `tatooinebus`):
- **Triple-`c_ETPlane` Hover-Racer Physics (`Objects/PodRacerV1/Physics.con`):**
  - **Main Turbine (`PodRacerEngine`):** `c_ETPlane`, **`setTorque 800`**, **`setDifferential 200`**, `c_PIThrottle`, attached to 4 invisible hover springs (`PodRacerFrontWheelR/L`, `BackSpringR/L`).
  - **Yaw Thruster (`PodRacerTailEngine`):** `c_ETPlane`, `setTorque 50`, `setDifferential 1`, `setInputToRoll c_PIYaw`, `±15°` range for aggressive drift steering.
  - **Booster / Downforce Engine (`PodRacerDEngine`):** `c_ETPlane`, `setTorque 250`, `setDifferential 30`, `minRotation 0/0/20` to `maxRotation 0/0/200` (`maxSpeed 0/0/6000`).
- **On-Demand Mid-Race Self-Repair & Zero-Velocity Audio Triggers (`PodRacerV1/Weapons.con`):**
  - `PodRacerV1` spawns at `hitpoints 500` out of `maxhitpoints 900`. Holding left-click (`c_PIFire`) triggers `PodRacerRepair`, firing a `0.04 s` `Projectile` (`PodRacerRepair_projectile`) carrying **`SupplyDepot PodRacer_repair_point`** (`radius 10`, `addVehicleType Podracer*V1 -1 6 0`) so racers can actively repair/overcharge their pods mid-race.
  - Right-click (`c_PIAltFire`) triggers zero-velocity `FireArms` (`PodRacerTurboSound`, `PodRacerBrakeSound`) purely to fire synchronized cockpit sound scripts.
- **Self-Opening 5-Second Race Start Gate (`pod_shieldgate`):**
  - `20 HP` PCO (`criticalDamage 20`, `hpLostWhileCriticalDamage 4`, `timetoliveafterdeath 1`) that counts down `5 s` on spawn and triggers `addArmorEffect 0 e_pod_start` as the starting shield drops.
- **`800 m` Boom-Arm Orbiting Ambient Traffic (`Rebrunner`, `Repaircraft`, `t16`, `tatooinebus`, `TIE`):**
  - Uses nested `RotationalBundle`s (`setContinousRotationSpeed 1/0/0` / `-1/0/0`) offsetting static ship bundles `800 m` out (`setPosition 800/0/0`) to sweep ambient Star Wars traffic continuously above the canyon without AI bots.
- **Live `.bik` Podracer Assets:** Mod `Movies/` includes `PodRacerCockpit.bik`, `Gasgano_EnergyClutch.bik`, and `Teemto_EnergyClutch.bik`, alongside `R2_projector2.bik` mapped inside `GC_Podrace/StandardMesh/Vehicles/R2D2x/R2D2x_Projector.rs`.

### 4.2 `GC_BonusRace.rfa` (`37.58 MB`, `20` Custom `.con`s)
- Multi-class open air/ground racecourse spawning both teams' entire speed roster (`TieFighter`, `TieInterceptor`, `AWing`, `X-Wing`, `EWing`, `MilleniumFalcon`, `Cloudcar`, `Epsilon`, `RepGun`, `Speederbike`, `Skyhopper`), with map-local overrides for `EWing`, `MilleniumFalcon`, and `RepGun`.

---

## 5. Mega-Custom Planetary Worlds

- **`GC_Endor.rfa` (`59.26 MB`, `160` custom `.con`s):**
  - Embeds an entire Endor forest moon object suite: breachable **`endor_bunkerdoor`** (`250 HP` `PlayerControlObject`, `material 811`, `timetoliveafterdeath 0`, hidden minimap icon), `endor_bunker_bottom`/`top`/`tunnel`, `Endor_Lift`, `endor_log`, `ATAT_Static`, `Controldesk`, and dense custom redwood canopy.
  - **Zero-Physics Multi-Floor Teleport Elevator (`Vehicles/Land/Lift_Cabine`):** A `9,999 HP` stationary PCO with floor-1 entry at `0/0/0` and child sub-PCO seats (`LiftCabine_Pos2` at `-0.5/21.55/0`, `LiftCabine_Pos3`) plus cameras offset to `Y = +500 m` displaying `Lifthud`. Players enter the lift, press `1`/`2`/`3` to pick a floor, and exit directly onto that deck — eliminating moving-platform physics glitches entirely.
  - **Flyable VTOL `EwokGlider` Rock-Bomber (`Vehicles/Air/EwokGlider`):** `30 HP` glider combining `c_ETPlane` (`torque 70`), a tilting `EwokGliderVTOLEngineRack` (`torque 8`), and zero-velocity `RockWeapon` (`roundOfFire 3`, `material 544`, `radius 15`) dropping explosive boulders from the canopy.
- **`GC_Mos_Eisley.rfa` (`54.11 MB`, `124` custom `.con`s):**
  - Urban desert combat across custom multi-story `ME_building_*` compounds, `sandcrawlerstatic`, `e_sandstorm` weather emitter, and map-local `Ewebstationary` turrets (`waterLevel -10` to keep the desert dry).
- **`GC_Ryloth.rfa` (`56.62 MB`, `70` custom `.con`s):**
  - Custom `D_rebtrans1` transport, `firehawk_pen`, `imp_wall`, `container`, and dedicated `textures/init` overrides.

---

## 6. Key Level-Design Patterns Worth Reusing

| Pattern | Mechanism | Where Used |
|---|---|---|
| **One-way Conquest "Push" mode** | `ObjectTemplate.onlyTakeableByTeam <attackingTeam>` + `loseControlWhenEnemyClose 1` on sequential `ControlPoint`s | `GC_Judicator_Push` |
| **Timed Death Star / station assault** | `ObjectiveMode` combining `DestroyTargetObjective` (`ds_objective_new` `900 HP` `mat 821` PCO) + `ANDCompositeObjective` vs. `TimerObjective` (`900 s`) | `GC_DeathStar`, `GC_Tanaab`, `GC_Alaris_Prime` |
| **Symmetric space fleet battle** | `objectiveManager.setDefender 1` **and** `2` with both fleets' flyable capital ships (`2` mobile spawns each) registered as `DestroyTargetObjective`s | `GC_Taskforce` |
| **Targeted anti-vehicle zone barrier** | Hidden `SupplyDepot` (`workOnVehicles 1`, `workOnSoldiers 0`, `addVehicleType <target> -1 -100 0`) | `GC_Judicator_Push` (`droid_kill`) |
| **Extreme-speed hover racing & mid-race self-repair** | Triple `c_ETPlane` thruster stack (`torque 800`/`50`/`250`) + `c_PIFire` `SupplyDepot`-carrying `0.04 s` repair projectile (`500/900 HP`) | `GC_Podrace` (`PodRacerV1`, `Gasgano`, `Teemto`) |
| **Remote console-linked door / remote shield generator** | Mounting a distant `Bundle`/`Obstacle` (`156–536 m` offset!) inside a destructible console/generator PCO so wreck LOD drops the remote barrier | `GC_Alaris_Prime` (`consoledoor`, `Alaris_shieldgen`) |
| **Zero-physics multi-floor teleport elevator** | Stationary `9,999 HP` PCO placing sub-PCO seats/exits at each floor's Y-height (`+21.55 m`) with `Y = +500 m` `Lifthud` camera | `GC_Endor` (`Lift_Cabine`) |
| **Timed self-opening laser door / race start gate** | Self-draining PCO (`criticalDamage == hitpoints`) with `Obstacle` + `SupplyDepot tabuzone` (or `e_pod_start` at `0 HP`) | `GC_Judicator_Push` (`jud_destr_door`), `GC_Alaris_Prime` (`Ap_vent_shield`), `GC_Podrace` (`pod_shieldgate`) |
| **Scriptless periodic skyward superweapon FX** | `1 HP` self-draining PCO (`criticalDamage 1`, `hpLostWhileCriticalDamage 1`) triggering `15 s` `addArmorEffect` on an `ObjectSpawner` loop | `GC_Alaris_Prime` (`ion_autofire`) |
| **Orbiting ambient sky traffic** | Nested `RotationalBundle`s (`±1°/s`) carrying static ship bundles on `800 m` boom arms | `GC_Podrace` (`Rebrunner`, `Repaircraft`, `t16`, `tatooinebus`, `TIE`) |
| **Breachable bunker door PCO** | Stationary `250 HP` `PlayerControlObject` (`hasMobilePhysics 0`, `timetoliveafterdeath 0`, blank minimap icon) | `GC_Endor` & `GC_Mini_Hoth` (`endor_bunkerdoor`) |
