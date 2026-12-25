# Empires V0.2 (Krenzo) — RTS Commander, Fog of War, Economy & Tech Tree

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Source:** `Mods/Empires/Archives/Objects.rfa` (`1,525` files: `610` Imperial + `610` Northern Faction mirrored), `Game.rfa`, `EMP_BaenIsland.rfa`, `EMP_DesertValley.rfa`, `EMP_GlycenPipeline.rfa`, and `changelog.txt` (`Empires V0.2`, April 10, 2004).
> **Companion Doc:** [02-homing-dropship-infantry-and-engineering.md](./02-homing-dropship-infantry-and-engineering.md) — Autonomous 3D homing missiles, Dropship vehicle airlift, Engineer walls/turrets, Scout prop-hunt disguises, and engine crash lessons.
> **Cross-references:** [Declarative Computing (SOCCER MOD)](../soccer/01-declarative-computing-and-games.md) · [Multiplayer & Networking](../../vanilla-bf1942/10-networking-and-multiplayer.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md)

---

## 1. Historical & Architectural Significance

Built in **April 2004** (22 years before SOCCER MOD 2026), **Empires V0.2** pioneered **full declarative HP-register + `SupplyDepot` computing inside Refractor 1** with zero engine modifications. Every major RTS system — Fog of War, 3D clickable menus, a `0..999` faction resource bank, affordability build locks, an 11-technology research tree with live progress bars, Engineer-constructed buildings, and global endgame chain-destruction — runs entirely on standard `.con` primitives (`PlayerControlObject` HP registers, `SupplyDepot` buses, `addArmorEffect` decoders, and `SpriteParticle` UI icons).

---

## 2. Free-Roaming RTS Commander Camera & Real-Time *Fog of War*

### 2.1 Commander Camera (`IMP_commanderPCO`)
- Launched from `IMP_commandTank` (`800 HP`, no minimap icon so enemy commanders cannot spot it easily), `IMP_commanderPCO` is a high-drag floating camera PCO (`mass 1,000,000`, `drag 110`, `hasResponsePhysics 0`, `destroyOnExit 1`, `CameraDelayTime 2.5`, `CameraDelayDistance 15.0`, `artPos 1`, `setPcoId 30`) steered in 3D via orthogonal `c_ETPlane` hover engines (`torque 10000`, `differential 100`).

### 2.2 Fog of War & Anti-Build Blocking (`IMP_commanderPCO` + `IMP_e_blackOutComm` + `IMP_vehicleCommBlackOut_Object`)
```con
ObjectTemplate.create PlayerControlObject IMP_commanderPCO
ObjectTemplate.hitpoints 90
ObjectTemplate.maxhitpoints 98
ObjectTemplate.criticalDamage 89
ObjectTemplate.hpLostWhileCriticalDamage 0
ObjectTemplate.addArmorEffect 98 IMP_e_blackOutComm 0/0/0
ObjectTemplate.addArmorEffect 90 IMP_e_rocketHomingStable 0/0/0
ObjectTemplate.addArmorEffect 89 IMP_commanderPCO_Repair_EB 0/0/0

ObjectTemplate.create EffectBundle IMP_e_blackOutComm
ObjectTemplate.addTemplate IMP_blackOutCommRepair_SD
ObjectTemplate.addTemplate IMP_blackOutComm_SO
ObjectTemplate.addTemplate e_DefGunDamage
ObjectTemplate.timeToLive CRD_NONE/-1/0/0
```

- **How Fog of War works:**
  1. **Baseline (`90 HP`):** The Commander Camera sits safely at `90 HP` (`89 HP` runs `IMP_commanderPCO_Repair_EB` with `+1 HP/s` so friendly anti-fog pulses never damage the camera below `89–90 HP`).
  2. **Enemy Blackout Field:** Every enemy unit carries `IMP_vehicleCommBlackOut_Spawner` (`holdObject 1`, `IMP_vehicleCommBlackOut_Object` `88/90 HP`) whose `SupplyDepot` heals the enemy Commander Camera up to **`98 HP`** whenever the camera flies over unrevealed enemy units.
  3. **Vision Blinding + Build Lock (`98 HP`):** `addArmorEffect 98 IMP_e_blackOutComm` spawns an opaque visual enclosure (`IMP_blackOutComm_SO`) + smoke (`e_DefGunDamage`) right over the camera **and** runs `IMP_blackOutCommRepair_SD` (`radius 9999`, `-1000 HP` on `IMP_refinery_Spawner_Object`, `IMP_spawnBunker_Spawner_Object`, etc.) so the Commander **cannot drop buildings inside Fog of War**.
  4. **Friendly Reveal:** Nearby friendly vehicles/units suppress enemy `vehicleCommBlackOut_Object`s, clearing the fog automatically whenever friendlies have sightlines.

