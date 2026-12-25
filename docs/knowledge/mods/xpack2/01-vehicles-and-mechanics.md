# XPack2 — Secret Weapons of WWII: Engine Mechanics & Vehicles (Part 1)

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Deep, archive-verified delta analysis of **`Mods/XPack2/`** (*Secret Weapons of WWII*, v1.6) covering its **37 new engine commands**, its brand-new `ActiveKitPart` class, the complete 16-vehicle XPack2 specification matrix, breakthrough Refractor 1 vehicle hacks (`RocketPack` pickup kit, `Wasserfall` radar + PCO-as-projectile guided missile, `Natter` finite rocket fuel, `C47` 8-seat airborne spawn, jets, amphibious dual-engine vehicles, 4-limb IK motorcycles, super-heavy & rocket armor), and every vanilla `Objects.rfa` override.
>
> **Companion files:**
> - [../../vanilla-bf1942/02-objects-and-archetypes.md](../../vanilla-bf1942/02-objects-and-archetypes.md) — Vanilla vehicle & physics baseline
> - [../xpack1/01-road-to-rome-delta.md](../xpack1/01-road-to-rome-delta.md) — XPack1 Road to Rome delta

---

## 1. Exact Engine & Override Diff vs. Vanilla BF1942

Unlike XPack1 (which added only 2 previously unused commands), **XPack2 pushed Refractor 1 significantly further**, introducing **1 brand-new `ObjectTemplate` class (`ActiveKitPart`)** and **37 engine commands never used in vanilla `Objects.rfa` / `Animations.rfa` / `Game.rfa`**:

- **Mod Cascade (`Mods/XPack2/Init.con`)**:
  ```con
  game.CustomGameName XPack2
  game.addModPath Mods/XPack2/
  game.addModPath Mods/BF1942/
  menu.setIntroMoviePath Xpack2 Mods/Xpack2/Movies/Intro.bik
  ```
  *(XPack2 does NOT cascade through `XPack1`; it ships its own copies of `AT25` and `Pak40`.)*

### 1.1 All 37 New Engine Commands Introduced in XPack2

| Subsystem | Commands Verified in `XPack2/Objects.rfa` | Purpose |
| :--- | :--- | :--- |
| **`ActiveKitPart` (Jetpack)** (`14`) | `setActiveAcceleration`, `setPassiveAcceleration`, `setTrigger`, `burstFrequency`, `Damping`, `ActiveHeatIncrement`, `PassiveHeatIncrement`, `CoolingFactor`, `DefaultEffectTemplate`, `ActiveEffectPersistancePerFrame`, `setInAirAnims`, `setInAirAnimOverride`, `OverrideAirMovementInhibitations`, `addToNegativeMask` | Wearable backpack rocket-pack thrust/glide physics, fuel/overheat loop, mid-air steering override, and posture lockout mask. |
| **Guided Missile (`Wasserfall` / `WasserfallRocket`)** (`10`) | `enableRadarMode`, `disableWhenFired`, `destroyOnExit`, `DestroyVehicleWhenNoAmmo`, `DelayToUse`, `CameraDelayTime`, `CameraDelayDistance`, `setForwardMod`, `vehicleFov`, `vehicleCameraShake` | Anti-air `SonarObject` radar mode, launcher lockout, PCO-as-projectile guidance, trailing launch camera, FOV/shake, and remote airburst self-destruct. |
| **Finite Rocket Fuel (`Natter` / `WasserfallRocket`)** (`3`) | `HeatIncrement`, `InverseHeatBar`, `setHeatBarType` | Converts an engine heat bar into a draining finite fuel gauge (`InverseHeatBar 1`, `setHeatBarType B`). |
| **`SeatObject` Head Clamps (`Sherman_T34`)** (`5`) | `UpAngleMultiplier`, `DownAngleMultiplier`, `LeftAngleMultiplier`, `RightAngleMultiplier`, `HeadMaxAngleMultiplier` | Restricts an exposed gunner's 3P head/body freelook (`0.1`) so he doesn't clip through the Calliope rocket rack. |
| **Weapons, Effects & AI Kits** (`5`) | `GeometryTemplate.scale` (`2/2/2` on `K98RifleGrenade`), `setBlastAmmoCount` (`Shotgun`), `removeAtRestart 1` (`e_EaglesNestSafeWreck`), `kitTemplate.allowedAllied`, `kitTemplate.allowedAxis` (`BaseKit/Ai/ObjectsMod.con`) | Scaled weapon geometry, shotgun blast count, clean round-reset wrecks, and bot-excluded pickup kits. |

