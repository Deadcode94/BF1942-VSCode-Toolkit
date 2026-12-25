# Blueprint 03 — Vehicles & Emplacements

> **Covers:** Items **`#09`–`#13`** of [FOUNDATION_BLUEPRINTS_TODO.md](../../FOUNDATION_BLUEPRINTS_TODO.md)
> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted directly from vanilla `Mods/bf1942/Archives/Objects.rfa` (`Willy`, `Sherman`, `Mustang`, `B17`, `LCVP`, `Fletcher`, `Flak_38`, `Coaxial_Browning`), cross-checked against `BF1942_r.exe` type matrices via [bf42_doc.py](../../../Scripts/tools/bf42_doc.py) and validated with [bf42_tool.py](../../../Scripts/tools/bf42_tool.py).
> **Companion References:** [01-mod-setup-overrides-and-debug-loop.md](./01-mod-setup-overrides-and-debug-loop.md) · [02-objects-and-archetypes.md](../vanilla-bf1942/02-objects-and-archetypes.md) · [10-networking-and-multiplayer.md](../vanilla-bf1942/10-networking-and-multiplayer.md) · [11-engine-limits-and-debugging.md](../vanilla-bf1942/11-engine-limits-and-debugging.md)

---

## Asset Contract: Text (`.con`) vs. Binary Assets

Every vehicle archetype below splits cleanly into a **5-file standard folder** (`Objects/MyMod/<VehicleName>/`: `Geometries.con`, `Objects.con`, `Physics.con`, `Weapons.con`, `Network.con`), all auto-discovered by `Objects*.rfa`:

| Deliverable | Pure Text (`.con`)? | Binary Requirement / Notes |
| :--- | :---: | :--- |
| Clone / re-tune any land, air, sea, or static vehicle | **Yes** | Reuse vanilla `.sm`/`.rs` meshes, `.ssc` engine/gun sounds, and HUD icons (`Vehicle/Icon_*.tga`). |
| Custom drivetrain, suspension, wings, buoyancy, turrets, multi-crew & mobile spawns | **Yes** | Authored entirely in `Objects.con`, `Physics.con`, `Weapons.con`, and `Network.con`. |
| Brand-new 3D hull, turret, wheels, or wreck meshes | No | Requires `.sm` (with `Col0`/`Col1` collision & directional armor material IDs) + `.rs` + mipmapped `.dds`. |
| Deformable tank treads | No | Requires track `.ske` bone rig + UV-scrolling `.rs` shader (`setAnimatedTextureSpeed`). |
| Custom engine RPM / cannon audio | No | Requires PCM `.wav` tiers in `sound.rfa` + `.ssc` envelope script. |

---

## #09 — Clone or Build a Land Vehicle (Wheeled & Tracked)

### 9.1 Core `PlayerControlObject` Root, Armor, Wreck LOD & Crew Hooks

Every drivable land vehicle starts with a root `PlayerControlObject` (`Objects.con`) carrying armor, damage effects, HUD icons, exit point, and a 3-state `LodObject` (`Complex` working hull, `Simple` far LOD, `Wreck` destroyed hull):