---

## 3. Right-Click 3D Shoot-to-Click RTS Menus (`_commanderPCO/menu`)

Instead of modifying `menu.rfa` UI code, Krenzo built **interactive 3D floating menus** directly in the game world:

1. **Opening the Menu:** Right-clicking (`c_PIAltFire`) in `IMP_commanderPCO` fires `IMP_commanderPCO_rightClickMenu_Firearm` (`disableWhenFired 1`), spawning and transferring the Commander into `IMP_commanderPCO_Menu` (with physical `IMP_commanderPCO_enclosure` protection).
2. **3D `SpriteParticle` UI Buttons:** Every option across Build, Research, Factory, Command Waypoint, Engineer, Medic, and Scout menus is a tiny `PlayerControlObject` (`hitpoints 4`, `maxhitpoints 6`) with 4 HP states:
   - `6 HP` → **Disabled** (`SpriteParticle` icon texture `*-dis`, `size 0.2`, `lodDistance 6`, `hasStaticColor 1`)
   - `5 HP` → **Selected** (triggers the build/research/spawn action)
   - `4 HP` → **Stable / Available**
   - `2 HP` → **Repair / Reset**
3. **Click & Auto-Close:** Left-clicking (`c_PIFire`) fires a pointer projectile onto the aimed button PCO to select it, while `IMP_commandTank_Menu_KillSelf_Firearm` simultaneously closes the menu PCO and returns control to the Commander Camera.

---

## 4. RTS Resource Economy (`0..999`), Resource Nodes & Affordability Locks

### 4.1 Global Resource Bank (`Objects/Empires/Imperial/resources/`)
- **HP-Register Bank:** Faction funds (`0..999`) are stored in `IMP_resourcePointStatus_Object` (`1..10 HP` decoding hundreds `000..900` via `addArmorEffect 1..10 IMP_e_RP000Status..RP900Status` + paired `resourcePointStatusHUD` display).
- **Income & Exact Cost Deduction:**
  - `IMP_commandTank_pityResourcesSD` provides slow baseline passive income; built Refineries stream higher income over a **`radius 9999` `SupplyDepot`** bus.
  - **Self-Terminating Exact Deduction (`IMP_transportAircraftRPDeduct_Object`):** Spawns a `25 HP` PCO carrying a `radius 9999` `SupplyDepot` that applies `-25 HP/s` to `IMP_resourcePointStatus_Object` **and** `-25 HP/s` to *itself* — guaranteeing an exact `-25` deduction before it dies automatically after 1 second.
- **Dynamic Affordability Gates (`resourcePointStatus/100/SDs/Objects.con`):**
  - When faction resources fall into a lower bracket (e.g., `< 200`), `IMP_RP101StatusKillAllOthers_SD` (`radius 9999`) drains `-101 HP` from `IMP_*RestrictBuilding_Object` gates (`aircraftFactory`, `vehicleFactory`, `heavyTank`, `bomber`, `arty`, `antiAir`, etc.) so the Commander cannot drop anything unaffordable.

### 4.2 Resource Node Enforcement (`emp_mapResource`)
- Map resource nodes (`emp_mapResource_Object`, `1000 HP`, `e_resource` glow) carry `emp_mapResource_SD` (`radius 5`, `+1000 HP` to `IMP_refinery_Spawner_Object` / `NF_refinery_Spawner_Object`).
- Dropping a Refinery anywhere *outside* a `5 m` resource node fails to activate; once a Refinery is placed on a node, `emp_mapResource_Disable_SD` (`radius 10`, `-1 HP`) locks the node from duplicate builds.

---

## 5. Constructible Buildings, Research Tech Tree, Waypoints & Endgame

