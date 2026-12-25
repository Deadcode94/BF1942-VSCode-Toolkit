# GCN / Mario Kart (ApacheThunder) — Architecture & Technical Mechanics

> **Provenance:** **`[RFA]`** *(unpacked dev workspace)* — Empirically extracted from ApacheThunder's unpacked mod dev tree; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Source:** Unpacked `GCN` mod workspace (`ApacheDevDump/GCN`, by ApacheThunder) — a port of **Mario Kart: Double Dash!!** (plus DS/Wii tracks and *Zelda: Twilight Princess* crossover content) into **Battlefield 1942 (Refractor 1)** (`916` `.con` files, `448` `.rs` files, `14` levels).
> **Cross-references:** [Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Animations](../../vanilla-bf1942/06-animations.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md) · [Binary Formats & Asset Pipeline](../../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## 1. Asset Pipeline: GameCube `.bmd` to BF1942 `.sm`/`.ske`/`.skn`

- ApacheThunder extracted Nintendo GameCube `.bmd` track and character models using his custom 3ds Max 7 MaxScript `MaxBMD.mcr` (in `ApacheDevDump/Max Files/Scripts/`), exporting them into BF1942 `StandardMesh` (`.sm`/`.rs`) and `AnimatedMesh` (`.ske`/`.skn`/`.baf`) assets across `10` Nintendo tracks (`GCN_Baby_Park`, `GCN_Block_City`, `GCN_Hidden_Village`, `GCN_Luigi_Circuit`, `GCN_Luigi_Mansion`, `GCN_Mushroom_Bridge`, `GCN_Mushroom_City`, `GCN_Pipe_Plaza`, `DS_Delfino_Square`, `Wii_DryDry_Ruins`).
- Modular tracks like `GCN_Hidden_Village` (`objects/Tracks/GCN/village/`) split architecture into `16` `StandardMesh` sub-objects inside a master `Bundle`, while `GCN_Luigi_Circuit` (`objects/Tracks/GCN/luigi_circuit/`) attaches dozens of animated `flowerl1` and swaying `tree1` `AnimatedBundle`s directly to the track `Bundle`.
- Per-track texture swapping uses `textureManager.alternativePath bf1942/levels/<Track>/Texture` inside each level's `Init.con`.

---

## 2. Shatter-on-Touch Spinning Item Boxes (`ItemBox_PCO` + `ItemBox_DeathBubble`)

A zero-collision-snagging arcade pickup system (`objects/Items/Objects.con`):

```con
ObjectTemplate.create PlayerControlObject Itembox_PCO
ObjectTemplate.hitpoints 1
ObjectTemplate.maxHitpoints 1
ObjectTemplate.criticalDamage 0.5
ObjectTemplate.hpLostWhileCriticalDamage 1
ObjectTemplate.timeToLiveAfterDeath 0
ObjectTemplate.addTemplate ItemBox

ObjectTemplate.create RotationalBundle Itembox
ObjectTemplate.setContinousRotationSpeed 25/0/0
ObjectTemplate.addTemplate ItemBox_Obstacle
ObjectTemplate.addTemplate ItemBox_Resupply

ObjectTemplate.create Obstacle ItemBox_Obstacle
ObjectTemplate.geometry itemBox_m1
ObjectTemplate.damage 0
ObjectTemplate.addToCollisionGroup c_CGProjectiles

ObjectTemplate.create SupplyDepot ItemBox_Resupply
ObjectTemplate.radius 4
ObjectTemplate.team 0
ObjectTemplate.addAmmoType 6 -1 1000 0
ObjectTemplate.workOnVehicles 1
ObjectTemplate.workOnSoldiers 1
```

- **How it works:**
  1. **Zero physical slowdown:** `ItemBox_Obstacle` sets `damage 0` and restricts collisions to `c_CGProjectiles` only, so karts and soldiers pass smoothly through the spinning visual cube without bouncing off it.
  2. **Instant item grant:** `ItemBox_Resupply` (`radius 4`, `team 0`) immediately refills `AmmoType 6` (used by `KoopaShellLandmine`, `BananaAllies`, `MarioCannon`, and the kart `GreenShellLauncher`/`BananaThrower`).
  3. **Touch-to-shatter trigger:** Every kart mounts `ItemBox_DeathBubble` (`SupplyDepot`, `radius 2`, `addVehicleType itemBox_PCO -1 -1000 0`) and every soldier (e.g., `Link`) mounts `ItemBox_DeathBubbleSoldier` (`radius 1.5`, `-100 HP/s`). Driving through refills ammo inside `4 m`, then instantly shatters the `1 HP` `Itembox_PCO` inside `2 m` (`TTLAfterDeath 0`), until `ItemBox_Spawner` respawns it `10–12 s` later.

---

## 3. Rocket-Propelled Ricocheting Green Koopa Shell, Banana Peel & `MarioCannon`

### 3.1 Self-Propelled Zero-Friction Buoyant Koopa Shell (`material 180` + `KoopaShellEngine` + `ShellFloater`)
- **Material Physics (`bf1942/Game/damage_system/KoopaShells.con` & `KoopaShells2.con`):**
  ```con
  MaterialManager.material 180
  MaterialManager.materialAttGroup 180
  MaterialManager.materialDefGroup 180
  MaterialManager.materialDamage 1
  MaterialManager.materialFriction 0
  MaterialManager.materialElasticity 4
  MaterialManager.materialResistance 0
  MaterialManager.setEffectTemplate e_KoopaShell_Bounce
  ```
  `KoopaShells2.con` sets `damageMod 0.0`, `materialFriction 0`, `materialElasticity 4`, `materialResistance 0`, and `setEffectTemplate e_KoopaShell_Bounce` against every terrain/wall material (`attGroup 0..15+`).
- **Propulsion & Buoyancy (`objects/Items/Physics.con` & `Projectiles.con`):**
  - `KoopaShellEngine` (`c_ETRocket`, `torque 20`, `differential 12`, `acceleration 0/0/10000`) keeps the shell sliding at sustained speed instead of stalling out.
  - `ShellFloater` (`FloatingBundle`, `setHullHeight 0.01`, `setFloatMinLift 18`, `setFloatMaxLift 18`, `setDragModifier 5`) lets shells skim across water surfaces.
  - `item_KoopaShell_Green` (`dieAfterColl 0`, `grip c_PGFNoGrip`, `addToProjectileList 1`, `projectileType 1`) mounts `KoopaShellGreen_RotationalBundle` (`setContinousRotationSpeed 500/0/0`, `hasCollisionPhysics 0`) for rapid visual spinning during bounces.

### 3.2 Animated Proximity-Fused Banana Peel & `MarioCannon`
- **`item_Banana` (`objects/Items/Projectiles.con`):** `Projectile` (`TTL 280`, `dieAfterColl 0`, `mass 100`, `drag 0.8`, `gravityModifier 0.4`, `hasArmor 1`, `hitPoints 1`, `canBeRepairedAndDestroyed 1`), armed via **`proximityFusePrimer 0.5`** + **`explodeNearEnemyDistance 2.1–2.5`**, buoyant (`BananaFloater`, `detonateOnWaterCollision 1`), and animated in mid-air via `Banana_AnimatedBundle` (`item_banana_fall` / `item_banana_die` `.baf` peel-opening states).
- **`MarioCannon` (`objects/handWeapons/MarioCannon/`):** Hold-to-charge (`velocityDependentOnHeat 1`, `heatAddWhenFire 0.03`, `ATIconAndStrengthBar`, `AmmoType 6`) hand weapon firing `MarioProjectile` (`forceOnExplosion 200`, `TTL 280`).

---

## 4. Chained `AnimationStateMachine` World Loops & `holdObject 1` Dummy Engine Quirk

### 4.1 Zero-Physics Chained Skyship Flybys & Randomized Idles (`animations/AnimationStatesMisc.con` & `MarioAnimations.con`)
- **Multi-Stage Chained Skyship Flight (`skyship`):** Chains 3 sequential `c_AsmPlayOnce` `.baf` states at ultra-slow playback speeds (`0.01`, `0.0098`, `0.0095`) using **`AnimationStateMachine.addTransitionWhenDone`** (`skyship_flyby1` → `skyship_flyby2` → `skyship_flyby3` → `skyship_flyby1`) to animate a full flying airship loop across Luigi Circuit using a collisionless `AnimatedBundle` (`hasCollisionPhysics 0`, zero PCO/networking cost).
- **Desynchronized Idle Loops (`Mario_Idle`, `midna_layingidle`):** Combines **`AnimationStateMachine.setUserRandomStartTime true`** with secondary idle hooks (**`AnimationStateMachine.addIdle Mario_Idle2`**, `addIdle Mario_Idle3`) that return via `addTransitionWhenDone Mario_Idle`, preventing multiple animated characters/flowers/trees from moving in lockstep.
- **Skeletal Track Props & Traffic:** `animations/other/traffic_anchor.ske` + `car01_m1.skn` (animated city traffic in `city1`), `toadkart_wreck_m1.ske`, `flower_m1.ske`, `tree1_m1.ske`, `group_Monte_A.ske` (Pianta spectators).

### 4.2 Engine Quirk: Zero-Torque Dummy Engine for `ObjectSpawner.holdObject 1` (`objects/Animated/lekitu/Physics.con`)
```con
rem *** Dummy engine so spawners can use holdObject command on this. ***
ObjectTemplate.create Engine lekituDummyEngine
ObjectTemplate.hasMobilePhysics 1
ObjectTemplate.setEngineType c_ETRocket
ObjectTemplate.setTorque 0
ObjectTemplate.setDifferential 0
```
- **Takeaway:** `ObjectSpawner.holdObject 1` (used here so `lekituSpawner` holds `Lekitu` suspended above the track) requires the spawned `PlayerControlObject` to contain an `Engine` child template — a zero-torque `c_ETRocket` dummy engine satisfies the check without applying thrust.

---

## 5. Double-Dash Karts, Bomb Cars & *Zelda* Crossover Characters

- **Two-Seat Double-Dash Kart (`toadkart`):** Mounts `ItemBox_DeathBubble`, driver (`toadEntry`/`toadseat`), rear co-driver (`toadPCO2` + `KoopaTurret`), `c_ETCar` (`torque 15`, `differential 8`, `4` gears, `setGearChangeTime 0.01`, `4× c_PGFEngineGrip`), and dual `AmmoType 6` weapons (`GreenShellLauncher` on `c_PIFire` + hold-to-charge `BananaThrower` on `c_PIAltFire` with `velocityDependentOnHeat 1`, plus `velocity 0` `Carhorn` audio `FireArms`).
- **`WiiKart`:** Uses `renderer.beginGlobalCluster toad` / `renderer.endGlobalCluster` for grouped geometry batching and sets `ObjectTemplate.submarineData 0 0 0 100 110 0.3 10`.
- **Exploding `bombcar` (`objects/Vehicles/bombcar/`):** `1 HP` hazard PCO (`material 167`, `explosionRadius 15`, `explosionDamage 100`, `noCollisionAsDestroyed c_True`, `speedmod 100`) paired with `BombCar.con` (`damageMod 100` from vehicle armor groups `44..48+` onto `defGroup 167`) so grazing a Bob-omb car detonates it immediately.
- **Characters:** `Mario_PCO` (`30 HP`, `setRandomGeometries 3` picking across 3 `LodObject` idle/death variants), `BFSoldier Link` (`Animations/Link.skn` on `UsSoldier.ske` carrying `ItemBox_DeathBubbleSoldier`), and `Midna_PCO` (`midna_m1.ske`, `NULL_OBJECT` wreck LOD).
