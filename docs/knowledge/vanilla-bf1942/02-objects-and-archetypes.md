# Vanilla Battlefield 1942 — Gameplay Archetypes & Template Mechanics

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted from stock `Mods/bf1942/Archives/Objects.rfa` and cross-checked against retail `BF1942.exe` template/type matrices (`data/mdt-docs.json`).

Dissection of real vanilla blueprints directly from `Mods/bf1942/Archives/Objects.rfa`. Establishes the exact baseline mechanics for vehicles, weapons, soldiers, kits, support objects, effects, LODs, and networking before comparing expansions and community mods.

---

## 1. Land Vehicles

### Wheeled Car (`Willy` — Jeep)
- **Drivetrain (`c_ETCar`):** `Engine` (`WillyEngine`) receives throttle on the **roll axis** (`setInputToRoll c_PIThrottle`) with `setTorque 10.5`, `setDifferential 7`, `setNumberOfGears 5`, `setGearUp 0.95`, `setGearDown 0.4`, `setAutomaticReset 1`.
- **Front vs Rear Wheel Split:**
  - **Front wheels:** Mounted inside `RotationalBundle` steering hubs (`WillyFrontWheelR/L`, driven by `c_PIYaw`), holding `Spring` children with **`Grip c_PGFRollGrip`** (free-rolling, steered) and suspension `setStrength 25`, `setDamping 5`.
  - **Rear wheels:** Attached directly to `WillyEngine` as `Spring`s (`WillyBackSpringR/L`) with **`Grip c_PGFEngineGrip`** (engine-driven traction).
- **All 4 Vanilla `Spring` `Grip` Modes (`Objects.rfa` census):**
  | Grip Enum | Count | Behavior |
  | --- | ---: | --- |
  | `c_PGFEngineDummyGrip` | 68 | Visual/bone-driving wheel (`strength 0`, `damping 0`) — spins with engine without adding suspension load |
  | `c_PGFEngineGrip` | 43 | Engine-driven traction wheel (car drive wheels, tank load-bearing road wheels) |
  | `c_PGFRollGripWhenOccupied` | 39 | Free-rolling when a player is aboard, **auto-brakes when empty** (aircraft gear wheels, halftracks) |
  | `c_PGFRollGrip` | 16 | Always free-rolling (car steered front wheels) |

### Tracked Tank (`Sherman`)
- **Differential Steering (`c_ETTank`):** Unlike cars, tank steering happens directly inside `Engine` (`ShermanEngine`) using **both** `setInputToYaw c_PIYaw` and `setInputToRoll c_PIThrottle` (`setTorque 4.0`, `setDifferential 4.0`, `setNumberOfGears 5`, `setGearChangeTime 0.05`).
- **Deformable Tracks (`AnimatedBundle` + `useAsBone`):**
  - `ShermanTrackL/R` are `AnimatedBundle`s with a track skeleton (`createSkeleton animations/shermanTrackL.ske`) and UV scrolling (`setAnimatedTextureSpeed -0.006/0`).
  - Road wheel `Spring`s attach inside the track using **`useAsBone`** + **`setBoneOriginOffset`** so each wheel's vertical suspension travel dynamically bends the track mesh.
  - **Performance/stability trick:** Out of 6 road wheels per side, only 2 use real load-bearing `c_PGFEngineGrip` springs; the other 4 use **`c_PGFEngineDummyGrip`** (`strength 0`, `damping 0`) so physics stays stable while every wheel visually bounces and deforms the track.
- **Turret & Weapons:** Nested `RotationalBundle`s (yaw turret → pitch barrel) carrying a `FireArms` main cannon + coaxial MG (`Stationary_Weapons/coaxial_browning`).

