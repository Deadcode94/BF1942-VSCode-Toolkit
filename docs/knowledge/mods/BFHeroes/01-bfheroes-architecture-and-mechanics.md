# BFHeroes (ApacheThunder) — Architecture & Technical Mechanics

> **Source:** Unpacked `BFHeroes` mod workspace (`ApacheDevDump/BFHeroes`, by ApacheThunder) — a full conversion of **Battlefield Heroes** into **Battlefield 1942 (Refractor 1)** (`2,051` `.con` files, `691` `.rs` files, `26` levels, custom `Font/`, `Lexicon/`, and `LightmapSamples/`).
> **Cross-references:** [Vanilla Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md) · [Binary Formats & Asset Pipeline](../../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## 1. Team-Filtered Infantry Proximity Mine (`explosivetrap_bri` + `TroopTrap_Trigger_*`)

One of the cleanest Refractor 1 logic patterns in any BF1942 mod — a proximity mine that **only detonates for enemy infantry** and never hurts teammates stepping over it:

1. **Mine Deployment (`objects/Abilities/explosivetrap_bri/Weapons.con`):**
   - `HandFireArms explosivetrap_bri` (`itemIndex 5`, `numOfMag -1`, `reloadtime 10` cooldown) fires a short-lived `TTSpawnerProjectileBRI` (`TTL 0.12`, `createNotInGrid 1`) carrying `ObjectSpawner TTSpawnerRoyals` (`team 2`, `teamOnVehicle 1`).
   - Spawns `PlayerControlObject TroopTrap_Royals`: `hitPoints 260`, `criticalDamage 260`, `hpLostWhileCriticalDamage 1` (gives a `260 s` auto-despawn lifetime), `explosionRadius 12`, `explosionMaterial 855`, `forceOnExplosion 25`, plus flashing `e_BlueFlashingLight` and `TroopTrapBeep.ssc`.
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
   - When an **enemy** walks within `8 m`, their hidden `SupplyDepot` drains `-120 HP/s` from the `260 HP` trap → detonates in ~2 seconds; friendly soldiers carry no matching `addVehicleType` and pass safely.

---

## 2. RPG-Style Cooldown Abilities (`objects/Abilities/`)

BF Heroes' class abilities are implemented with stock `HandFireArms` + `BF1942_r.exe`-verified projectile properties:

- **Grenade Spam (`BRI_GrenadeSpam` / `GER_GrenadeSpam`):**
  - Infinite cooldown via `magSize 1`, `numOfMag -1`, `autoReload 1`, `reloadtime 10`.
  - Simultaneous 3-grenade spread fan via `addFireArmsPosition 0/0/0 -8/-0.5/0`, `0/0/0 0/0/0`, `0/0/0 8/-0.5/0`.
  - **Proximity-fused grenades:** `proximityFusePrimer 0.5` + `explodeNearEnemyDistance 1.5` (both verified in `BF1942_r.exe`), `timeToLive CRD_UNIFORM/1.8/3.2/0`, `dieAfterColl 0`.
- **Hold-to-Charge Buoyant Explosive Keg (`ExplosiveKeg`):**
  - **Chargeable throw velocity:** `velocityDependentOnHeat 1` + `heatAddWhenFire 0.03` + `setHudAmmoType ATIconAndStrengthBar` (verified in `BF1942_r.exe`) lets players hold fire to control throw distance.
  - **Shootable & buoyant projectile (`KegProjectile`):** `mass 300`, `hasArmor 1`, `hitPoints 10` (can be shot mid-air or on the ground to detonate early!), `addTemplate KegFloater` (`FloatingBundle`), `detonateOnWaterCollision 1`, `radius 15.0`.

---

## 3. 729-Combination Cosmetic Soldier Randomization (`RandomCustomization.inc`)

To emulate BF Heroes' character customization without client code mods, ApacheThunder mounts **6 independent cosmetic `KitPart`/`Bundle` slots** directly on `BFSoldier` (`objects/Soldiers/*/RandomCustomization.inc`):

```con
ObjectTemplate.addTemplate bri_PetItem
ObjectTemplate.setIsFirstPersonPart 0
ObjectTemplate.setRandomGeometries 3
ObjectTemplate.addTemplate Bri_BackPackItem
ObjectTemplate.setIsFirstPersonPart 0
ObjectTemplate.setRandomGeometries 3
ObjectTemplate.addTemplate Bri_HelmetItem
ObjectTemplate.setIsFirstPersonPart 0
ObjectTemplate.setRandomGeometries 3
ObjectTemplate.addTemplate bri_FaceItem
ObjectTemplate.setIsFirstPersonPart 0
ObjectTemplate.setRandomGeometries 3
ObjectTemplate.addTemplate bri_WaistItem
ObjectTemplate.setIsFirstPersonPart 0
ObjectTemplate.setRandomGeometries 3
ObjectTemplate.addTemplate bri_FeetItem
ObjectTemplate.setIsFirstPersonPart 0
ObjectTemplate.setRandomGeometries 3
```

- Because each of the 6 slots rolls independently across 3 numbered geometry variants (`objects/Items/{BackPack,Face,Feet,Helmet,Pet,Waist}Items`), every spawned soldier draws from **`3^6 = 729`** visual outfits (plus `setRandomGeometries 2` on `3pBody`/`1pBody`).
- Specialty soldier classes (`RippinRocketSoldier`, `TurboJetSoldier`) override specific fixed slots (e.g., `ger_m_hat001_turbojet`, `turbojet_facemask`) while still including `RandomCustomization.inc` for remaining slots.

---

## 4. Arc-Lift Soccer Widget (`Widgets/SoccerKick` & `Worldcup_Football`)

- `Worldcup_Football` (`itemIndex 6`, `numOfMag -1`, `reloadtime 5`) spawns `SoccerBall_Projectile` (`velocity 10`, `addRootSpeed 0`).
- `SoccerKick` (`itemIndex 7`, `setInputFire c_PIAltFire`, `altFireOnce 1`, `magSize -1`) fires an invisible short-range impulse projectile (`SoccerBallKick`: `TTL 0.06667`, `gravityModifier 0`, `velocity 50`, `radius 2`, `forceOnExplosion 200`, **`yModOnExplosion 2`**).
- **`yModOnExplosion 2`** (verified in `BF1942_r.exe`) biases the radial explosion impulse upward so kicking the ball launches it in a realistic vertical arc rather than sliding flat along the ground.

---

## 5. Low-Gravity Moon Map, Per-Level Live Tank Mutation & Lightmapping Pipeline

- **`Lunar_Landing/Init.con`:** Sets **`physics.gravity -5`** (roughly half Earth gravity `-9.81`), custom lunar skybox (`skydomelunar_m1`), and `Terrain.ShadowAmbient` / `shadow.shadowColor` tinting.
- **Per-Level Non-Destructive Vehicle Mutation (`Lunar_Landing/Init/SpaceMods.con`):**
  ```con
  ObjectTemplate.active bri_tank_sherman
  ObjectTemplate.addTemplate digger_royal_hullparts
  ObjectTemplate.active bri_tank_turret
  ObjectTemplate.delete bri_tank_passenger
  ObjectTemplate.addTemplate digger_royal_turretparts
  ObjectTemplate.active bri_tank_wreck
  ObjectTemplate.geometry digger_royal_wreck_m1
  ```
  Mutates the stock tanks in-place for the moon map (adding lunar hull/turret meshes, deleting the external passenger slot via **`ObjectTemplate.delete`**, and swapping the wreck mesh) without duplicating full vehicle definitions.
- **Next-Gen 3ds Max 10 Baked Lightmapping:** ApacheThunder notes in `ApacheDevDump/Readme.txt` that `BFHeroes` maps (`Alpine_Assault`, `Buccaneer_Bay`, `Coastal_Clash`, `Midnight_Mayhem`, `Perilous_Port`, `Riverside_Rush`, `Seaside_Skirmish`, including Day/Night/Winter variants) represent his latest lightmapping pipeline — using Max 10 with alpha-tested object textures to bake full-map `192 MB` `_Baked.tga` terrain textures, `_ShadowBits.tga`, and `_WinterSnowMask.tga` overlays alongside `LightmapSamples/`.