### 1.2 Complete Audit of Vanilla Files Overridden by `XPack2/Objects.rfa`
1. **All 20+ Stock Vanilla Vehicle Folders (`Sherman`, `Tiger`, `PanzerIV`, `T34`, `Spitfire`, `bf109`, `Mustang`, `B17`, `Willy`, `Kubelwagen`, etc.) override `Physics.con` ONLY** — adding winter frost/snow dust emitters for XPack2's snow maps (`Telemark`, `Eagles_Nest`, `Gothic_Line`):
   - Tanks: `+ObjectTemplate.addTemplate e_wdustPanzF`
   - Aircraft landing gear: `+ObjectTemplate.addTemplate e_wdustPlaneF`
   - Wheeled vehicles: `+ObjectTemplate.addTemplate e_wdustWheelFrost`
2. **Non-`Physics.con` Vanilla Overrides (`19` files)**:
   - `Objects/Buildings/Common/Hangar1/Objects.con` & `landrep1_supply/Objects.con` (extends repair/rearm `SupplyDepot` whitelists for the new XPack2 vehicles).
   - `Objects/Items/BaseKit/Objects.con` (registers the new `RocketPack` kit type).
   - `Objects/Common/Objects.con`, `Geometries.con`, `Sounds/*.ssc`, and `Objects/Effects/Common/effects.con` + `e_wdust*`.
   - `Game.rfa/GlobalSpawnGroups.con` appends **`group 100`** (`C47 Spawn`, team 2) and **`group 101`** (`ParatrooperSpawn for Essen`, team 2).

---

## 2. Master Spec Matrix of All 16 New XPack2 Vehicles

| Vehicle | HP | Mass | Armor Mat | PCO Seats | Engine Type(s) (`noPropSpeed`) | Weapons & Projectile Materials (`mat` / `mat2`) |
| :--- | :-: | :-: | :-: | :-: | :--- | :--- |
| **`Air/AW52`** | `160` | `3,000` | `60` | `2` | 2× `c_ETPlane` (**`120`** — fastest in BF1942!) | 4-tube `AW52RocketsDummy` (`242`/`204`) + `AW52BombDummy` |
| **`Air/Goblin`** | `40` | `2,500` | `60` | `1` | 1× `c_ETPlane` (**`110`**) | 4-barrel `GoblinGuns` (`mag 1000`, `213`/`-1`) |
| **`Air/HO229`** | `60` | `2,500` | `60` | `1` | 2× `c_ETPlane` (**`100`**) | `HO229Guns` (`213`) + `HO229RocketsDummy` (`242`/`204`) |
| **`Air/Natter`** | `15` | `2,500` | `60` | `1` | 1× `c_ETPlane` (`85`, finite fuel `0.0003`) | 24-rocket `NatterGuns` (`setAsynchronyFire 1`, `242`/`204`) |
| **`Air/WasserfallRocket`** | `10` | `2,500` | `60` | `1` | 1× `c_ETPlane` (`91`, locked throttle, fuel `0.00084`) | 25-pellet airburst `WasserFallGuns` (`256`/`-1`) |
| **`Air/C47`** | `250` | `25,000` | `60` | **`8`** | 2× `c_ETPlane` (`70`) | `C47Guns` (`127`) + `C47BombRack` + `group 100` mobile spawn |
| **`Land/T95`** | `100` | **`35,000`** | `50` | `2` | `c_ETTank` (heaviest BF1942 tank!) | `T95GunBarrel` (`252`/`208`) + secondary (`239`/`207`) |
| **`Land/SturmTiger`** | `100` | `30,000` | `50` | `1` | `c_ETTank` | 380mm `SturmTigerGunBarrel` (`254`/`209`, **`radius 20m`**!) |
| **`Land/Sherman_T34`** | `100` | `25,000` | `50` | `2` | `c_ETTank` | Main gun (`236`/`206`) + 30-rocket Calliope (`226`/`200`) |
| **`Land/Flakpanzer`** | `70` | `25,000` | `50` | `2` | `c_ETTank` | Quad `FlakPanzerGunBarrel` (`228`/`199`, overheat `0.04`) + `MG42` |
| **`Land/LVT4`** | `65` | `25,000` | `45` | **`5`** | **`c_ETTank` + `c_ETShip` (`9`)** | Amphibious tracked APC + 4× `FloatingBundle` |
| **`Land/Schwimmwagen`** | `50` | `2,500` | `45` | `2` | **`c_ETCar` + `c_ETShip` (`12`)** | Amphibious scout car + `FloatingBundle` |
| **`Land/Wasserfall`** | `50` | `4,500` | `45` | `1` | *(stationary)* | `SonarObject` radar (`410m`) + `WasserfallFireArmsBundle` |
| **`Land/HD_XA42`** | `40` | `2,500` | `45` | `2` | `c_ETCar` (4 invisible springs) | Sidecar motorcycle + `HarleyHorn` + 4-limb IK |
| **`Land/R75`** | `40` | `2,500` | `45` | `2` | `c_ETCar` (4 invisible springs) | Sidecar motorcycle + `R75Horn` + 4-limb IK |
| **`Sea/Raft`** | `50` | `2,000` | `45` | `4` | `c_ETShip` (`90`) | Inflatable assault boat + 4× `Dingy_Floater` (`RaftArmor.con`) |