### Hybrid Vehicles (`Hanomag` Halftrack & `LCVP` Landing Craft)
- **Halftracks (`Hanomag`):** Under the hood, halftracks use **`c_ETTank`** (differential yaw+roll engine) with rear `AnimatedBundle` tracks (`hanomagTrackL/R`, mixing `c_PGFEngineDummyGrip` and `c_PGFEngineGrip` road wheels) combined with steered front wheels.
- **Self-Propelled Rocket (`KatyushaRocket` — `c_ETRocket`):** Uses `Engine` with **`c_ETRocket`** (`setTorque 50.0`, `setDifferential 30.0`, `setNoPropellerEffectAtSpeed 1000`) plus a stabilizing `Wing` (`setWingLift 0.1`, `setFlapLift 0`).
- **Landing Craft Drop Ramp (`LCVP`):** The player-controlled bow ramp is simply a `RotationalBundle` (`Lcvp_Ramp`, `setInputToPitch c_PIPitch`, `loadSoundScript Sounds/Lcvp_Ramp.ssc`) mounted on a `c_ETShip` hull with `FloatingBundle` (`setHullHeight 2.8`), 1 gunner PCO, and 4 passenger PCOs (`LcvpPassangerPCO3..6`).

---

## 2. Aircraft (`Spitfire`, `B17`, `AichiVal-T`)

- **Propulsion (`c_ETPlane`):** `Engine` (`SpitfireEngine`) uses `setInputToRoll c_PIThrottle`, `setEngineType c_ETPlane`, `setTorque 15`. Propeller visual swap uses `LodObject` + `CompareSelector` (`addLodComparison 0.08`) to switch between static blades and blurred disc by RPM/state rather than distance.
- **Aerodynamics — Everything Is a `Wing`:**
  - **Main wings + ailerons (`SpitfireRudderFrontLeft/Right`):** `setInputToPitch c_PIRoll`, `setWingLift 2.4`, `setFlapLift 2.3`.
  - **Elevators (`SpitfireRudderBackLeft/Right`):** `setInputToPitch c_PIPitch`, `setWingLift 0.5`, `setFlapLift 0.7`, `rememberExcessInput 1`.
  - **Rudder (`SpitfireRudderBackVertical`):** `setInputToPitch c_PIYaw`, `setWingLift 1.5`, `setFlapLift 1.5`.
  - **Keel / directional stability (`SpitfireBodyWingVertical`):** Fixed vertical fin (`setWingLift 2`, `setFlapLift 0`) that stops yaw drift.
  - **Airbrakes (`SpitfireAirbreakLeft/Right`):** Zero static lift, `setFlapLift 2`.
- **Retractable `LandingGear`:** `LandingGear` (`SpitfireLandingGearL/R`) automatically extends/retracts based on altitude and throttle (`setGearDownHeight 25`, `setGearDownEngineInput 0.55`, `setGearUpEngineInput 0.8`) and carries wheel `Spring`s (`c_PGFRollGripWhenOccupied`).
- **Multi-Seat Bombers (`B17`):** Child `PlayerControlObject`s provide independent dorsal/ventral gunner stations with their own `Camera`, `SeatObject`, `EntryPoint`, `RotationalBundle` turrets, and `FireArms`.
- **Torpedoes (`Objects/Vehicles/Common/Physics.con`):** Modeled as miniature boats using `Engine` (`c_ETTorpedo`, `setTorque 12.5`, `setNoPropellerEffectAtSpeed 120`) + `FloatingBundle` (`setHullHeight 4.3`, `setFloatMaxLift 5.9`, `setDragModifier 8000.0`) + stabilizing `Wing` (`setWingLift 0.2`).

---

## 3. Naval Vessels & Submarines (`Enterprise`, `Fletcher`, `Sub7C`, `Yamato`)