### 5.1 Engineer-Constructed Buildings (`commandTank/build/`)
All 9 RTS structures (`refinery`, `spawnBunker`, `supplyBunker`, `vehicleFactory`, `aircraftFactory`, `radar`, `repairPad`, `rocketTurret`, `shellTurret`) use a **2-stage `constructing/` → `building/` pipeline**:
- **Anti-Overlap Placement Guard:** Existing buildings, props, and vehicles emit `buildingProximity_SpawnerPrevention_SD` / `turretBuildingProximity_SpawnerPrevention_SD` to reject overlapping drops.
- **Engineer Wrench Completion (`IMP_refinery_constructing`):**
  ```con
  ObjectTemplate.hitpoints 60
  ObjectTemplate.maxhitpoints 110
  ObjectTemplate.addArmorEffect 110 IMP_e_refinery_constructing_built 0/0/0
  ObjectTemplate.addArmorEffect 109 IMP_e_constructWrench 0/10/0
  ```
  The scaffold spawns at `60/110 HP` with a floating wrench icon (`109 HP`). Repairing it to `110 HP` triggers `IMP_e_refinery_constructing_built` → `IMP_refinery_Spawner`, replacing the scaffold with the full `980 HP` operational `IMP_refinerySilo`.

### 5.2 Tech-Tree Prerequisite Graph (`build/_techTree/`) & Research Tree (`commandTank/research/`)
- **Live Building Dependency Graph (`build/_techTree/Objects.con`):**
  - Building a prerequisite structure (`radar`, `repairPad`, `refinery`) pulses a `radius 9999` `SupplyDepot` (`IMP_checkTechTreeRestrict_radarBuilt_SD`, `-1 HP` on `IMP_techTreeRestrict_radar_Object`) that dynamically switches downstream factory menus (`aircraftFactory`, `vehicleFactory`) from `deactive` to `active`. Destroying the prerequisite building re-enables the restriction lock.
- **Research Tree (`commandTank/research/`):** `11` unlockable technologies across 3 branches (`bomber`/`transport`; `lightTank`/`mediumTank`/`heavyTank`/`artillery`/`antiAir`; `lvl2Weap`/`lvl3Weap`/`laserWeap`/`plasmaWeap`). Enforces **one active research at a time** via `IMP_commandTankResearchMenu_isResearching_Object` (mutual-exclusion lock) paired with `researching_Object` (`11/12 HP`, `holdObject 1`) and a live `progressBar` PCO.

### 5.3 Dynamic Runtime Minimap Icon Toggling (Radar Spotting System)
Verified in `Imperial/vehicles/land/APC/Objects.con` + `build/radar/building/Objects.con`:
- Every vehicle mounts a hidden `holdObject 1` sensor PCO (`IMP_apcVehicle_radarDetection_Object`, `10/20 HP`, blank minimap icon `minimap_icon_none_16x16.tga`).
- When an enemy **Radar Building** (`980 HP`) detects the vehicle, it heals `radarDetection_Object` to **`20 HP`** → `addArmorEffect 20` spawns a `holdObject 1` child beacon PCO (`IMP_apcVehicle_radarDetection2_Object`) carrying the visible **`Minimap/IMP_minimap_icon_apc_16x16.tga`** icon.
- While revealed, a `radius 5` decay depot (`-2.5 HP/s`) drains `radarDetection_Object` back toward `10 HP`; when the Radar is destroyed or out of range, `10 HP` triggers `DetectKill_SD` (`-30 HP` on `radarDetection2_Object`), **turning the vehicle's minimap icon back off at runtime**.

### 5.4 3D Commander Waypoints, Spawn Bunkers & Command-Tank Endgame
- **Waypoint Orders (`commandTank/command/`):** `Attack`, `Defend`, `Fortify`, `Move`, `Airstrike`, and `Clear` spawn `2 HP` waypoint PCOs with custom minimap icons (`IMP_minimap_icon_attack_16x16.tga`) and tall looping `SpriteParticle` beacons (`size 4`, `lodDistance 300`).
- **Dynamic Forward Spawn Bunkers (`build/spawnBunker/`):** Tracks active spawn-bunker slots (`IMP_e_1spawnBunkerSelectee_Object` / `2spawnBunkerSelectee_Object`), freeing the slot via `IMP_e_spawnBunkerDies_SD` (`+2 HP`) when a bunker is destroyed.
- **Endgame Chain-Destruction (`IMP_e_commandTank_EndOfGame_EB`):** Destroying the faction's `800 HP` `IMP_commandTank` spawns `IMP_e_commandTank_EndOfGame_Object` (`radius 9999` `SupplyDepot`), gradually draining and destroying every friendly building, engineer wall, and scout disguise across the entire map.