---

## 3. Deep Blueprint Dissection of Breakthrough Mechanics

### 3.1 Wearable Jetpack — `ActiveKitPart` + `RocketPack` Pickup Kit
The playable Jetpack is **NOT** a vehicle—it is a **`KitPart` subclass (`ActiveKitPart`)** mounted on the soldier's `backpack` bone (`Objects/Items/GerEliteKit/Common/Objects.con`), delivered via a **6th kit class (`ObjectTemplate.setType RocketPack`)** spawned as a **world pickup kit** (`Objects/Items/GerEliteKit/JetPack/Objects.con` → `Kit GermanElite_JetPack`):
```con
ObjectTemplate.create ActiveKitPart GermanElite_RocketPack
ObjectTemplate.geometry GermanElite_rocketpack
ObjectTemplate.setBoneName backpack
ObjectTemplate.setCopyLinksCount 0
ObjectTemplate.setActiveAcceleration  0/72/0
ObjectTemplate.setPassiveAcceleration 0/7.7/0
ObjectTemplate.setInAirAnimOverride GrenadeAxisFire
ObjectTemplate.burstFrequency 30
ObjectTemplate.Damping 0.0
ObjectTemplate.setTrigger PIAction
ObjectTemplate.addToNegativeMask Climbing
ObjectTemplate.addToNegativeMask Crouching
ObjectTemplate.addToNegativeMask Swiming
ObjectTemplate.addToNegativeMask Lying
ObjectTemplate.addTemplate e_RocketPack
ObjectTemplate.addTemplate e_RocketPackDefault
ObjectTemplate.DefaultEffectTemplate e_RocketPackDefault
ObjectTemplate.ActiveHeatIncrement 2.25
ObjectTemplate.PassiveHeatIncrement 0.0
ObjectTemplate.CoolingFactor 0.07
ObjectTemplate.ActiveEffectPersistancePerFrame 0
ObjectTemplate.loadSoundScript Sounds/RocketPack.ssc
ObjectTemplate.setInAirAnims Lb_RocketeeringIdle Empty
ObjectTemplate.OverrideAirMovementInhibitations 1
```
- **Thrust & Heat Loop**: Holding Spacebar (`PIAction`) applies `72 m/s²` upward acceleration (`ActiveHeatIncrement 2.25`); releasing drops to `7.7 m/s²` glide lift while cooling (`CoolingFactor 0.07`). `OverrideAirMovementInhibitations 1` unlocks mid-air directional control, and `addToNegativeMask` locks out climbing/crouching/swimming *(spelled `Swiming`)* / prone.
- **Bot Exclusion**: `Objects/Items/BaseKit/Ai/ObjectsMod.con` defines `kitTemplate.create RocketPack RocketPack` with `kitTemplate.allowedAllied 0` and `kitTemplate.allowedAxis 0` so bots ignore RocketPack pickups.
- **Abandoned Prototype**: `Vehicles/Air/Jetpack/` is an unused early PCO prototype (`hasMobilePhysics 0`, Spitfire wings/HUD) left in `Objects.rfa` from before `ActiveKitPart` was built.