- **Propulsion & Steering (`c_ETShip`):** Ships and submarines both use **`c_ETShip`** (there is no separate submarine engine enum). Turning is driven by underwater `Wing` rudders (`setInputToPitch c_PIYaw`, `setWingLift 0`, `setFlapLift 1.5`).
- **Buoyancy (`FloatingBundle`):** Hull floatation uses `FloatingBundle` children (`setHullHeight`, `setFloatMaxLift`, `setFloatMinLift`, `setSinkingSpeedMod`).
- **Submarines (`Sub7C`):**
  - Root `PlayerControlObject` adds **`submarineData <oxygenUsage> <oxygenFill> <oxygenDmg> <periscopeMinDepth> <periscopeMaxDepth> <maxDepth> <maxDepthDmg>`** (e.g., `0.009 0.03 1.0 10 12.5 40 5`).
  - Pitching/diving uses front/rear `Wing` dive planes (`setInputToPitch c_PIPitch`, `setFlapLift 0.025`).
  - `SonarObject` (`Objects/Vehicles/Sea/Common/Objects.con`): `SubmarineSonar` (`detectionRadius 400.0`, `scanForEnemySonars c_True`) vs `DestroyerSonar`.
- **Mobile Base Mechanics (`Enterprise` Carrier):**
  - **Mobile `SpawnPoint`s:** Attached directly to the carrier with `setGroup 72` (driver), `73` (LCVP), `74` (aircraft) — referencing the global spawn groups reserved in `Game.rfa/GlobalSpawnGroups.con` (`64`–`83`).
  - **Deck `ObjectSpawner`s:** Spawns `corsair`, `SBD`, and `Lcvp` directly on the moving ship.
  - **Onboard `SupplyDepot`:** `EnterpriseAirplaneSupplyDepot` re-arms aircraft (`addAmmoType 10/9`) without healing (`setHealth 0 0 0`).
  - **Climbable Ladders / Nets (`Sea/Common`):** `SimpleObject` with `addToCollisionGroup c_CGLadders` and `addToCollisionGroup c_CGProjectiles`.
- **Multi-Barrel Turrets (`Yamato`):**
  - Single `FireArms` with multiple muzzle offsets via repeated **`addFireArmsPosition <x/y/z> <rot>`** (`YamatoMediumCannon`).
  - Or **`FireArmsBundle`** (only used in `Yamato` in vanilla: `YamatoFatCannon`, `YamatoSmall1Cannon`, `YamatoSmall2Cannon`) grouping multiple `FireArms` barrels under one weapon slot.

---

## 4. Infantry, Kits, HandWeapons & Tools

### Soldier (`BFSoldier` — `BritishSoldier` + `CommonSoldierData.inc`)
- Shares hitboxes and camera heights via `include ../Common/CommonSoldierData.inc`:
  - **Skeleton Hitboxes (`setSkeletonCollisionBone <bone> <radius> <yOffset> <materialID>`):**
    - `Bip01_Head` → material **`40`** (headshot)
    - `Bip01_Spine2` → material **`41`** (torso)
    - `Forearm` / `Calf` / `Foot` → material **`42`** (limbs)
  - **Pose cameras:** `setPoseCameraPos` for `c_BfSoldierStanding` (`0/0.65/0`), `c_BfSoldierCrouching` (`0/0.12/0`), `c_BfSoldierLying` (`0/-0.7/0`).
- **1P vs 3P Body Splitting:** Children use `setIsFirstPersonPart 0` (3P body/hands/head) vs `1` (1P arms/hands), `setLodValue`, and **`setRandomGeometries 3`** on `BritSoldierComplexHead` (`bindToSkeletonPart Bip01_Spine3 3`) to randomize soldier faces (`BritSoldierComplexHead1..3`).
- Faction icons (`Minimap`, `ControlPoint`, `Ticket`, `TeamFlag`) and radio language (`setRadioLanguage "English"`, `game.addLanguageRunTimeDirectory English`) live on the `BFSoldier`.

### Kits (`Kit` & `KitPart` — `BritKit/Assault/Objects.con`)
- `KitPart` attaches helmets, backpacks, and hip packs onto soldier skeleton bones (`setBoneName backpack` / `A` / `HipPack`, `setCopyLinksCount 0`).
- `Kit` (`GB_Assault`) sets class type (`setType Assault`), HUD/kit icons, localized names (`RESPAWN_ASSAULT`), and adds both `KitPart`s and `HandFireArms` weapons via `addTemplate`.

