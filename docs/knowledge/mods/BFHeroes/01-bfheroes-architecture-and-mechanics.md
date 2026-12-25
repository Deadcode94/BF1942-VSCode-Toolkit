# BFHeroes (ApacheThunder) — Architecture & Technical Mechanics

> **Provenance:** **`[RFA]`** *(unpacked dev workspace)* — Empirically extracted from ApacheThunder's unpacked mod dev tree; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Source:** Unpacked `BFHeroes` mod workspace (`ApacheDevDump/BFHeroes`, by ApacheThunder) — a full conversion of **Battlefield Heroes** into **Battlefield 1942 (Refractor 1)** (`2,051` `.con` files, `691` `.rs` files, `26` levels, custom `Font/`, `Lexicon/`, and `LightmapSamples/`).
> **Cross-references:** [Vanilla Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md) · [Binary Formats & Asset Pipeline](../../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## 1. Team-Filtered Infantry Proximity Mine (`explosivetrap_bri` + `TroopTrap_Trigger_*`)

One of the cleanest Refractor 1 logic patterns in any BF1942 mod — a proximity mine that **only detonates for enemy infantry** and never hurts teammates stepping over it:

1. **Mine Deployment (`objects/Abilities/explosivetrap_bri/Weapons.con`):**
   - `HandFireArms explosivetrap_bri` (`itemIndex 5`, `numOfMag -1`, `reloadtime 10` cooldown) fires `TTSpawnerProjectileBRI` (`TTL 0.12`, `createNotInGrid 1`) carrying `ObjectSpawner TTSpawnerRoyals` (`team 2`, `teamOnVehicle 1`).
   - Spawns `PlayerControlObject TroopTrap_Royals`: `hitPoints 260`, `criticalDamage 260`, `hpLostWhileCriticalDamage 1` (`260 s` auto-despawn lifetime), `explosionRadius 12`, `explosionMaterial 855`, `forceOnExplosion 25`, flashing `e_BlueFlashingLight`, and `TroopTrapBeep.ssc`.
2. **Soldier-Mounted Enemy Sensor (`objects/Common/Objects.con` + `objects/Soldiers/*/Objects.con`):**
   ```con
   ObjectTemplate.create SupplyDepot TroopTrap_Trigger_Royals
   ObjectTemplate.radius 8
   ObjectTemplate.team 1
   ObjectTemplate.addVehicleType TroopTrap_Nationals -1 -120 0
   ObjectTemplate.workOnVehicles 1
   ObjectTemplate.workOnSoldiers 0

   ObjectTemplate.create SupplyDepot TroopTrap_Trigger_Nationals
   ObjectTemplate.radius 8
   ObjectTemplate.team 2
   ObjectTemplate.addVehicleType TroopTrap_Royals -1 -120 0
   ObjectTemplate.workOnVehicles 1
   ObjectTemplate.workOnSoldiers 0
   ```
   - Every Royal `BFSoldier` mounts `TroopTrap_Trigger_Royals` (damages `TroopTrap_Nationals` only); every National `BFSoldier` mounts `TroopTrap_Trigger_Nationals` (damages `TroopTrap_Royals` only).
   - Stepping within `8 m` of an **enemy** mine drains `-120 HP/s` from `260 HP` → detonates in ~2 s; friendlies carry no matching `addVehicleType` and walk right over their own team's mines.

---

## 2. RPG Cooldown Abilities, Infinite-Reserve Weapons & Burst Rocket Pack

- **Grenade Spam (`BRI_GrenadeSpam` / `GER_GrenadeSpam`):** Infinite cooldown (`magSize 1`, `numOfMag -1`, `autoReload 1`, `reloadtime 10`), 3-grenade spread fan (`addFireArmsPosition -8/0/+8°`), and **proximity-fused grenades** (`proximityFusePrimer 0.5` + `explodeNearEnemyDistance 1.5`, `timeToLive CRD_UNIFORM/1.8/3.2/0`, `dieAfterColl 0`).
- **Hold-to-Charge Buoyant Explosive Keg (`ExplosiveKeg`):** **Chargeable throw velocity** via `velocityDependentOnHeat 1` + `heatAddWhenFire 0.03` + `ATIconAndStrengthBar`; `KegProjectile` (`mass 300`, `hasArmor 1`, `hitPoints 10` shootable mid-air, `KegFloater` `FloatingBundle`, `detonateOnWaterCollision 1`, `radius 15.0`).
- **Burst-Jump Rocket Pack (`objects/Kits/Common/Objects.con` — `com_RocketPack`):**
  - `ActiveKitPart` (`setTrigger PIAction`, `setActiveAcceleration 0/500/0`, `activeHeatIncrement 30`, `burstTime 1`, `burstFrequency 0.07`, `coolingFactor 0.07`, `overrideAirMovementInhibitations 1`, `addToNegativeMask Climbing/Crouching/Swiming/Lying`, `setInAirAnimOverride GrenadeAxisFire`).
  - Equipped on 7-slot custom hero kits (`Kits/Custom/TurboJet` & `RippinRocket`, carrying `itemIndex 1..7` including `COM_TNT`, `COM_BALL`, and `SoccerKick`).
- **BF Heroes Infinite-Ammo & Randomized Weapon Skins:** Primary weapons (`BRI_ShotGun`, `GER_SMG_MP40`, `GER_SniperRifle_Gewehr43`, `Knife*`, `COM_TNT`) use `numOfMag -1` infinite reserves and `setRandomGeometries 2` weapon skin variants; shotguns combine multi-pellet `addFireArmsPosition` with `setTracerTemplate ShotgunTracer CRD_NONE/2/0/0`.

---

## 3. 729-Combination Cosmetic Soldier Randomization (`RandomCustomization.inc`)

To emulate BF Heroes' cosmetic outfit system without client code mods, ApacheThunder mounts **6 independent cosmetic slots** on `BFSoldier` (`objects/Soldiers/*/RandomCustomization.inc`), each using `setRandomGeometries 3`:
- `PetItem`, `BackPackItem`, `HelmetItem`, `FaceItem`, `WaistItem`, `FeetItem` (`3^6 = 729` independent outfit combinations per soldier, plus `setRandomGeometries 2` on `3pBody`/`1pBody`).
- Specialty hero soldiers (`RippinRocketSoldier`, `TurboJetSoldier`) fix themed hero slots (e.g., `ger_m_hat001_turbojet`, `turbojet_facemask`) while including `RandomCustomization.inc` for the rest.
- Building props (`townhousemedium_e_01/03`, `townhousesmall_e_01..03`) and `mt_mediumbush_01` likewise use `setRandomGeometries` for randomized facades and foliage.

---

## 4. Wing-Riding Planes, `c_ETRocket` Moon Rocket & Arc-Lift Soccer Kick

- **Wing-Riding Aircraft (`bri_plane_spitfire`, `ger_plane_messerschmitt`):** Mounts left and right exterior wing passenger child PCOs (`bri_plane_leftpassenger`, `WillyPassengerSeat` at `2.16/-0.479/-0.241`, `aiTemplate PlanePassenger`) so infantry (and AI bots) can ride on aircraft wings and fire handheld weapons mid-flight, just like BF Heroes.
- **Flyable `c_ETRocket` Spacecraft (`objects/Vehicles/hoth_rocket/`):** `hoth_Rocket_PCO` pairs a `c_ETRocket` engine (`torque 100`, `differential 20`, `acceleration 500/0/5000`) with aerodynamic `Wing` flaps/rudder (`wingLift 9–12`, `flapLift 3–8`) and `hasArmor 1` (`1 HP`).
- **Arc-Lift Soccer Kick (`Widgets/SoccerKick` + `Worldcup_Football`):** `Worldcup_Football` (`itemIndex 6`) spawns `SoccerBall_Projectile`; right-click `SoccerKick` (`itemIndex 7`, `c_PIAltFire`) fires an invisible `0.06667 s` blast (`forceOnExplosion 200`, **`yModOnExplosion 2`** — verified in `BF1942_r.exe`) that biases the explosion impulse upward to lob the ball in an arc.

---

## 5. Interactive World Props: Elevated Creeks, Ringing Church Bell, Anti-Glitch `DeathBox` & Flag Music

- **Elevated Above-Sea-Level Water Creek (`objects/StaticObjects/props/creek_01/Objects.con` + `damage_system/CreekWater.con`):**
  ```con
  ObjectTemplate.create Obstacle creek_01
  ObjectTemplate.geometry Creek_01_m1
  ObjectTemplate.damage 0
  ObjectTemplate.damageMod 0
  ObjectTemplate.drag 0
  ObjectTemplate.grip c_PGFNoGrip
  ObjectTemplate.material 2012
  ObjectTemplate.addToCollisionGroup c_CGProjectiles
  ```
  Allows rivers/creeks **above `GeometryTemplate.waterLevel`**: players and vehicles walk/drive seamlessly through the mesh (`c_CGProjectiles`-only collision, `damage 0`), while bullets and grenades striking `material 2012` trigger real water-splash FX (`e_CreekWaterImpact`).
- **Shootable Ringing Church Bell (`damage_system/ChurchBell.con`):** Assigns `material 187` to the church bell collision faces inside `church_m1.sm` with `damageMod 0` and **`e_RichoChurchBell`** / **`e_RichoMetalHeavyChurchBell`** across all weapon attack groups (`70`, `127`, `214..217+`), ringing the bell in MP whenever shot.
- **Anti-Glitch Building Interior `DeathBox` (`church`, `monastery`, `lighthouse_e_01`, `shed_e_01..03`, `townhouse*`, `windmill`):** `14` hollow buildings embed an invisible `Obstacle DeathBox_*` (`createInvisible 1`, `damage 300`) inside closed shells/attics so players who glitch inside walls are instantly killed instead of shooting out through one-way polygons.
- **Localized Flag-Zone Music (`objects/Common/flags/FlagMusic/Objects.con`):** Minimal 4-point `AreaObject` (`triggerRadius 50`, `addLinePoint 0/0 → 0/1 → 1/0 → 0/0`) loading `FlagMusic_RA.ssc` / `FlagMusic_NA.ssc`.

---

## 6. Low-Gravity Moon Map, Night/Winter Overrides & Lightmap/CRC/Font Pipeline

- **Low-Gravity Moon Map & Live Tank Mutation (`Lunar_Landing`):** `Init.con` sets **`physics.gravity -5`**; `Init/SpaceMods.con` uses `ObjectTemplate.active` + **`ObjectTemplate.delete bri_tank_passenger`** + `addTemplate digger_royal_hullparts` + wreck geometry swap to convert stock tanks into lunar diggers on that map only.
- **Non-Destructive Night/Winter Overrides (`Alpine_Assault_Nights/Init/Night.con`, `Alpine_Assault_Winter/Init/Weather.con`):** Injects `bri_jeep_headlights` / `ger_jeep_headlights` onto stock jeeps and live-tunes `Em_Rain` (`intensity 175`, `positionalSpeedInDof 90..110`) + `Fx_Rain` (`sizeModifier 1/0.25/1` for rain streaks) via `ObjectTemplate.active`; winter maps place `SnowStorm1024` emitters.
- **Verified `BF1942_r.exe` `raytracer.*` Lightmapping Scripts (`Lexicon/ObjectsLightmap.con` & `terrainLightmap.con`):**
  - **2-Pass Object Lightmapping:** Soft sky-hemisphere fill (`raytracer.light.fov 130`, `softness 0.5`, `intensity 0.35`, `objectShadows 0`) + sharp directional sun (`fov 4`, `softness 0.0`, `intensity 0.6`, `objectShadows 1`, `shadowIntensity 1.3`, `raytracer.addIgnoreObject terrain` / `track`).
  - **Terrain Lightmapping:** `GeometryTemplate.shadowPrecision 1.0`, `raytracer.traceObject track`, complemented by ApacheThunder's 3ds Max 10 alpha-aware full-map baked `192 MB` `_Baked.tga` / `_ShadowBits.tga` / `_WinterSnowMask.tga` workflow.
- **Pure-Server CRC Batching, Custom Fonts & ENB (`Lexicon/`, `Font/`):**
  - `getcrc-bfheroes.bat` automates `BF1942.exe +getContentCRC 1 +hostServer 1 +restart 1 +level <Map> +gamePlayMode <Mode> +game bfheroes` across all maps × 4 modes (`Conquest`, `Coop`, `Ctf`, `tdm`).
  - Replaces stock fonts with `CenturyGothic*.dif/.tga` + `DynamicText_11.dds/.dif`, bundles `lexTxt.exe` + `lexiconAll.txt`, and includes an optional DX8 `d3d8.dll` + `enbseries.ini` post-processing preset.