```con
rem *** Objects/MyMod/MyJeep/Objects.con ***
ObjectTemplate.create PlayerControlObject MyJeep
ObjectTemplate.setNetworkableInfo MyJeepBodyInfo
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.cullRadiusScale 5
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasDynamicShadow 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.hasArmor 1
ObjectTemplate.mass 2500
ObjectTemplate.drag 1.5
rem Lower center of mass (Y < 0) to prevent high-speed rollovers:
ObjectTemplate.centerOfMassOffset 0/-0.35/0
ObjectTemplate.speedMod 1

rem *** Armor, Critical Burn & Wreck Destruction ***
ObjectTemplate.hitpoints 50
ObjectTemplate.maxhitpoints 50
ObjectTemplate.material 45
ObjectTemplate.criticalDamage 6
ObjectTemplate.hpLostWhileCriticalDamage 2
ObjectTemplate.hpLostWhileUpSideDown 5
ObjectTemplate.damageFromWater 1
ObjectTemplate.hpLostWhileDamageFromWater 5
ObjectTemplate.explosionRadius 8
ObjectTemplate.explosionDamage 5
ObjectTemplate.explosionForceMod 20
ObjectTemplate.addArmorEffect 30 e_WillyDamage 0/1.7/0
ObjectTemplate.addArmorEffect 6 e_WillyFire 0/0.5/0.8
ObjectTemplate.addArmorEffect 0 e_scrapmetal_willy 0/0/0
ObjectTemplate.addArmorEffect 0 e_ExplGas 0/1.2/0
ObjectTemplate.addArmorEffect -1 WaterWaterExplosion 0/0/0

rem *** Visual/Physics LOD Root & HUD ***
ObjectTemplate.addTemplate lodMyJeep
ObjectTemplate.setSoldierExitLocation -1.5/0/-0.8 0/0/0
ObjectTemplate.hasRestrictedExit 1
ObjectTemplate.GUIIndex 26
ObjectTemplate.setVehicleIcon "Vehicle/Icon_willy.tga"
ObjectTemplate.setVehicleIconPos 40/79
ObjectTemplate.setPrimaryAmmoBar ABNone
ObjectTemplate.setCrossHairType CHTNone
ObjectTemplate.setVehicleCategory VCLand
ObjectTemplate.setVehicleType VTScoutCar
ObjectTemplate.setToolTipType TTScoutCar
ObjectTemplate.setMinimapIcon "Minimap/minimap_icon_common_16x16.tga"
ObjectTemplate.aiTemplate Willy

ObjectTemplate.create LodObject lodMyJeep
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MyJeepComplex
ObjectTemplate.addTemplate WillySimple
ObjectTemplate.addTemplate WillyWreck
ObjectTemplate.lodselector WillyLodSelector

ObjectTemplate.create Bundle MyJeepComplex
ObjectTemplate.geometry Willy_Hull_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MyJeepCamera
ObjectTemplate.setPosition -0.35/0.85/-0.3
ObjectTemplate.addTemplate MyJeepSeat
ObjectTemplate.setPosition -0.35/0.35/-0.3
ObjectTemplate.addTemplate MyJeepEntry
ObjectTemplate.setPosition 0/0/0.5
ObjectTemplate.addTemplate MyJeepEngine
ObjectTemplate.setPosition 0/0.4/0.2

ObjectTemplate.create EntryPoint MyJeepEntry
ObjectTemplate.setEntryRadius 2.3

ObjectTemplate.create SeatObject MyJeepSeat
ObjectTemplate.seatFlags c_SeatShowFullBodySoldier
ObjectTemplate.seatFlags c_SeatIsOutside

ObjectTemplate.create Camera MyJeepCamera
ObjectTemplate.setMinRotation -110/-40/0
ObjectTemplate.setMaxRotation 110/10/0
ObjectTemplate.setPivotPosition 0/0.25/0.3
ObjectTemplate.setMaxSpeed 90/90/0
ObjectTemplate.setAcceleration 5000/5000/0
ObjectTemplate.setInputToYaw c_PIMouseLookX
ObjectTemplate.setInputToPitch c_PIMouseLookY
```

### 9.2 Wheeled Drivetrain (`c_ETCar`, Steering `RotationalBundle` + `Spring` Wheels)

In `Physics.con`, mount steering front wheels inside yaw `RotationalBundle`s (`c_PIYaw`) under the `c_ETCar` `Engine`, and mount rear drive wheels directly under the `Engine`:

```con
rem *** Objects/MyMod/MyJeep/Physics.con ***
ObjectTemplate.create Engine MyJeepEngine
ObjectTemplate.setNetworkableInfo MyJeepEngineInfo
ObjectTemplate.setAttachToListener 1
ObjectTemplate.loadSoundScript ../../Vehicles/Land/Willy/Sounds/WillyEngine.ssc
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MyJeepFrontWheelR
ObjectTemplate.setPosition 0.6/0.11/1.0
ObjectTemplate.addTemplate MyJeepFrontWheelL
ObjectTemplate.setPosition -0.6/0.11/1.0
ObjectTemplate.addTemplate MyJeepBackSpringR
ObjectTemplate.setPosition 0.6/-0.472/-1.21
ObjectTemplate.addTemplate MyJeepBackSpringL
ObjectTemplate.setPosition -0.6/-0.472/-1.21
ObjectTemplate.setMinRotation 0/0/-5000
ObjectTemplate.setMaxRotation 0/0/5000
ObjectTemplate.setMaxSpeed 0/0/55000
ObjectTemplate.setAcceleration 0/0/55000
ObjectTemplate.setInputToRoll c_PIThrottle
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setEngineType c_ETCar
ObjectTemplate.setTorque 10.5
ObjectTemplate.setDifferential 7
ObjectTemplate.setNumberOfGears 5
ObjectTemplate.setGearUp 0.95
ObjectTemplate.setGearDown 0.40

rem *** Front Steering Pivot + Spring (use c_PGFEngineGrip instead of c_PGFRollGrip for AWD/4WD!) ***
ObjectTemplate.create RotationalBundle MyJeepFrontWheelR
ObjectTemplate.setNetworkableInfo MyJeepSteeringInfo
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MyJeepFrontSpringR
ObjectTemplate.setPosition 0/-0.599/0
ObjectTemplate.setMinRotation -30/0/0
ObjectTemplate.setMaxRotation 30/0/0
ObjectTemplate.setMaxSpeed 200/0/0
ObjectTemplate.setAcceleration 200/0/0
ObjectTemplate.setInputToYaw c_PIYaw
ObjectTemplate.setAutomaticReset 1

ObjectTemplate.create RotationalBundle MyJeepFrontWheelL
ObjectTemplate.setNetworkableInfo MyJeepSteeringInfo
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MyJeepFrontSpringL
ObjectTemplate.setPosition 0/-0.599/0
ObjectTemplate.setMinRotation -30/0/0
ObjectTemplate.setMaxRotation 30/0/0
ObjectTemplate.setMaxSpeed 200/0/0
ObjectTemplate.setAcceleration 200/0/0
ObjectTemplate.setInputToYaw c_PIYaw
ObjectTemplate.setAutomaticReset 1

ObjectTemplate.create Spring MyJeepFrontSpringR
ObjectTemplate.setNetworkableInfo SpringInfo
ObjectTemplate.geometry Willy_WheelR_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.Grip c_PGFRollGrip
ObjectTemplate.setStrength 25
ObjectTemplate.setDamping 5

ObjectTemplate.create Spring MyJeepFrontSpringL
ObjectTemplate.setNetworkableInfo SpringInfo
ObjectTemplate.geometry Willy_WheelL_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.Grip c_PGFRollGrip
ObjectTemplate.setStrength 25
ObjectTemplate.setDamping 5

ObjectTemplate.create Spring MyJeepBackSpringR
ObjectTemplate.setNetworkableInfo SpringInfo
ObjectTemplate.geometry Willy_WheelR_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.Grip c_PGFEngineGrip
ObjectTemplate.setStrength 25
ObjectTemplate.setDamping 5

ObjectTemplate.create Spring MyJeepBackSpringL
ObjectTemplate.setNetworkableInfo SpringInfo
ObjectTemplate.geometry Willy_WheelL_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.Grip c_PGFEngineGrip
ObjectTemplate.setStrength 25
ObjectTemplate.setDamping 5
```

### 9.3 Tracked Drivetrain (`c_ETTank`) & the `>4` Tread-Wheel Crash Rule

Tracked vehicles (`Sherman`, `PanzerIV`, `Tiger`) swap steering pivots for differential track steering (`setInputToYaw c_PIYaw` + `setInputToRoll c_PIThrottle` directly on the `Engine`):

```con
ObjectTemplate.create Engine MyTankEngine
ObjectTemplate.setNetworkableInfo MyTankEngineInfo
ObjectTemplate.setAttachToListener 1
ObjectTemplate.loadSoundScript ../../Vehicles/Land/Sherman/Sounds/ShermanEngine.ssc
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.setMinRotation -1/0/-1
ObjectTemplate.setMaxRotation 1/0/1
ObjectTemplate.setMaxSpeed 4/0/10
ObjectTemplate.setAcceleration 4/0/10
ObjectTemplate.setInputToYaw c_PIYaw
ObjectTemplate.setInputToRoll c_PIThrottle
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setEngineType c_ETTank
ObjectTemplate.setTorque 4.0
ObjectTemplate.setDifferential 4.0
ObjectTemplate.setNumberOfGears 5
ObjectTemplate.setGearUp 0.95
ObjectTemplate.setGearDown 0.45
ObjectTemplate.setGearChangeTime 0.05

rem Driving corner wheel (MAX 4 networked springs per tank!)
ObjectTemplate.create Spring MyTankDriveWheelL
ObjectTemplate.setNetworkableInfo SpringInfo
ObjectTemplate.geometry Sherman_whe3L_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.Grip c_PGFEngineGrip
ObjectTemplate.setStrength 24
ObjectTemplate.setDamping 12

rem Cosmetic middle roadwheel (NO setNetworkableInfo, zero strength/damping)
ObjectTemplate.create Spring MyTankDummyWheelL
ObjectTemplate.geometry Sherman_whe3L_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.Grip c_PGFEngineDummyGrip
ObjectTemplate.setStrength 0
ObjectTemplate.setDamping 0
```