### 3.2 Guided Missile & Repurposed Anti-Air Radar — `Wasserfall` + `WasserfallRocket`
1. **Anti-Air Radar (`SonarObject` Repurposed!)**:
   `Wasserfall` embeds a naval **`SonarObject`** switched into radar mode (`Objects/Vehicles/Land/Wasserfall/Objects.con`):
   ```con
   ObjectTemplate.create SonarObject wasserfallSonar
   ObjectTemplate.detectionRadius 410.0
   ObjectTemplate.enableRadarMode 1
   ObjectTemplate.loadSoundScript Sounds/sonardest.ssc
   ```
   detecting airborne targets on the minimap out to **`410m`**.
2. **Firing a `PlayerControlObject` as a `Projectile`**:
   `WasserfallFireArmsBundle` (`reloadtime 20`, `disableWhenFired 1`, `visibleDummyProjectileTemplate WasserfallRocketDummy`) sets **`ObjectTemplate.projectileTemplate WasserfallRocket`**. On fire, the engine spawns `WasserfallRocket` (a `PlayerControlObject`) and transfers the player directly into it (`CameraDelayTime 5.0`, `CameraDelayDistance 15.0`, `vehicleFov 1.5`, `vehicleCameraShake CstMachinegun`, `setForwardMod 100`).
3. **Locked Full-Throttle Burn + Remote Flak Self-Destruct**:
   - `WasserfallRocketEngine` locks throttle wide open (`setMinRotation 0.3/0/3000`, `setMaxRotation 0.3/0/3000`) with a draining fuel bar (`HeatIncrement 0.00084`, `InverseHeatBar 1`, `setHeatBarType B`).
   - Pressing Right-Click (`c_PIAltFire`, after `DelayToUse 1`) fires **`WasserFallGuns`** (`25` simultaneous shrapnel `addFireArmsPosition` vectors, `setMinDev 15.0`, `magSize 1`) with **`DestroyVehicleWhenNoAmmo 1`**—exploding the missile in mid-air and returning the player to the launcher (`destroyOnExit 1` detonates if exiting early).

### 3.3 Rocket Interceptor & Jet Aircraft (`Natter`, `AW52`, `HO229`, `Goblin`)
- **Finite Rocket Fuel (`Natter`)**: `NatterEngine` (`c_ETPlane`, `torque 500`, `acceleration 500/0/10000`, `noPropellerEffectAtSpeed 85`) drains fuel via `HeatIncrement 0.0003`, `InverseHeatBar 1`, `setHeatBarType B`, turning the `15` HP Natter into an unpowered glider once fuel expires. Its `NatterGuns` fire a 24-rocket nose salvo (`setAsynchronyFire 1`, `magSize 24`, `velocity 200`, `roundOfFire 2`, `material 242`/`204`).
- **Jets Use `c_ETPlane`**: Refractor 1 has no `c_ETJet`. `AW52` (`noPropSpeed 120`), `Goblin` (`110`), and `HO229` (`100`) run on `c_ETPlane` without propeller geometry, emitting `e_jetbeamgoblin` exhaust trails. `AW52RocketsDummy` mounts 4 asynchronous wing rocket pods (`numOfMag 8`, `reloadtime 5`, `gravityModifier 0.2`, `material 242`/`204`); `GoblinGuns` mounts 4 nose MGs (`magSize 1000`, `roundOfFire 9`, `setAsynchronyFire 0`).

