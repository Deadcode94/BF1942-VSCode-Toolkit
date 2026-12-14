# BF242 (ApacheThunder) — Architecture & Technical Mechanics

> **Source:** Unpacked `BF242` mod workspace (`ApacheDevDump/BF242`, by ApacheThunder) — a recreation of **Battlefield 2** vehicles, weapons, and Commander systems natively inside the **Battlefield 1942 (Refractor 1)** engine (`2,456` `.con` files, `1,871` `.rs` files, `10` levels).
> **Cross-references:** [Vanilla Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Multiplayer & Networking](../../vanilla-bf1942/10-networking-and-multiplayer.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md)

---

## 1. Mod Scope & Build Architecture

- **Content Inventory:** `21` modern aircraft/helicopters/UAVs (`F-35B`, `AV8`, `A10`, `EF2000`, `F-15C`, `SU-37`, `AH64`, `UH-60`, `Mi28`, `Z10`, `ka25`, `UAV`, `SupplyUAV`), `21` land vehicles (`M1A1`, `T90`, `tnk_type98`, `Lav25`, `BTR80`, `Forklift`, `UAVTrailer_US`/`MEC`/`China`), `62` hand weapons (`AK47GP25`, `C4`, `AT4`, `Ammokit`, etc.), `30` stationary weapons (`CIWS_Phalanx`, `CallArtillary`, `2a65_Dummy`, `M777_Dummy`), `214` effect bundles, and `10` BF2-themed levels (`Strike_at_Karkand`, `Sharqi_Peninsula`, `Dalian_Plant`, `Daqing_Oilfields`, `Highway_Tampa`, `BF242_Night_Ops`, `BF242_Market_Garden`, `Kursk`, `Wake`).
- **Headless RFA Compilation:** Built with `bf1942_r +makeArchive <folder> 1 1` batch scripts (`objects.cmd`, `game.cmd`, `StandardMesh.cmd`, `Texture.cmd`, etc.) rather than GUI packers.

---

## 2. BF2 Commander System in Refractor 1 (`UAVTrailer_US`, `UAV`, `SupplyUAV`, `SupplyDrops`)

ApacheThunder recreates BF2's Commander mode (UAV recon, Supply Drop, Vehicle Drop, Artillery) using only stock Refractor 1 primitives:

### 2.1 Commander Trailer (`US_CommandVehicle`)
- Stationary `PlayerControlObject` (`4,500 HP`, `sonarPos 1`, `cullRadiusScale 5`, `material 54`) with full bot support (`AI/Objects.con` + `AI/weapons.con`: `USCVArtWeapon`, `UAVLaunchAI`, `UAVSupplyLaunchAI`).
- **Sky-Spawning Remote Drones via `FireArms`:**
  - `USCV_UAVLaunch` (`projectileTemplate US_UAV`) and `USCV_SupplyUAVLaunch` (`projectileTemplate US_RemoteCamera`) spawn playable aircraft PCOs directly at **`projectilePosition 0/100/5`** (100 m above the trailer!), `velocity 200`, `disableWhenFired 1`, `reloadtime 30`, `numOfMag -1`.
- **Barrage Artillery (`USCVArtilleryCannon` + `CallArtillary`):**
  - Dual-barrel offset (`addFireArmsPosition 1.15/0/0 0.65/0/0` & `-1.3/0/0 -0.4/0/0`), `magSize 8`, `setMinDev 2.8` ballistic scatter, `USCVHowitzerProjectile` (`radius 18`, `ForceOnExplosion 24`, `createNotInGrid 1`).
  - Paired with `CallArtillary` / `AltCallArtillary` (`FireArms` firing `BinocularsProjectile` / `BinocularsProjectile2`, `fireInCameraDof 1`).