### Weapons & Tools (`HandFireArms`)
- **Standard Firearm (`K98`):**
  - Slot (`itemIndex 3`), ammo (`AmmoType 1`, `magSize 5`, `numOfMag 5`, `reloadtime 1.6`, `roundOfFire 0.37`, `fireOnce 1`, `velocity 1000`, `fireInCameraDof 1`).
  - **Accuracy / Deviation Model:** `setMinDev`, `setDevMod <stand> <crouch> <prone>` (`1 0.7 0.5`), `setFireDev`, `setTurnDev`, `setSpeedDev`, `setMiscDev`.
  - **Recoil:** `setRecoilForceUp`, `setRecoilForceLeftRight`, `setHasRecoilForce 1`, `setGoBackOnRecoil 1`.
  - **1P/3P Animation Rig:** `createSkeleton animations/K98.ske` + `useSkeletonPartAsMain K98`.
- **Tools Are Also `HandFireArms`:**
  - `MedPack` (`itemIndex 5`, `magType 1`, `magSize 1800`, `ATIconAndHeatBar`) & `RepairPack` (`itemIndex 6`, `magType 1`, `magSize 3000`, `ATIconAndReloadBar`) — heat/charge-based `HandFireArms` with no projectile.
  - `ExpPack` (`itemIndex 4`, `velocity 6`, `fireDelay 0.4`, `hideDuringFireTime 0.2`, `cantSelectWhenNoAmmo 1`, `changeWeaponWhenNoAmmo 1`) — throws `ExpPackProjectile`, triggered by `Detonator`.
  - `Binoculars` (`itemIndex 5`, `magType 2`, `magSize -1`, `useScope 1`, `zoomFov 0.2`) — fires invisible artillery-spotting `BinocularsProjectile` / `BinocularsProjectile2`.

### Support & World Utility Templates
- **`SupplyDepot` (`AlliedAirplaneAmmo`):** `radius 20`, `team 2`, `setHealth <hp> <?> <?>`, `addAmmoType <ammoType> <mags> <rounds> <?>`, `workOnVehicles 1/0`, `workOnSoldiers 0/1`.
- **`Obstacle` (`stebarbwire_m1`):** Damaging barbed-wire barrier using `setHasCollisionPhysics 1`, `addToCollisionGroup c_CGProjectiles`, and an effect child (`e_Barbwire`).

---

## 5. Effects, LOD Selectors & Network Prediction

### Effect Tree (`e_ExplGas`)
- **`EffectBundle`** (`timeToLive CRD_NONE/3/0/0`, `loadSoundScript`) → attaches multiple **`Emitter`** children.
- **`Emitter`** (`template <Particle>`, `startAtCreation 1`, `lodDistance 900`, `delay`, `timeToLive`, `intensity`, `relativePositionIn*`, `positionalSpeedIn*`, `addEmitterSpeed`, `emitterSpeedScale`) → spawns **`SpriteParticle`** (2D billboard with `texture`, `numAnimationFrames`, `animationSpeed`, `destBlendMode BMOne`, `sizeOverTime`, `colorRGBAOverTime` 0–255) or **`Particle`** (3D mesh particle).

### All 4 `LodSelectorTemplate` Types
| Selector Type | Count | Selection Rule | Typical Use |
| --- | ---: | --- | --- |
| `DistCompareSelector2` | 49 | Distance + destroyed state (`hasDestroyedLod 1`, `addLodDistance`) | Main vehicle LOD (`Complex` → `Simple` → `Wreck`) |
| `DistanceSelector` | 46 | Pure camera distance thresholds | Static props, weapons, buildings |
| `DistCompareSelector` | 40 | Distance + state comparison (`addLodComparison 0.5`) | Cockpit 3P External vs 1P Internal swap |
| `CompareSelector` | 13 | Pure numeric state comparison (`addLodComparison 0.08`) | Aircraft static vs blurred propeller |