> **CRITICAL Engine Crash Rule (`>4` Active Tread Wheels Without `PreCache.con`):**
> Never attach `setNetworkableInfo SpringInfo` to more than **4 corner driving `Spring` wheels** (FL/FR/BL/BR) on a dynamically spawned tank unless the tank is explicitly pre-cached in `PreCache.con` — extra networked tread springs trigger a runtime crash on dynamic spawn (empirically proven in `Empires` MP testing; see [11-engine-limits-and-debugging.md §2.8](../vanilla-bf1942/11-engine-limits-and-debugging.md#28-4-activenetworked-tank-tread-spring-wheels-without-precachecon)). Leave intermediate roadwheels as non-networked `c_PGFEngineDummyGrip` springs (`setStrength 0`, `setDamping 0`).

---

## #10 — Vehicle Turret, Mounted Weapon & Multi-Crew Seats

### 10.1 Two-Axis Turret + Primary Cannon + Coaxial MG (`c_PIAltFire`)

Nest a **pitch `RotationalBundle`** inside a **yaw `RotationalBundle`** so the barrel elevates relative to the rotating turret (`ShermanTower` → `ShermanGunBase` pattern):

```con
rem *** Yaw Turret (360-degree traverse via c_PIMouseLookX) ***
ObjectTemplate.create RotationalBundle MyTankTurret
ObjectTemplate.setNetworkableInfo MyTankTurretInfo
ObjectTemplate.setAttachToListener 1
ObjectTemplate.geometry Sherman_Tow_M1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MyTankGunBase
ObjectTemplate.setPosition 0/0.3/0.8
ObjectTemplate.setMaxSpeed 35/0/0
ObjectTemplate.setAcceleration 1000/0/0
ObjectTemplate.setInputToYaw c_PIMouseLookX

rem *** Pitch Mantlet (elevation limits via c_PIMouseLookY) ***
ObjectTemplate.create RotationalBundle MyTankGunBase
ObjectTemplate.setNetworkableInfo MyTankGunInfo
ObjectTemplate.setAttachToListener 1
ObjectTemplate.addTemplate MyTankCannon
ObjectTemplate.addTemplate MyTankCoaxMG
ObjectTemplate.setPosition 0.35/0/-0.9
ObjectTemplate.addTemplate MyTankCamera
ObjectTemplate.setPosition -0.3/0/0.06
ObjectTemplate.setMinRotation 0/-20/0
ObjectTemplate.setMaxRotation 0/8/0
ObjectTemplate.setMaxSpeed 0/20/0
ObjectTemplate.setAcceleration 0/1000/0
ObjectTemplate.setInputToPitch c_PIMouseLookY

rem *** Primary Cannon (LMB / c_PIFire default) ***
ObjectTemplate.create FireArms MyTankCannon
ObjectTemplate.setNetworkableInfo TankFireArmInfo
ObjectTemplate.geometry Sherman_Canon1_M1
ObjectTemplate.loadSoundScript ../../Vehicles/Land/Sherman/Sounds/ShermanCannon.ssc
ObjectTemplate.projectileTemplate ShermanProjectile
ObjectTemplate.projectilePosition 0/0/0
ObjectTemplate.magSize 30
ObjectTemplate.numOfMag 1
ObjectTemplate.velocity 100
ObjectTemplate.autoReload 1
ObjectTemplate.reloadtime 0.35
ObjectTemplate.roundOfFire 0.35
ObjectTemplate.fireingForce 110
ObjectTemplate.recoilSpeed 10
ObjectTemplate.recoilSize 3
ObjectTemplate.addTemplate e_MuzzPanz
ObjectTemplate.setPosition 0/0/0.5
ObjectTemplate.setRotation -179.999/0/0

rem *** Coaxial MG (RMB / c_PIAltFire with heat bar) ***
ObjectTemplate.create FireArms MyTankCoaxMG
ObjectTemplate.setNetworkableInfo Coaxial_Browning_Info
ObjectTemplate.projectileTemplate Browning_Projectile
ObjectTemplate.setTracerTemplate Tracer_Projectile CRD_NONE/2/0/0
ObjectTemplate.projectilePosition 0/0/0.2
ObjectTemplate.magSize 400
ObjectTemplate.numOfMag 1
ObjectTemplate.magType 0
ObjectTemplate.reloadtime 0.1
ObjectTemplate.roundOfFire 12
ObjectTemplate.autoReload 1
ObjectTemplate.velocity 1000
ObjectTemplate.setFireDev 1.9 0.26 0.05
ObjectTemplate.setMinDev 0.75
ObjectTemplate.fireInCameraDof 1
ObjectTemplate.heatAddWhenFire 0.05
ObjectTemplate.coolDownPerSec 0.3
ObjectTemplate.timeDelayOnOverHeat 2
ObjectTemplate.setInputFire c_PIAltFire
```

### 10.2 Alternating Multi-Barrel / Bomb-Bay Firing (`setAsynchronyFire`)

To alternate shots sequentially across multiple muzzle offsets (e.g., twin AA barrels, rocket pods, or bomber bays, verified in `B17BombRack`):
```con
ObjectTemplate.setAsynchronyFire 1
ObjectTemplate.addFireArmsPosition -1.0/-0.1/0 0/0/0
ObjectTemplate.addFireArmsPosition 1.0/0.1/0 0/0/0
```
Leaving `setAsynchronyFire` at `0` (default) fires **all** `addFireArmsPosition` offsets simultaneously on every shot (e.g., `MustangGuns` converging wing MGs or shotgun pellets).

### 10.3 Multi-Crew Seats (`PlayerControlObject` + `addPcoPosId`) & `Network.con`

Every additional crew slot (co-driver, top gunner, tail gunner) is a **child `PlayerControlObject`** mounted inside the root vehicle's `Complex` bundle:
- **`ObjectTemplate.addPcoPosId <0..N>`** maps keyboard seat switching (`1` = `0`, `2` = `1`, `3` = `2`, ...).
- Always give the vehicle its own dedicated **`Network.con`** — sharing one `NetworkableInfo` across multiple independently rotating turrets or sibling PCOs causes MP jitter/desync:

```con
rem *** Objects/MyMod/MyJeep/Network.con ***
NetworkableInfo.createNewInfo MyJeepBodyInfo
NetworkableInfo.setPredictionMode PMLinear

NetworkableInfo.createNewInfo MyJeepEngineInfo
NetworkableInfo.setPredictionMode PMLinear

NetworkableInfo.createNewInfo MyJeepSteeringInfo
NetworkableInfo.setPredictionMode PMLinear

NetworkableInfo.createNewInfo MyTankTurretInfo
NetworkableInfo.setPredictionMode PMLinear

NetworkableInfo.createNewInfo MyTankGunInfo
NetworkableInfo.setPredictionMode PMLinear
```

---

## #11 — Clone or Build an Aircraft (`c_ETPlane`, `Wing` & `LandingGear`)

An aircraft PCO combines a **`c_ETPlane` `Engine`**, **aerodynamic `Wing` surfaces** (lift wings, vertical stabilizer, elevator, rudder, ailerons), retractable **`LandingGear`**, and forward MGs / bombs (`Mustang` pattern):

```con
rem *** Propeller Engine (c_ETPlane) ***
ObjectTemplate.create Engine MyPlaneEngine
ObjectTemplate.setNetworkableInfo MyPlaneEngineInfo
ObjectTemplate.loadSoundScript ../../Vehicles/Air/Mustang/Sounds/MustangEngine.ssc
ObjectTemplate.setMinRotation -0.3/0/-3000
ObjectTemplate.setMaxRotation 0.3/0/5000
ObjectTemplate.setMaxSpeed 1000/0/500
ObjectTemplate.setAcceleration 500/0/1000
ObjectTemplate.setInputToRoll c_PIThrottle
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setEngineType c_ETPlane
ObjectTemplate.setTorque 15
ObjectTemplate.setDifferential 5
ObjectTemplate.setGearUp 0.7
ObjectTemplate.setGearDown 0.3
ObjectTemplate.setNoPropellerEffectAtSpeed 70

rem *** Main Lift Wing / Auto-Regulated Flap (pair Left/Right symmetrically on X) ***
ObjectTemplate.create Wing MyPlaneWingL
ObjectTemplate.setNetworkableInfo MyPlaneWingInfo
ObjectTemplate.setMinRotation 0/-2/0
ObjectTemplate.setMaxRotation 0/2/0
ObjectTemplate.setMaxSpeed 0/30/0
ObjectTemplate.setAcceleration 0/120/0
ObjectTemplate.setPitchOffset 0.5
ObjectTemplate.setPositionOffset -1.86/-0.003/-0.15
ObjectTemplate.setFlapLift 3
ObjectTemplate.setRegulateToLift 4.91
ObjectTemplate.setWingToRegulatorRatio 1

rem *** Tail Stabilizer & Control Surfaces ***
ObjectTemplate.create Wing MyPlaneBodyStabilizer
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setPositionOffset 0/0/-0.6
ObjectTemplate.setWingLift 2
ObjectTemplate.setFlapLift 0

ObjectTemplate.create Wing MyPlaneRudder
ObjectTemplate.setNetworkableInfo MyPlaneWingInfo
ObjectTemplate.setMinRotation 0/-15/0
ObjectTemplate.setMaxRotation 0/15/0
ObjectTemplate.setMaxSpeed 0/60/0
ObjectTemplate.setAcceleration 0/60/0
ObjectTemplate.setInputToPitch c_PIYaw
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setPositionOffset 0/-0.5/0
ObjectTemplate.setWingLift 1.5
ObjectTemplate.setFlapLift 1.5

ObjectTemplate.create Wing MyPlaneElevator
ObjectTemplate.setNetworkableInfo MyPlaneWingInfo
ObjectTemplate.setMinRotation 0/-10/0
ObjectTemplate.setMaxRotation 0/20/0
ObjectTemplate.setMaxSpeed 0/60/0
ObjectTemplate.setAcceleration 0/-60/0
ObjectTemplate.setInputToPitch c_PIPitch
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setWingLift 1.5
ObjectTemplate.setFlapLift 1.5

rem *** Retractable LandingGear (auto-deploys below 25 m AGL) ***
ObjectTemplate.create LandingGear MyPlaneGearL
ObjectTemplate.loadSoundScript ../../Vehicles/Air/Common/Sounds/LandingGear.ssc
ObjectTemplate.geometry Mustang_FrontGear_L_M1
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.addTemplate MustangWheel3
ObjectTemplate.setPosition -0.011/-1.31/-0.129
ObjectTemplate.setMinRotation 0/-2/0
ObjectTemplate.setMaxRotation 0/0/94
ObjectTemplate.setMaxSpeed 0/5/32
ObjectTemplate.setAcceleration 0/-5/85
ObjectTemplate.setGearDownHeight 25

rem *** Converging Twin Wing MGs + Secondary Bomb Bay (c_PIAltFire) ***
ObjectTemplate.create FireArms MyPlaneGuns
ObjectTemplate.setNetworkableInfo PlaneFireArmInfo
ObjectTemplate.loadSoundScript ../../Vehicles/Air/Mustang/Sounds/Mustangfire.ssc
ObjectTemplate.projectileTemplate MustangProjectile
ObjectTemplate.projectilePosition 0/0/2
ObjectTemplate.setTracerTemplate Tracer_Projectile CRD_NONE/3/0/0
ObjectTemplate.magSize 900
ObjectTemplate.numOfMag 1
ObjectTemplate.velocity 400
ObjectTemplate.roundOfFire 12
ObjectTemplate.addFireArmsPosition 2.2/-0.01/1.8 -1.3/0/0
ObjectTemplate.addFireArmsPosition -2.2/-0.01/1.8 1.3/0/0
ObjectTemplate.AmmoType 10

ObjectTemplate.create FireArms MyPlaneBombs
ObjectTemplate.setNetworkableInfo PlaneFireArmInfo
ObjectTemplate.projectileTemplate FighterBomb
ObjectTemplate.projectilePosition 0/-0.45/0
ObjectTemplate.magSize 15
ObjectTemplate.numOfMag 1
ObjectTemplate.autoReload 1
ObjectTemplate.velocity 0
ObjectTemplate.roundOfFire 0.2
ObjectTemplate.setInputFire c_PIAltFire
ObjectTemplate.AmmoType 9
```

**Aircraft Flight Balance Rules:**
- **Roll control:** Mount Left/Right aileron `Wing`s at `±X` with `setInputToPitch c_PIRoll` and **opposite** `setAcceleration` signs so rolling right pushes one wing up and the other down.
- **Stall & cruise stability:** `setRegulateToLift 4.91` (`≈ 0.5 × g` per wing pair) self-trims level flight; keep root PCO `drag` low (`~0.1`–`0.25`) and `mass` balanced against `c_ETPlane` `setTorque` (`15` for fighters, `25`–`40` for heavy bombers).

---

## #12 — Clone or Build a Ship, Boat or Amphibious Craft

### 12.1 Buoyancy (`FloatingBundle`), Marine Engine (`c_ETShip`) & Rudder (`Wing`)

A watercraft replaces wheels with **4+ symmetric `FloatingBundle` buoyancy points** (bow-L/R, stern-L/R), a **`c_ETShip` `Engine`**, and paired stern/aft rudder `Wing`s (`LCVP` pattern):

```con
rem *** Marine Propeller Engine (c_ETShip) ***
ObjectTemplate.create Engine MyBoatEngine
ObjectTemplate.setNetworkableInfo MyBoatEngineInfo
ObjectTemplate.loadSoundScript ../../Vehicles/Sea/LCVP/Sounds/Lcvp_Engine_Water.ssc
ObjectTemplate.setMinRotation 0/0/-4000
ObjectTemplate.setMaxRotation 0/0/5000
ObjectTemplate.setMaxSpeed 0/0/5000
ObjectTemplate.setAcceleration 0/0/5000
ObjectTemplate.setInputToRoll c_PIThrottle
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setEngineType c_ETShip
ObjectTemplate.setTorque 5
ObjectTemplate.setDifferential 2.2
ObjectTemplate.setNoPropellerEffectAtSpeed 120

rem *** Paired Rudder Wings (mount stern & bow with opposite acceleration signs for tight turn rate) ***
ObjectTemplate.create Wing MyBoatRudderStern
ObjectTemplate.setMinRotation 0/-9/0
ObjectTemplate.setMaxRotation 0/9/0
ObjectTemplate.setMaxSpeed 0/18/0
ObjectTemplate.setAcceleration 0/-36/0
ObjectTemplate.setInputToPitch c_PIYaw
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setPositionOffset 0/0/0
ObjectTemplate.setWingLift 0
ObjectTemplate.setFlapLift 2

ObjectTemplate.create Wing MyBoatRudderBow
ObjectTemplate.setMinRotation 0/-9/0
ObjectTemplate.setMaxRotation 0/9/0
ObjectTemplate.setMaxSpeed 0/18/0
ObjectTemplate.setAcceleration 0/36/0
ObjectTemplate.setInputToPitch c_PIYaw
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setPositionOffset 0/0/0
ObjectTemplate.setWingLift 0
ObjectTemplate.setFlapLift 2

rem *** Buoyancy Floaters (mount 4+ corners on hull; adjust sinkInToLandAfterDeathSpeed on wreck/hull) ***
ObjectTemplate.create FloatingBundle MyBoatFloaterBow
ObjectTemplate.setHullHeight 2.8
ObjectTemplate.setFloatMaxLift 6
ObjectTemplate.setFloatMinLift 6

ObjectTemplate.create FloatingBundle MyBoatFloaterStern
ObjectTemplate.setHullHeight 2.8
ObjectTemplate.setFloatMaxLift 6
ObjectTemplate.setFloatMinLift 6
```

- **Amphibious Craft:** Mount both `FloatingBundle` corners **and** `c_ETCar` `Spring` wheels (plus a `c_ETShip` engine for water thrust) on the same PCO, and keep `ObjectTemplate.damageFromWater 0`!

### 12.2 Mobile Ship `SpawnPoint` & Deck `ObjectSpawner` (`Fletcher` Pattern)

Mount `SpawnPoint`s and `ObjectSpawner`s directly inside a ship's working LOD so destroying the ship disables spawns automatically:

```con
ObjectTemplate.create SpawnPoint MyShipSpawnPoint
ObjectTemplate.setSpawnRotation 0/0/0
ObjectTemplate.setSpawnPositionOffset 0/0/0
ObjectTemplate.setSpawnPreventionDelay 0
ObjectTemplate.setSpawnId 0
rem CRITICAL: Global mobile spawn groups use IDs 64..83 (bf1942/Game/GlobalSpawnGroups.con)
rem so they never collide with per-map control point spawn groups (1..63)!
ObjectTemplate.setGroup 81
ObjectTemplate.setAIEnterOnSpawn 1
ObjectTemplate.setSpawnAsParaTroper 0

ObjectTemplate.create ObjectSpawner MyShipBoatSpawner
ObjectTemplate.setObjectTemplate 1 Lcvp
ObjectTemplate.setObjectTemplate 2 Lcvp
ObjectTemplate.holdObject 1
ObjectTemplate.minSpawnDelay 20
ObjectTemplate.maxSpawnDelay 20
ObjectTemplate.TimeToLive 30
ObjectTemplate.Distance 20
```

---

## #13 — Create a Stationary Emplacement (`Flak38` / `DefGun` Pattern)

A stationary gun or AA emplacement is simply a **`PlayerControlObject` WITHOUT `hasMobilePhysics 1`** (so it stays bolted to terrain/bunkers) with a static base mesh, `EntryPoint`, yaw carriage `RotationalBundle`, pitch gun cradle `RotationalBundle`, `SeatObject`, `Camera`, and `FireArms`:

```con
rem *** Stationary Emplacement Root (NO hasMobilePhysics 1) ***
ObjectTemplate.create PlayerControlObject MyFlakGun
ObjectTemplate.setNetworkableInfo MyFlakBodyInfo
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.hasArmor 1
ObjectTemplate.hitpoints 100
ObjectTemplate.maxhitpoints 100
ObjectTemplate.material 45
ObjectTemplate.criticalDamage 12
ObjectTemplate.hpLostWhileCriticalDamage 1.5
ObjectTemplate.timeToLiveAfterDeath 0
ObjectTemplate.addArmorEffect 35 e_AA-GunDamage 0/0.3/0
ObjectTemplate.addArmorEffect 0 e_ScrapAAFlak38 0/1.2/0
ObjectTemplate.addArmorEffect 0 e_ExplGas 0/1.2/0
ObjectTemplate.addTemplate MyFlakEntry
ObjectTemplate.addTemplate MyFlakCarriage
ObjectTemplate.addTemplate flak38_base
ObjectTemplate.setSoldierExitLocation -2/0.5/0 0/0/0
ObjectTemplate.GUIIndex 19
ObjectTemplate.setVehicleIcon "Vehicle/Icon_flak38.tga"
ObjectTemplate.setVehicleIconPos 45/76
ObjectTemplate.setNumberOfWeaponIcons 1
ObjectTemplate.setPrimaryAmmoIcon "Ammo/Icon_cannon.tga"
ObjectTemplate.setPrimaryAmmoBar ABIconOnly
ObjectTemplate.setCrossHairType CHTNone
ObjectTemplate.setVehicleCategory VCLand
ObjectTemplate.setVehicleType VTAAGun
ObjectTemplate.setToolTipType TTAAGun
ObjectTemplate.setMinimapIcon "Minimap/minimap_icon_stationary_16x16.tga"
ObjectTemplate.aiTemplate Flak38

ObjectTemplate.create EntryPoint MyFlakEntry
ObjectTemplate.setEntryRadius 3.2

rem *** Yaw Carriage (add gun shield geometry here so shield rotates with gunner) ***
ObjectTemplate.create RotationalBundle MyFlakCarriage
ObjectTemplate.setNetworkableInfo MyFlakCarriageInfo
ObjectTemplate.setAttachToListener 1
ObjectTemplate.loadSoundScript ../../Vehicles/Land/Flak_38/Sounds/flak38Carriage.ssc
ObjectTemplate.geometry flak38_lavett_m1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.addTemplate MyFlakElevation
ObjectTemplate.setPosition 0/0.9/0.37
ObjectTemplate.addTemplate Flak38_Seat
ObjectTemplate.setPosition 0.57/0.6/-0.43
ObjectTemplate.setMaxSpeed 100/0/0
ObjectTemplate.setAcceleration 1000/0/0
ObjectTemplate.setInputToYaw c_PIMouseLookX

rem *** Pitch Gun Cradle (elevation limits -5 deg down to +85 deg up for AA) ***
ObjectTemplate.create RotationalBundle MyFlakElevation
ObjectTemplate.setNetworkableInfo MyFlakGunInfo
ObjectTemplate.addTemplate flak38_gun_fire
ObjectTemplate.addTemplate flak38_Camera
ObjectTemplate.setPosition 0/0.3/-0.6
ObjectTemplate.setMinRotation 0/-85/0
ObjectTemplate.setMaxRotation 0/5/0
ObjectTemplate.setMaxSpeed 0/80/0
ObjectTemplate.setAcceleration 0/1000/0
ObjectTemplate.setInputToPitch c_PIMouseLookY
```

- **Wreck vs. Instant Respawn:** Set `timeToLiveAfterDeath 0` (as in vanilla `flak38` / `AA_Allies`) when explosions toss debris and an `ObjectSpawner` respawns the gun, **or** wrap the working carriage + a destroyed wreck mesh inside a 2-state `LodObject` when you want a persistent ruined gun emplacement.
- **Gun Shield Protection:** Give the rotating carriage or elevation `RotationalBundle` `ObjectTemplate.hasCollisionPhysics 1` with a `.sm` `Col0` mesh bearing armor material (`45`/`50`) so bullets hit the shield instead of the seated gunner.