### 2.2 Flyable Recon UAV (`US_UAV`) & Supply Drop UAV (`US_RemoteCamera`)
- Both UAVs use **`destroyOnExit 1`**, `CameraDelayTime 5.0`, `CameraDelayDistance 90.0`, and `setSoldierExitLocation 0/0/0 0/0/0`, so exiting the remote camera cleanly returns the operator to the Commander Trailer while destroying the drone.
- `US_UAV` carries `sonarPos 1` and `UAVArtProjectile` (`damageType 3`, `TTL 240`, `hasCollisionPhysics 0`) to mark/spot targets from altitude.
- `US_RemoteCamera` (`SupplyUAV`) carries `RCZoomRotator` (downward camera at `0/-10.5/0`, rotated `0/90/0`) plus two `FireArms`:
  - `US_SupplyDropMarker` (`c_PIFire`, `reloadtime 40`, `velocity 1`, `addRootSpeed 0`) → drops `US_SupplyChute` (`AnimatedBundle SupplyDropParachute` using `animations/BF2Parachute_M1.ske` + `setAnimationState OpenSupplyParachute`) → spawns `US_SupplyCrateSpawner` (`holdObject 1`, `timeToLive 120`, `DamageWhenLost 25`).
  - `US_VehicleDropMarker` → aerial vehicle paradrop.
- **Physics Supply Crate (`US_Supplycrate`):** `3,000 kg` mobile PCO (`drag 5`, `hpLostWhileUpSideDown 0`) riding on `CrateDummyEngine` + invisible `Spring` skids (`c_PGFDummyGrip`, `strength 15`, `damping 5`), carrying **both** `US_SoldierSupplyDepot` and `US_VehicleRepairSupplyDepot`.

---

## 3. Physical Terrain-Following Missile Seeker (`HomiesGen2`)

Found in `objects/vehicles/Weapons/HomiesGen2/Weapons.con` + `Physics.con`:

```con
ObjectTemplate.create Bundle DCX_HomiesGen2_Seeker
ObjectTemplate.addTemplate DCX_HomiesGen2_SpringU
ObjectTemplate.setPosition 0/1/0
ObjectTemplate.setRotation 0/-15/0
ObjectTemplate.addTemplate DCX_HomiesGen2_SpringD
ObjectTemplate.setPosition 0/-1/0
ObjectTemplate.setRotation 0/15/179.99
ObjectTemplate.addTemplate DCX_HomiesGen2_SpringR
ObjectTemplate.setPosition 1/0/0
ObjectTemplate.setRotation -15/0/90
ObjectTemplate.addTemplate DCX_HomiesGen2_SpringL
ObjectTemplate.setPosition -1/0/0
ObjectTemplate.setRotation 15/0/-90
```

- **Mechanism:** Four invisible `Spring` feelers (`Grip c_PGFDummyGrip`, `strength 5`, `damping 2`, `createInvisible 1`, **`addToCollisionGroup c_CGLandscape`**) are splayed outward at `±15°` in all four cardinal axes around the missile nose, stabilized by `DCX_Homies_WingVertical` and `DCX_Homies_WingHorizontal` (`setWingLift 0.1`).
- **Effect:** Because the springs only collide with `c_CGLandscape`, approaching a hill or ground ridge compresses the lower/side spring and physically pitches the cruise missile up and over terrain without triggering premature terrain impact detonation.

---

## 4. Notable Vehicle & Weapon Implementations

- **`F-35B` VTOL Propulsion (`objects/vehicles/air/F-35B/Physics.con`):** Pairs main forward `F35BEngine` (`c_ETPlane`, `torque 32`, `acceleration 0/0/2000`) with dual reverse-throttle VTOL engines (`F35BVTOLEngine1` & `F35BVTOLEngine2`, `torque 16`, **`acceleration 0/0/-2000`**) alongside animated wheel hatches and landing gear (`LandingGear`).
- **Working `Forklift` (`objects/vehicles/land/Forklift/`):** `20,000 kg` counterbalanced `c_ETCar` (`torque 5.5`, `differential 2`, `2` gears, front `c_PGFRollGrip` springs) with articulated `Forklift_Fork_M1` mast/fork turret (`ForkliftTurretInfo`).
- **Underslung Grenade Launcher (`AK47GP25`) & C4 (`C4`):** Uses dedicated `HandFireArms` (`itemIndex 4`, `setScopeIcon "Crosshairs/gp30_sight.tga"`, `useScope 1`, `zoomFov 0.75`, `velocity 80`, custom `ATAmmoBar` fill) and `ExpPack`-based C4 (`magSize 4`, `velocity 7`).
- **`Airstrike` Marker (`objects/vehicles/Weapons/Airstrike/`):** Zero-gravity invisible `Projectile` (`TTL 3`, `radius 0`, `material 997`, `endEffectTemplate e_Airstrike`) used as a visual/FX target designator.