### `NetworkableInfo` Prediction Modes (Complete Vanilla Census)
Across all 449 `NetworkableInfo` statements in `Objects.rfa`, vanilla BF1942 uses **only 3 prediction modes**:
- **`PMLinear`** (198) — standard linear interpolation for vehicles, engines, turrets, steering, springs, kits, and hand weapons.
- **`PMNone`** (13) — no client-side motion prediction (stationary / discrete-state objects).
- **`PMUsePhysics`** (2) — physics-stepped prediction (rare; used only in special rigid-body cases).

---

## 6. Artillery Spotting & Indirect Fire (`Binoculars` + `CVMExternTrace`)

BF1942's iconic scout-to-artillery overhead camera link is wired in two halves:
1. **Scout Spotter (`Objects/HandWeapons/Binoculars/Objects.con`):**
   - `Binoculars` (`HandFireArms`, `useScope 1`, `zoomFov 0.2`) fires `BinocularsProjectile` (`networkableInfo SpyProjectileInfo`, `timeToLive CRD_NONE/120/0/0`, `hasCollisionPhysics 0`, `gravityModifier 0.0`, **`damageType 3`**).
   - `damageType 3` turns the projectile into a 120-second invisible target beacon in the world.
2. **Artillery / Naval Gunner (`Priest`, `Wespe`, `Sexton`, `DefGun`, `Fletcher`, `Yamato`, etc.):**
   - The gunner's `Camera` sets **`ObjectTemplate.CVMExternTrace 1`** (11 cameras in vanilla), allowing the gunner to toggle to the live external camera tracking the scout's `damageType 3` target beacon (and view shell impacts).
   - Indirect-fire cannons (`PriestCannon`, `DefgunGunBarrel`) pair moderate muzzle velocity (`100`–`125`), gravity-affected `Projectile`s (`radius 12`–`15`, `e_PanzShootTrail`), and `setVehicleType VTArtillery`.

---

## 7. Complete `AmmoType` Table & `Projectile` Archetypes

### Vanilla `AmmoType` ID Map (Resupply Channel Coupling)
`FireArms`/`HandFireArms` declare `ObjectTemplate.AmmoType <id>` and `SupplyDepot`s list matching `ObjectTemplate.addAmmoType <id> ...` lines so planes, infantry, tanks, and PT boats only resupply from compatible depots:

| `AmmoType` | Weapons / Consumers | Resupply Source |
| ---: | --- | --- |
| `0` | General vehicle/tank/ship cannons (default when omitted on ground/sea `FireArms`) | Standard ammo boxes / vehicle depots |
| `1` | Infantry firearms (16: `K98`, `M1Garand`, `Bar1918`, `Colt`, `MP40`, `Thompson`, `No4`, `DP`, etc.) | Infantry `SupplyDepot` / `AmmoBox` |
| `2` | Infantry thrown/placed explosives (4: `GrenadeAllies`, `GrenadeAxis`, `ExpPack`, `Landmine`) | Infantry `SupplyDepot` |
| `3` | Infantry AT launchers (2: `Bazooka`, `Panzershreck`) | Infantry `SupplyDepot` |
| `6` | Vehicle horns (3: `BlackMedalHorn`, `KettenkradHorn`, `LynxHorn` — horns are `FireArms`!) | N/A |
| `7` | Axis aircraft bombs (5: `AichiVal`, `BF109`, `Stuka`, `ZeroBombDummy`) | Axis/Allied airplane ammo pads |
| `8` | Axis aircraft MGs/cannons (6: `AichiVal`, `BF109`, `Stuka`, `Zero`, `MG42_Air`) | Airplane ammo pads |
| `9` | Allied aircraft bombs (8: `B17`, `SBD`, `Ilyushin`, `Corsair`/`Mustang`/`Spitfire`/`Yak9` dummies) | Airplane ammo pads / carriers |
| `10` | Allied aircraft MGs (14: `B17_MG*`, `Corsair`, `Mustang`, `Spitfire`, `SBD`, `Browning_Air`) | Airplane ammo pads / carriers |
| `14` | PT boat cannons (2: `Elco80_SideGunner`, `Type38_Oerlikon`) | Naval/PT depot |
| `15` | PT boat torpedoes & floating mines (3: `Elco80_Torpedos`, `Type38_Torpedos`, `FloatingMineLauncher`) | Naval/PT depot |

