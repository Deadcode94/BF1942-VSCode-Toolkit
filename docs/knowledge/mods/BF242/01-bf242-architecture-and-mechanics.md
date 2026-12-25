# BF242 (ApacheThunder) — Architecture & Technical Mechanics

> **Provenance:** **`[RFA]`** *(unpacked dev workspace)* — Empirically extracted from ApacheThunder's unpacked mod dev tree; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Source:** Unpacked `BF242` mod workspace (`ApacheDevDump/BF242`, by ApacheThunder) — a full conversion of **Battlefield 2** weapons, vehicles, squads, radar networks, and Commander systems natively inside **Battlefield 1942 (Refractor 1)** (`2,456` `.con` files, `1,871` `.rs` files, `10` levels, `88` files in `bf1942/Game/`).
> **Cross-references:** [Vanilla Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Multiplayer & Networking](../../vanilla-bf1942/10-networking-and-multiplayer.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md)

---

## 1. Mod Scope, Ballistics & 7-Kit Class System

- **Content Inventory:** `21` modern aircraft/helicopters/UAVs (`F-35B`, `AV8`, `A10`, `EF2000`, `F-15C`, `SU-37`, `AH64`, `UH-60`, `Mi28`, `Z10`, `ka25`, `UAV`, `SupplyUAV`), `21` land vehicles (`M1A1`, `T90`, `tnk_type98`, `Lav25`, `BTR80`, `M6_Linebacker`, `aav_Tunguska`, `Forklift`, `Jep_Paratrooper`, `UralTanker`, `UAVTrailer_US`/`MEC`/`China`), `3` naval vessels (`Nimitz`, `US_Wasp`, `Lcvp`), `62` hand weapons/gadgets, `30` stationary weapons/radars, `11` weapon-pickup `Armory` crates, `214` effects, and `10` levels (`Strike_at_Karkand`, `Sharqi_Peninsula`, `Dalian_Plant`, `Daqing_Oilfields`, `Daqing_Oilfields_Day1`, `Highway_Tampa`, `BF242_Night_Ops`, `BF242_Market_Garden`, `Kursk`, `Wake`).
- **Modular Ballistic Damage System (`bf1942/Game/BMod_Damage.con`):** Replaces vanilla damage tables with `64` caliber-specific `damage_system/*.con` tables (`120mmSABOT`, `125mmHEAT`, `105mm_AP`, `25mm_HEDP`, `30mmAPI`, `556x45mm`, `762x39mm`, `127x99Sniper`, `Bomb_BunkerBuster`, `Bomb_Cluster`, `Homing`, `Claymore`, `Rocket_AMRAAM`, `Rocket_Exocet`, `SupplyCrateBase`, etc.).
- **7 Selectable Kits Per Team (`BF242_Night_Ops/Init.con`):** Demonstrates that Refractor 1 supports **all 7 BF2 classes** (`game.setKit 1 0` through `game.setKit 1 6`: `Assault`, `Support`, `AT`, `Medic`, `Engineer`, `Sniper`, `SpecOps`), extending beyond vanilla's 5-kit setup.
- **Headless RFA Compilation:** Built with `bf1942_r +makeArchive <folder> 1 1` batch scripts (`objects.cmd`, `game.cmd`, `StandardMesh.cmd`, `Texture.cmd`, etc.).

---

## 2. BF2 Commander System (`UAVTrailer_US`, `UAV`, `SupplyUAV`, `SupplyDrops`)

ApacheThunder recreates BF2's Commander mode (UAV recon, Supply Drop, Vehicle Drop, Artillery) using pure Refractor 1 primitives:

### 2.1 Commander Trailer (`US_CommandVehicle`)
- Stationary `PlayerControlObject` (`4,500 HP`, `sonarPos 1`, `artPos 1`, `cullRadiusScale 5`, `material 54`) wired for bot usage (`AI/Objects.con` + `AI/weapons.con`: `USCVArtWeapon`, `UAVLaunchAI`, `UAVSupplyLaunchAI`).
- **Sky-Spawning Remote Drones via `FireArms`:**
  - `USCV_UAVLaunch` (`projectileTemplate US_UAV`) and `USCV_SupplyUAVLaunch` (`projectileTemplate US_RemoteCamera`) spawn playable aircraft PCOs directly at **`projectilePosition 0/100/5`** (100 m above the trailer!), `velocity 200`, `disableWhenFired 1`, `reloadtime 30`, `numOfMag -1`.