### 3.4 Airborne Mobile Spawn (`C47` & `ParatrooperSpawner`)
- **`C47`** (`250` HP, `8` PCO seats): Attaches `SpawnPoint C47_SoldierSpawn01` (`group 100`, `setEnterOnSpawn 1`, `setAIEnterOnSpawn 1`, `setSpawnAsParaTroper 0`) so players spawn **inside** the flying transport's passenger seats and jump out manually.
- **`ParatrooperSpawner`**: Used on `Essen` (`group 101`, `setSpawnAsParaTroper 1`) to spawn soldiers directly into the sky with open parachutes.

### 3.5 Amphibious Dual-Engine Vehicles (`Schwimmwagen` & `LVT4`)
Both amphibious vehicles mount **two simultaneous `Engine` templates** bound to `c_PIThrottle` plus 4 corner `FloatingBundle` floaters:
- **`Schwimmwagen`** (`equipmentType 16` `AmphibiousCar`): `SchwimmwagenEngine` (`c_ETCar`, `torque 10.5`, 4 springs) + `SchwimmwagenEngine2` (`c_ETShip`, `torque 4.5`, `noPropSpeed 12`) + `Schwimmwagen_Floater` (`HullHeight 0.5`).
- **`LVT4`**: `WaterBuffaloEngine` (`c_ETTank`, `torque 4.0`, left/right tracks) + `WaterBuffaloEngine2` (`c_ETShip`, `torque 4.2`, `noPropSpeed 9`) + `WaterBuffalo_Floater` (`HullHeight 1.0`, `FloatMaxLift 6`).

### 3.6 Motorcycles with 4-Limb IK & Invisible 4-Wheel Stability (`HD_XA42` & `R75`)
- **Physics Stability Cheat**: Both motorcycles run a 4-spring `c_ETCar` (`XA42Engine`, `torque 6.5`, springs at `±0.5` X) with **`ObjectTemplate.createInvisible 1`** on the physics springs so the bike never tips over while rendering only the motorcycle + sidecar wheels.
- **Full 4-Limb IK (`R75/Objects.con`)**: Expands vanilla's 2-hand steering IK (`Willy`) to **4 `AnimatedBundle` IK targets** (`Bip01_R_Hand`, `Bip01_L_Hand`, `Bip01_R_Foot`, `Bip01_L_Foot`), pinning both hands to the handlebars and both feet to the footpegs.

### 3.7 Specialized Ground Armor (`Sherman_T34`, `Flakpanzer`, `SturmTiger`, `T95`)
- **`Sherman_T34` (Calliope)**: Adds `Sherman_T34CalliopeBundle` (`30` rockets, `10` staggered `addFireArmsPosition` tubes, `setAsynchronyFire 1`, `velocity 45`, `gravityModifier 0.2`, throttled by `heatAddWhenFire 0.13` / `coolDownPerSec 0.4` / `timeDelayOnOverHeat 2`). Its exposed cupola `SeatObject Sherman_T34CalliopeSeat` applies `0.1` across all 5 new `*AngleMultiplier` properties to prevent the gunner from clipping into the rocket rack.
- **`Flakpanzer`**: Quad-barrel `FlakPanzerGunBarrel` (`4` `addFireArmsPosition` barrels, `setAsynchronyFire 1`, `magSize 300`, `roundOfFire 5`, `heatAddWhenFire 0.04`, `coolDownPerSec 0.4`, `material 228`/`199`).
- **`SturmTiger`**: 380mm rocket mortar (`velocity 200`, `roundOfFire 0.2`, `fireingForce 90`, `material 254`/`209`, **`radius 20m`** blast).
- **`T95`**: Heaviest vanilla/expansion tank (`mass 35,000`, `100` HP, `T95GunBarrel` `material 252`/`208`).