### Projectile Archetypes & `damageType` / Dual-Material Pattern
Every `Projectile` uses **`damageType`** plus up to **two material IDs** (`material` for direct body impact, `material2` for splash/end-effect blast resolved via `MaterialManager` when `useMMOnEndEffect 1`):

| `damageType` | Meaning | Vanilla Examples & Key Flags |
| --- | --- | --- |
| *(omitted / 0)* | Direct-hit bullet (no splash) | `K98` (`velocity 1000`), aircraft/tank MGs (`gravityModifier 0`) |
| `1` | Explosive / splash radius (29 projectiles) | **Arcing shells** (`Priest`, `Sherman`, `DefGun`: `hasCollisionEffect 1`, `radius 12–15`, `material` + `material2`). **Bouncing grenades** (`GrenadeAllies`: `dieAfterColl 0`, `timeToLive 3`, `hasOnTimeEffect 1`, `useMMOnEndEffect 1`, `material 70` / `material2 205`). **Remote C4** (`ExpPack`: `dieAfterColl 0`, `timeToLive 240`, `material 70` / `material2 204`, triggered by `Detonator` `itemIndex 11`). **Bombs** (`B17BombRack`: `velocity 0`, `setAsynchronyFire 1` alternating left/right `addFireArmsPosition`). |
| `3` | Artillery spotting beacon (1) | `BinocularsProjectile` (`timeToLive 120`, `hasCollisionPhysics 0`, `gravityModifier 0`, `SpyProjectileInfo`) |
| `4` | Proximity-fused explosive (4) | **AA flak airburst** (`Flak38_Projectile`, `AA_Allies_Projectile`, `Carrier_AA_Projectile`) and **anti-vehicle mines** (`LandmineProjectile`: `timeToLive 360`, `dieAfterColl 0`, `material 230` / `material2 232`) |

---

## 8. Vehicle Health, Critical Damage & Destruction Lifecycle

Standard `PlayerControlObject` lifecycle across Land (`Willy`, `Priest`), Air (`Spitfire`), and Stationary (`DefGun`) vehicles:

1. **Full → Damaged (`hitpoints` / `maxhitpoints`, e.g., `50`–`100`):**
   - Crossing an upper HP threshold triggers smoke (`addArmorEffect 30 e_WillyDamage` or `addArmorEffect 65 em_PlaneDamage`).
2. **Critical Bleed (`criticalDamage` + `hpLostWhileCriticalDamage`):**
   - Dropping below `criticalDamage` (e.g., `6` on `Willy`, `12` on `Priest`/`DefGun`, `20` on `Spitfire`) triggers fire (`addArmorEffect 6 e_WillyFire`) and drains HP every second until destroyed or repaired.
3. **Environmental Bleed:**
   - **Flipped:** `hpLostWhileUpSideDown` (`5` on cars/tanks, `10` on planes).
   - **Submerged (`damageFromWater 1`):** `hpLostWhileDamageFromWater` (`5`–`10`).
4. **Destruction (`0` HP):**
   - Triggers `explosionRadius`, `explosionDamage`, `explosionForceMod`, and all **`addArmorEffect 0`** templates (`e_ExplGas`, `e_scrapmetal_*`).
   - Switches `LodObject` (`DistCompareSelector2` with `hasDestroyedLod 1`) from `Complex`/`Simple` to the `Wreck` child.
5. **Water Splash (`-1` HP special threshold):**
   - `ObjectTemplate.addArmorEffect -1 WaterWaterExplosion 0/0/0` triggers a water splash effect when a destroyed/sinking vehicle hits water.

---

## 9. Stationary Emplacements, Collision Groups, Props & `TreeMesh` Vegetation

