# GCN / Mario Kart (ApacheThunder) — Architecture & Technical Mechanics

> **Source:** Unpacked `GCN` mod workspace (`ApacheDevDump/GCN`, by ApacheThunder) — a port of **Mario Kart: Double Dash!!** (plus DS/Wii tracks and Nintendo characters) into **Battlefield 1942 (Refractor 1)** (`916` `.con` files, `448` `.rs` files, `14` levels).
> **Cross-references:** [Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md) · [Binary Formats & Asset Pipeline](../../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## 1. Asset Pipeline: GameCube `.bmd` to BF1942 `.sm`

- ApacheThunder extracted native Nintendo GameCube `.bmd` track and character models using the custom 3ds Max 7 MaxScript `MaxBMD.mcr` (bundled in `ApacheDevDump/Max Files/Scripts/`), then converted them into BF1942 `StandardMesh` (`.sm`/`.rs`) and `AnimatedMesh` (`.skn`/`.ske`) assets across `10` Nintendo tracks (`GCN_Baby_Park`, `GCN_Block_City`, `GCN_Hidden_Village`, `GCN_Luigi_Circuit`, `GCN_Luigi_Mansion`, `GCN_Mushroom_Bridge`, `GCN_Mushroom_City`, `GCN_Pipe_Plaza`, `DS_Delfino_Square`, `Wii_DryDry_Ruins`).
- Per-track texture swapping uses `textureManager.alternativePath bf1942/levels/<Track>/Texture` inside each level's `Init.con`.

---

## 2. Shatter-on-Touch Spinning Item Boxes (`ItemBox_PCO` + `ItemBox_DeathBubble`)

A clean, zero-collision-snagging arcade pickup system (`objects/Items/Objects.con`):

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
  2. **Instant item grant:** `ItemBox_Resupply` (`radius 4`, `team 0`) immediately refills `AmmoType 6` (used by `KoopaShellLandmine` and `BananaAllies`).
  3. **Touch-to-shatter trigger:** Every kart mounts `ItemBox_DeathBubble` (`SupplyDepot`, `radius 2`, `addVehicleType itemBox_PCO -1 -1000 0`) and every soldier (e.g., `Link`) mounts `ItemBox_DeathBubbleSoldier` (`radius 1.5`, `-100 HP/s`). Driving through the box refills ammo inside the `4 m` radius, then instantly destroys the `1 HP` `Itembox_PCO` inside the `2 m` radius (`TTLAfterDeath 0`), until `ItemBox_Spawner` respawns it `10–12 s` later.

---

## 3. Zero-Friction Ricocheting Green Koopa Shell & Banana Peel

### 3.1 Ricocheting Green Koopa Shell (`material 180` + `item_KoopaShell_Green`)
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
  `KoopaShells2.con` sets `damageMod 0.0`, `materialFriction 0`, `materialElasticity 4`, `materialResistance 0`, and `setEffectTemplate e_KoopaShell_Bounce` against every terrain/wall material (`attGroup 0..15+`), so the shell slides with zero friction and rebounds elastically off walls with a bounce sound/spark effect.
- **Projectile Rig (`objects/Items/Projectiles.con`):**
  - `item_KoopaShell_Green` (`dieAfterColl 0`, `grip c_PGFNoGrip`, `addToProjectileList 1`, `projectileType 1`, `material 180`, `material2 2010`) mounts **`KoopaShellGreen_RotationalBundle`** (`setContinousRotationSpeed 500/0/0`, `hasCollisionPhysics 0`) so the visible shell spins rapidly as it ricochets across the track.

### 3.2 Proximity-Fused Buoyant Banana Peel (`item_Banana` / `item_BananaNetworked`)
- `Projectile` (`TTL 280`, `dieAfterColl 0`, `mass 100`, `drag 0.8`, `gravityModifier 0.4`, `hasArmor 1`, `hitPoints 1`, `canBeRepairedAndDestroyed 1`).
- Detonates when a kart or player drives near it via **`proximityFusePrimer 0.5`** + **`explodeNearEnemyDistance 2.1–2.5`**, floats via `BananaFloater` (`detonateOnWaterCollision 1`), and animates via `Banana_AnimatedBundle`.

---

## 4. Double-Dash Karts, Bomb Cars & Character PCOs

- **Two-Seat Double-Dash Kart (`toadkart`):** `PlayerControlObject` mounting `ItemBox_DeathBubble`, driver `toadEntry`/`toadseat` + rear co-driver **`toadPCO2`** + **`KoopaTurret`**, `c_ETCar` (`torque 15`, `differential 8`, `4` gears, `setGearChangeTime 0.01`, `4×` `c_PGFEngineGrip` springs).
- **`WiiKart`:** Uses `renderer.beginGlobalCluster toad` / `renderer.endGlobalCluster` for grouped geometry batching and includes `ObjectTemplate.submarineData 0 0 0 100 110 0.3 10`.
- **Exploding `bombcar` (`objects/Vehicles/bombcar/Objects.con`):** `1 HP` stationary/hazard PCO (`material 167`, `explosionRadius 15`, `explosionDamage 100`, `explosionForceMod 30`, `noCollisionAsDestroyed c_True`, `speedmod 100`) — touching it detonates on impact (`BombCar.con` sets `damageMod 100` from all vehicle armor groups `44..48+` onto `defGroup 167`).
- **Animated Nintendo Characters:**
  - `Mario_PCO` (`objects/Animated/Mario/Objects.con`): `30 HP` mobile PCO using `setRandomGeometries 3` to randomly pick between 3 `LodObject` variants (`lodMario1..3`, e.g., shirt vs. no-shirt idle + distinct death animations `MarioAnimated_Die1/2`).
  - `BFSoldier Link` (`objects/Soldiers/Link/`): Full skinned soldier (`Animations/Link.skn` on `UsSoldier.ske`) mounting `ItemBox_DeathBubbleSoldier`.
  - Plus animated `Midna`, `lekitu` (Lakitu), `skyship`, `flowerL1`, `Group_Monte_A` spectators, and `wanchain1` (Chain Chomp).