- **Barrage Artillery (`USCVArtilleryCannon` + `CallArtillary`):**
  - Dual-barrel offset (`addFireArmsPosition 1.15/0/0 0.65/0/0` & `-1.3/0/0 -0.4/0/0`), `magSize 8`, `setMinDev 2.8` scatter, `USCVHowitzerProjectile` (`radius 18`, `ForceOnExplosion 24`, `createNotInGrid 1`), paired with `CallArtillary` / `AltCallArtillary` (`BinocularsProjectile` / `BinocularsProjectile2`).

### 2.2 Flyable Recon UAV (`US_UAV`) & Supply Drop UAV (`US_RemoteCamera`)
- Both drones use **`destroyOnExit 1`**, `CameraDelayTime 5.0`, `CameraDelayDistance 90.0`, and `setSoldierExitLocation 0/0/0 0/0/0`, returning the operator cleanly to the trailer on exit while destroying the UAV.
- `US_UAV` carries `sonarPos 1` and `UAVArtProjectile` (`damageType 3`, `TTL 240`, `hasCollisionPhysics 0`) for spotting.
- `US_RemoteCamera` (`SupplyUAV`) carries downward `RCZoomRotator` (`0/-10.5/0`, rotated `0/90/0`) plus `US_SupplyDropMarker` and `US_VehicleDropMarker`.
- **Parachuted Supply Crate (`objects/common/SupplyDrops/`):**
  - Drops `US_SupplyChute` (`AnimatedBundle SupplyDropParachute` with `animations/BF2Parachute_M1.ske` + `setAnimationState OpenSupplyParachute`) → `US_SupplyCrateSpawner` (`holdObject 1`, `timeToLive 120`, `DamageWhenLost 25`).
  - `US_Supplycrate` (`3,000 kg` mobile PCO, `drag 5`, `hpLostWhileUpSideDown 0`) rides on `CrateDummyEngine` + 4 invisible `Spring` skids (`c_PGFDummyGrip`, `strength 15`, `damping 5`) and carries **both** `US_SoldierSupplyDepot` and `US_VehicleRepairSupplyDepot`.

---

## 3. Portable Squad Gadgets & Engineer-Activated Depot

### 3.1 Smoke-Flare Orbital Vehicle Drop (`objects/handweapons/Squad_VehicleDrop/`)
- `US_SmokeGrenade_VehicleDrop` / `MEC_SmokeGrenade_VehicleDrop` / `CHI_SmokeGrenade_VehicleDrop` (`itemIndex 6`, `magSize 1`, `numOfMag 2`, `reloadtime 15`, color-coded Blue/Red/Yellow smoke grenades) throw `USSquadVehicleDropPRJ` (`TTL 30`, `9,999 HP`, `e_SmokeGrenade_BLUE`).
- The smoke grenade projectile mounts **`US_VehicleChuteSpawner` at `ObjectTemplate.setPosition 0/170/7`** — spawning a parachuted vehicle **170 m directly above the smoke flare** so it drifts down onto the squad's chosen landing zone.

### 3.2 Throwable Mobile Paratrooper Spawn Beacon (`objects/handweapons/US_SpawnDeploy/` & `MEC_SpawnDeploy/`)
- `HandFireArms US_SpawnDeploy1` (`itemIndex 6`, `velocityDependentOnHeat 1` chargeable throw) throws `US_SpawnNadeProjectile` (`TTL 60`, `9,999 HP`, `e_SmokeGrenade_BLUE`) carrying `US_ParatrooperSpawnObject` (`100 HP`, `setMinimapIcon` blank).
- `US_ParatrooperSpawnObject` mounts **3 sky-high `SpawnPoint`s** (`US_ParaTrooperSpawn_1..3` at `8/50/10`, `-5/51/7`, `9/49/-6` — ~50 m altitude!) with **`setSpawnAsParaTroper 1`** and global spawn group `98` (`bf1942/Game/GlobalSpawnGroups.con`), letting teammates parachute onto the beacon. *(Note: `US_SpawnDeploy1` is enclosed in a `beginrem`/`endrem` experimental block in this dump, while the `SpawnPoint`s are active.)*

### 3.3 Engineer Repair-to-Activate Ammo Depot (`objects/Stationary_Weapons/US_HSADepot/`)
A unique **build-by-repairing** pattern using `hitpoints < maxhitpoints` + `addArmorEffect <maxHP>`:

```con
ObjectTemplate.create PlayerControlObject USVehicleAmmoPointObject
ObjectTemplate.hitpoints 5
ObjectTemplate.maxhitpoints 10
ObjectTemplate.criticalDamage 0
ObjectTemplate.hpLostWhileCriticalDamage 0
ObjectTemplate.addArmorEffect 10 E_USSupplyCreator 0/0/0

ObjectTemplate.create EffectBundle E_USSupplyCreator
ObjectTemplate.addTemplate USSupplyDepotBundles
ObjectTemplate.timeToLive CRD_NONE/30/0/0
```

- The depot spawns at **half health (`5/10 HP`)**. When an Engineer repairs it to **`10/10 HP`**, `addArmorEffect 10` fires `E_USSupplyCreator` (`TTL 30 s`), temporarily activating `US-SupplyDepot` (`radius 6`, infantry ammo) + `US-VehicleSupplyDepot` (vehicle ammo).

### 3.4 Throwable Team Ammo Bag, Soldier-Triggered Claymore & Weapon Armories
- **Throwable Ammo Bag (`objects/handweapons/Ammokit/`):** `AlliesAmmobagProjectile` (`TTL 40 s`, `mass 300`, `hasArmor 1`, `hitPoints 60` shootable, `DetonateOnWaterCollision 1`) directly attaches `AlliesAmmobag_SupplyDepot` (`radius 3`, `team 2`, refills `AmmoType 1..4`) onto a `Projectile`.
- **Tripwire Claymore (`objects/handweapons/usmin_claymore/`):** Spawns `Claymore2` PCO (`360 HP`, `criticalDamage 360`, `hpLostWhileCriticalDamage 1` = 6-minute self-despawn, `explosionRadius 3.6`, `explosionMaterial 855`). Every `BFSoldier` (`USSoldier`, `SEALSoldier`, `MECSoldier`, `ChinaSoldier`) mounts `Claymore2TripwireDepot` (`SupplyDepot`, `radius 3.4`, `team 0`, `addVehicleType Claymore2 -1 -320 0`), detonating nearby claymores on footstep approach (the direct precursor to `BFHeroes`'s team-filtered `TroopTrap`).
- **Pickup Weapon Armories (`objects/Buildings/Armory/`):** `11` faction-specific cases (`US_Armory_M82`, `US_Armory_SA80`, `US_Armory_SLStinger`, `MEC_Armory_RG6`, `CHN_Armory_VSS`, etc.) — static `Bundle` props wrapping an `ObjectSpawner` (`MinSpawnDelay 120`, `MaxSpawnDelay 160`) that spawns specialist pickup kits (`US_Squad_Kit1`, etc.).

---

## 4. `c_ETRocket` Homing Missiles, Terrain-Following Seekers & Cluster Bombs

### 4.1 Rocket-Propelled Proximity-Fused AA Missiles (`Rocket_AMRAAM`, `Rocket_Aim9`, `Rocket_AA10`, `StingerMissile`)
- `AMRAAMRocket` combines:
  - **`c_ETRocket` propulsion:** `AMRAAM_Engine` (`torque 60.0`, `differential 40.0`, `acceleration 0/0/100000`, `gravityModifier 0`, `TTL 60`).
  - **Air-burst proximity fuse:** `ProximityFusePrimer 0.2`, `explodeNearEnemyDistance 8`, `radius 16`, `ForceOnExplosion 20`.
  - **Stabilizing cruciform wings:** `AMRAAM_Wing` (`0/0/-1.5`, `wingLift 0.1`) + `AMRAAMH_Wing` (rotated `0/0/90`, `wingLift 0.05`).
  - **Physical spring seeker (`DCX_Homies_Seeker` at `0/0/-2`):** 4 splayed `Spring` feelers (`DCX_Homies_SpringL/R/U/D` using `Weapon/Homing/missile_tri`, `strength 5`, `damping 2`, mounted at `(±1, 0, -5)` / `(0, ±1, -5)` rotated `±15°`) colliding with both **`c_CGLandscape`** and **`c_CGProjectiles`**!
- **Gen-2 Terrain-Following Seeker (`HomiesGen2`):** Simplifies the 4-spring seeker (`DCX_HomiesGen2_Seeker`) with `createInvisible 1`, `c_CGLandscape`-only collision, and dedicated `DCX_Homies_WingVertical`/`Horizontal` stabilizers so low-flying missiles deflect over hills instead of crashing into terrain.

### 4.2 Cluster Bomb (`Bomb_CBU87`) & Retarded Bomb (`Snakeye_Bomb`)
- `CBU87DummyPrj` (`TTL 1.0 s`, `mass 280`, cruciform fins) bursts mid-air via `endEffectTemplate e_CBU87Emission` (3 `Em_CBU87Shell` emitters rotated `60°`/`-60°`/`180°` throwing `destroyed 1` physics casing halves `CBU87shell_m1`) + `e_CBU87Emission2` (`Em_CBU87Bomb` submunition shower) paired with `CBU87Prj` (`radius 18`, `ForceOnExplosion 50`).
- `Snakeye_Bomb` and `Bomb_mk83` apply `YModOnExplosion` for vertical blast-wave shaping.

---

## 5. Multi-Tier Active/Passive Radar Network (`sonars_radars` & `aav_Tunguska`)

`objects/Stationary_Weapons/sonars_radars/Objects.con` defines **7 specialized `SonarObject` templates** differentiating air radar (`enableRadarMode 1`), surface radar, and passive radar-warning/anti-radar detection (**`scanForEnemySonars c_True`**):

| Template | `detectionRadius` | `enableRadarMode` | `scanForEnemySonars` | Notes |
|---|---|---|---|---|
| `RadarTowerAirDef` | `900 m` | `1` | — | Stationary air-defense radar |
| `RadarTowerRadarFacility` | `1500 m` | `1` | — | Long-range base radar facility |
| `JetAirRadar_pre` | `1000 m` | `1` | `c_True` | Fighter air-to-air + RWR detection |
| `JetSurfaceRadar_pre` | `700 m` | — | `c_True` | Mounted forward-offset `0/50/50` |
| `PTBoatSurfaceRadar` / `HeloSurfaceRadar` | `700 m` | — | `c_True` | Naval/helo surface search |
| `ShipSurfaceRadar` | `1500 m` | — | `c_True` | Capital ship radar (`Nimitz`/`US_Wasp`) |
| `JetASWRadar` | `1000 m` | — | `c_True` | Anti-submarine warfare radar |

- `aav_Tunguska` integrates both `SonarObject` (`enableRadarMode 1`) and proximity-fused AA missiles (`ProximityFusePrimer` + `explodeNearEnemyDistance`).

---

## 6. Night-Vision Level Pipeline & Notable Vehicle Engineering

- **Full-Map Green Night-Vision Rendering (`bf1942/levels/BF242_Night_Ops/Init.con`):**
  - Achieves a green NVG visual environment strictly via Refractor 1 lighting/fog globals: `renderer.globalAmbientColor 0/0.02/0`, `renderer.ambientColor 0/0.525/0`, `renderer.diffuseColor 0/0.5/0`, `renderer.specularColor 0/0.25/0`, `renderer.fogColorVec 0/0.156863/0` (`fogStart 25`, `fogEnd 200`), `shaderManager.setDefaultShaderSolidColor 0.1/0.2/0.1`, `TreeRenderer.billboardlightscale 0.1`, `Game.setViewDistance 100`, paired with `SEAL_*_Nvg` kits and stacked `textureManager.alternativePath` overrides.
- **`F-35B` VTOL Propulsion:** Main `F35BEngine` (`c_ETPlane`, `torque 32`, `acceleration 0/0/2000`) + dual reverse-throttle `F35BVTOLEngine1/2` (`torque 16`, `acceleration 0/0/-2000`) + animated wheel hatches (`LandingGear`).
- **`ka25` Co-Axial Kamov Helicopter:** `KA25_HoverEngine1` (`c_ETPlane`, `torque 12`, `differential 3.5`) paired with counter-oriented dummy rotors (`rotation 0/90/0`, `setAutomaticReset 0`).
- **Working `Forklift` & Mobile Resupply Fleet:** `20,000 kg` counterbalanced `c_ETCar` with articulated `Forklift_Fork_M1` mast; mobile `SupplyDepot`s embedded in `UH-60`, `ka25`, `H-6`, `BTR60`, `BTR80`, `Lav25`, `M2A3`, `UralTanker`, and `USJEP_HMMWV`.
- **`Nimitz` Supercarrier & `US_Wasp`:** `Nimitz` triggers `12` spatially distributed `addArmorEffect 100 e_waterBoatSinkEf` plumes across its hull (`-23..0`, `2..15`, `-125..85`) when critically damaged; `US_Wasp` composes modular static `us_wasp_exterior_m1` + `us_wasp_interior_m1` + `us_wasp_tower_m1` meshes.