- **Stationary Emplacements (`DefGun`, `Flak_38`, `AA_Allies`, `Stationary_Browning`/`MG42`):** Built as standard `PlayerControlObject`s with no `Engine` and `hasMobilePhysics 0` (same `LodObject`, `EntryPoint`, `RotationalBundle` turret, `FireArms`, and `hitpoints` lifecycle as vehicles).
- **Collision Groups (`addToCollisionGroup` — only 2 used in vanilla `Objects.rfa`):**
  - `c_CGProjectiles` (29) — barbed wire (`Obstacle`), ladders, and boarding nets so projectiles pass through/collide properly.
  - `c_CGLadders` (18) — turns any `SimpleObject` (ladders, ship `ClimbingNet_*`) into a climbable surface.
- **`TreeMesh` Vegetation (`Objects/Vegetation/`):**
  - `GeometryTemplate.create TreeMesh <Name>` with `GeometryTemplate.billboard 1` and `GeometryTemplate.billboardDistance 50` (switches 3D foliage to distant billboard sprites).
  - Paired with `SimpleObject` (`setHasCollisionPhysics 0` on bushes, `1` on solid tree trunks, plus `cullRadiusScale 5.0`).
- **Free Camera (`Objects/Move_Files/FreeCamera/Object.con`):** Declares `MultiPlayerFreeCamera` (`FreeCameraInfo`) and `defaultCamera` used for spectator/spawn views.

---

## 10. Cameras, Seats, Entry Points & Vehicle HUD

### `Camera` Properties Used in Vanilla
- **Rotation & Free-Look:** `setMinRotation`/`setMaxRotation`, `setMaxSpeed`/`setAcceleration`, `setInputToYaw`/`Pitch`/`Roll`, `setPivotPosition`, **`toggleMouseLook 1`** (free-look inside cockpits), `outsideHudOffset`.
- **Camera View Modes (note: no `set` prefix in vanilla):** `CVMInside`, `CVMChase`, `CVMFrontChase`, `CVMFlyBy`, `CVMTrace`, and **`CVMExternTrace 1`** (artillery spotter view).
- **Target Lock Toggle:** `setHasTarget 0` disables chase/target lock on infantry, passenger, and AA cameras.

### `SeatObject` Flags (Complete Vanilla Census)
| Flag | Count | Effect |
| --- | ---: | --- |
| `c_SeatIsOutside` | 46 | Soldier is exposed to bullets/splash while seated (jeeps, open turrets, landing craft) |
| `c_SeatShowHalfBodySoldier` | 23 | Renders upper torso only (cockpits, hatches) |
| `c_SeatShowFullBodySoldier` | 23 | Renders full seated soldier (jeeps, open passengers) |
| `c_SeatShowStandingSoldier` | 13 | Renders standing soldier (gunner/deck positions) |

### Vehicle HUD & Classification Metadata
- **Categories (`setVehicleCategory`):** `VCLand` (58), `VCSea` (40), `VCAir` (13).
- **Vehicle Types (`setVehicleType`):** `VTLcvp`, `VTApc`, `VTDiveBomber`, `VTScoutCar`, `VTCarrier`, `VTDestroyer`, `VTLightTank`, `VTBattleship`, `VTArtillery`, `VTFighter`, `VTBomber`, `VTHeavyTank`, `VTStationaryMG`, `VTSubmarine`, `VTAAGun`, `VTDefGun`.
- **Crosshairs (`setCrossHairType`):** `CHTNone` (64), `CHTIcon` (49), `CHTCrossHair` (37).
- **Ammo / Heat HUD Bars (`setPrimaryAmmoBar` / `setSecondaryAmmoBar`):** `ABNone`, `ABAmmoBarReloadBar`, `ABAmmoBar`, `ABAmmoBarHeatBar`, `ABIconOnly`, `ABReloadBarOnly`, `ABHeatBarOnly`.
- **Multi-Seat Icons:** Each seat `PlayerControlObject` sets its own `GUIIndex` + `setVehicleIconPos <x>/<y>` on the shared vehicle silhouette (`setVehicleIcon "Vehicle/Icon_willy.tga"`) to highlight which seat the player occupies.

