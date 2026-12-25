# DEV_GHIBLIMOD (`laputa_ohirome`) — Architecture & Refractor 1 Mechanics

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope & Provenance:** Archive-verified technical analysis of `Mods/DEV_GHIBLIMOD/` (version string `laputa_ohirome` — a Japanese *Castle in the Sky: Laputa* cinematic showcase mod built directly on top of vanilla `BF1942`). Every template, material ID, collision mesh record, skeleton bone, and physics value below was read directly from the mod's `.rfa` archives.
>
> **Related references:** [Vanilla Objects & Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Vanilla Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Vanilla Material Damage Matrix](../../vanilla-bf1942/03-material-damage-matrix.csv) · [Vanilla Animations](../../vanilla-bf1942/06-animations.md) · [XPack2 Vehicles & Mechanics](../xpack2/01-vehicles-and-mechanics.md) · [Interstate '82 Overview](../interstate/01-mod-overview-and-mechanics.md) · [Ohanami Architecture](../ohanami/01-ohanami-architecture-and-mechanics.md)

---

## 1. Mod Cascade & Archive Footprint

`Mods/DEV_GHIBLIMOD/init.con` declares a clean two-layer cascade directly over vanilla `BF1942`:

```text
game.CustomGameName DEV_GHIBLIMOD
game.addModPath Mods/DEV_GHIBLIMOD/
game.addModPath Mods/BF1942/
game.setCustomGameVersion laputa_ohirome
```

| Archive / Asset | Size | Entries | Notable Contents |
|---|---:|---:|---|
| `Archives/Objects.rfa` | `0.98 MB` | `352` | Custom Laputa mega-buildings, 16 vehicle/setpiece directories, 8 handweapon directories, `anime_chara` (`gen_mouro`, `sita`), `KitmanKit`, `muskaKit`, `kokubougunKit`, `Soldiers` |
| `Archives/standardMesh.rfa` | `106.87 MB` | `378` | High-detail Laputa castle architecture, Goliath airship, `kierukabe` / `kierukabe_open`, `kumo_unit` cloud meshes, character/prop meshes |
| `Archives/texture.rfa` | `357.80 MB` | `193` | High-resolution castle, cloud, character, and glowing-crest textures (largest archive by far) |
| `Archives/animations.rfa` | `2.58 MB` | `233` | `188` `.baf`, `22` `.skn`, `12` `.ske` (including extended `UsSoldier.ske` with `BipA1..BipE2` state-swap bones), `10` `.con`, `1` `.inc` |
| `Archives/sound.rfa` | `18.49 MB` | `36` | Voice lines (`hizamazuke`, `kokomoka`), `e_ikazuti_bgm` sky-wide BGM, `goliate` engines, weapon/setpiece SFX |
| `Archives/menu.rfa` | `1.85 MB` | `5` | Custom menu/loading UI assets |
| `Archives/aiMeshes.rfa` | `0.61 MB` | `2` | `goliate_hull.sm` AI/pathing mesh |
| `Archives/treeMesh.rfa` | `0.03 MB` | `1` | Single compiled custom `TreeMesh` (`EU_asp1_M1.tm`) |
| `Archives/bf1942/game.rfa` | `0.47 MB` | `14` | `GlobalSpawnGroups.con`, `materialManagerdefine.con`, 7 `collision_Armor/*.con`, and 5 `damage_system/*.con` (including new `ikazuti.con` and 1-line `knife.con` lock-and-key override) |
| `Archives/bf1942/levels/laputa.rfa` | `13.54 MB` | `73` | Single showcase map (`worldSize 4096`, `yScale 0.1`, `waterLevel 75`, `ViewDistance 3000`, `fogStart 800`, `fogEnd 3000`, cloud ceiling `3500 m`) |
| `music/vehicle4.bik` | `1.78 MB` | `1` | Custom loading music |

### World Layout (`laputa.rfa`)
Rather than scattering hundreds of static meshes, `laputa/StaticObjects.con` places only **`37` static objects (`11` unique)** above an open `4096 × 4096 m` ocean (`waterLevel 75`):
- The floating island of **Laputa** is assembled as a single `224`-line mega-`Bundle` (`objects/Buildings/Laputa/Laputa/Objects.con`, geometry `Laputa_main_upper`) that embeds child `ObjectSpawner`s (`kuroi_ishi_Spawner`, `stone_elevator_Spawner` at `0/-47/52.87`, `stone_elevator_2_Spawner` at `-3/-150/53`, and paired `elevator_stopper_Spawner`s `3 m` below each elevator) alongside modular castle walls.
- An inline author note in `Laputa/Objects.con` preserves a key Refractor 1 physics rule:
  > `building parts must be no sub-objects for springs of vehicles!`
  *(Vehicle `Spring` suspension wheels require direct/top-level collidable objects rather than deeply nested sub-bundles.)*
- Surrounding mega-props include `laputa_gijyouhei_unit`, `laputa_archeunit_lower`, `laputa_archade`, `tigermoss_wreck`, `robot_entei`, `takaramono_unit` (×2), and `kumo_unit` (a `RotationalBundle` orbiting 8 massive `sekiranun` cumulonimbus cloud meshes at `(±900, 0, ±900)` and `(±1500, 0, 0)` / `(0, 0, ±1500)` at `setContinousRotationSpeed 0.5/0/0`).

---

## 2. `game.rfa` Material & Damage System Diff vs. Vanilla BF1942

`DEV_GHIBLIMOD/Archives/bf1942/game.rfa` contains only `14` files, keeping vanilla damage rules intact except for four deliberate, surgical changes:

| File | Material Pair / Definition | Vanilla | `DEV_GHIBLIMOD` | Purpose |
|---|---|---:|---:|---|
| `materialManagerdefine.con` | `material 228` & `229` (AA guns) | vanilla `materialDamage` | `materialDamage 13` | Rebalanced AA/airship defense guns; `aa_guns.con` swaps impact effect to `e_gunship` across armor/terrain groups |
| `damage_system/knife.con` | `attGroup 210` (`KnifeProjectile`) → `defGroup 56` (Heavy Armor) | `0.0` | **`50.0`** | **Wall-opening lock & key** — lets Muska's ranged `KnifeProjectile` Levitation Stone (`hikouseki_s`) one-shot `kierukabe`'s `material 56` crest |
| `damage_system/battleship.con` | `attGroup 254` → `defGroup 50` | `12.0` | **`0.0`** | Prevents `goliateFatProjectile` (`material 254`) from destroying `material 50` setpieces (`kuroi_ishi`, `ikazuti_hashira`, `ivent_syougun_nekobaba`, `goliate_towers`, `bakagaras_additionalMG`) |
| `damage_system/katyusha.con` | `attGroup 240` → `defGroup 50` | `4.0` | **`0.0`** | Prevents `robotheibeamProjectile` (`material 240`) from destroying `material 50` setpieces |
| `damage_system/ikazuti.con` | **New file** (`85` entries, `attGroup 300`) | *(none)* | `damageMod` `20` (soft) down to `3–10` (armor) | Dedicated lightning weapon damage table for Laputa's `ikazuti` ("Thunder of Laputa") superweapon |

---

## 3. Kit-Gated Secret Wall Opening (`musuka_Assault` + `hikouseki_s` → `kierukabe`)

One of the mod's signature film-accurate mechanics recreates Muska holding the **Aetherium / Levitation Stone crystal (`hikouseki_s`)** up to the **Laputa crest** on the black monolith wall so the crest lights up and the wall disappears (`kierukabe` = 消える壁, *"disappearing wall"*).

This is implemented without any scripting engine using a **4-part material lock-and-key chain**:

### Step 1 — The Wall Is a `100 HP` `PlayerControlObject` With a Collision-Free Wreck LOD
In `objects/Vehicles/kierukabe/Objects.con` (spawned by `kierukabe_Spawn` in `laputa.rfa` with `MinSpawnDelay 50`, `MaxSpawnDelay 60`, `TimeToLive 45`):
- `kierukabe` is a stationary `PlayerControlObject`: `hasMobilePhysics 0`, `hitpoints 100`, `maxhitpoints 100`, `criticalDamage 99`, `hpLostWhileCriticalDamage 30`, `explosionRadius 0`, `explosionDamage 0` (silent opening with no blast).
- Its `LodObject lodkierukabe` defines two states:
  - **Closed (`kierukabeComplex`)**: `Bundle` with `hasCollisionPhysics 1` and `geometry kierukabe_M1` (solid blocking wall + dark crest texture `texture/kierukabe_emblem_dark`).
  - **Open (`kierukabeWreck`)**: `SimpleObject` with **no `hasCollisionPhysics 1`** and `geometry kierukabe_open_m1`.
- Binary comparison of `standardMesh/kierukabe.sm` and `standardMesh/kierukabe_open.sm` proves their **visual vertex/index payloads are byte-for-byte identical (`5,380` bytes, `0` diffs)**; the only visual change is `kierukabe_open.rs` switching `Material1` from lit `texture/kierukabe_emblem_dark` to unlit glowing `lighting false; texture "texture/kierukabe_emblem";`.
- When `kierukabe` reaches `0 HP`, transitioning to `kierukabeWreck` **instantly drops collision** (so soldiers walk straight through), lights up the crest, and lets BF1942's standard wreck cleanup sink/despawn the wall until `kierukabe_Spawn` respawns it `50–60 s` later.

### Step 2 — Binary `.sm` Collision Mesh Splits the Wall Into Two Armor Materials
Although `kierukabe/Objects.con` sets root `ObjectTemplate.material 45`, Refractor 1 resolves projectile damage against the **per-triangle material IDs inside `standardMesh/kierukabe.sm`'s collision mesh** (`Col[0]`/`Col[1]`, `67` vertices, `113` faces):

| Collision Region | Vertices / Faces | Local Bounds (`m`) | Collision Material | Small-Arms Damage | `KnifeProjectile` (`210`) Damage |
|---|---:|---|---:|---:|---:|
| Blocking wall slab | `6` verts / `4` tris | `X [-1.04, 1.04]`, `Y [-45.44, -42.44]`, `Z = 191.39` | **`102`** (concrete/stone) | `0` | `0` |
| Center Laputa crest ("keyhole") | `61` verts / `109` tris | `X [-0.03, 0.04]`, `Y [-43.99, -43.92]`, `Z [191.40, 191.41]` | **`56`** (heavy tank armor) | `0` | **`4 × 50 = 200 HP`** (`100 HP` at min falloff) |

The `7 cm × 7 cm` crest protrudes `1–2 cm` in front of the wall slab and is the **only** custom mesh in `DEV_GHIBLIMOD` (aside from vanilla's reused `Enterprise_Hull_M1.sm`) carrying collision `material 56`.

### Step 3 — `knife.con` Single-Line Override + Ranged `KnifeProjectile`
- `objects/Handweapons/Common/Weapons.con` retains vanilla `KnifeProjectile`: `material 210` (`materialDamage 4`), `invisible 1`, `gravityModifier 0`, `timeToLive CRD_NONE/0.0665/0/0`.
- `bf1942/game/damage_system/knife.con` changes **`attGroup 210 → defGroup 56`** from `0.0` to **`50.0`**.
- In `laputa/Init.con`, Team 2 spawns with **`musuka_Assault`** (`objects/items/muskaKit/Assault/Objects.con`), carrying:
  - `enfield_revolver` (`coltProjectile`, `material 214`, plus alt-fire `muska_serifu_hizamazuke` voice trigger — deals `0` damage to `mat 56`).
  - **`hikouseki_s`** (Levitation Stone crystal, with attached `e_hikouseki_s` glow effect) and **`tetyou`** (Muska's notebook): both are `HandFireArms` firing **`KnifeProjectile`** with **`ObjectTemplate.velocity 400`** (`8×` vanilla knife's `velocity 50`), giving an invisible ranged beam of `400 m/s × 0.0665 s = 26.6 m` (`fireDelay 1`, `roundOfFire 0.5`, `magSize -1`).
- Aiming `hikouseki_s` (or `tetyou`) at the `7 cm` `material 56` crest from up to `26.6 m` away fires a `200 HP` `KnifeProjectile` (`100 HP` at `40 m` falloff), instantly killing `kierukabe` (`100 HP`) and opening the doorway.

> **Kit Comparison & Quirks:**
> - `Kitman_sita` (Sheeta, spawned as a pickup kit via `ObjectSpawner sita`) carries `sita_askit`, which fires `KnifeProjectile` at `velocity 1` (`1 × 0.0665 = 6.65 cm` reach — effectively touch-only at the crest).
> - `Kitman_gen_mouro` (Team 1 Slot 0) has `KnifeAxis` commented out (`Orem***bjectTemplate.addTemplate KnifeAxis`), though his `ExpPack`/`Landmine` can still damage `material 56` via vanilla explosive tables.
> - `kokubougun_Assault` (Team 1 Slots 1–4) carries `No4`, `GrenadeAxis`, and vanilla `KnifeAxis` (`velocity 50` → `3.325 m` reach). Because the mod reused `attGroup 210` instead of creating a brand-new projectile material, an army soldier who walks right up and stabs the `7 cm` emblem can also open the wall.

---

## 4. Full-Body Animated Character-Swap Kits (`Kitman_gen_mouro` & `Kitman_sita`)

Refractor 1 only allows **one `BFSoldier` body skin per team** (`game.setTeamSkin 1 kokubougunSoldier`, `game.setTeamSkin 2 muskaSoldier`), and standard `KitPart`s (`Helmet`, `HipPack`, `backpack`) are static props bound to fixed bones. `DEV_GHIBLIMOD` overcomes this to allow **completely different animated anime characters per pickup/spawn kit** (`Kitman_gen_mouro` for General Mouro and `Kitman_sita` for Sheeta):

1. **Extended Soldier Skeleton (`Animations/UsSoldier.ske`):**
   - Appends **5 pairs of custom state-switch bones** onto the end of the standard `BFSoldier` skeleton: `BipA1`/`BipA2`, `BipB1`/`BipB2`, `BipC1`/`BipC2`, `BipD1`/`BipD2`, and `BipE1`/`BipE2`.
2. **Per-State `KitPart`s Wrapping Independent `AnimatedBundle`s:**
   - `objects/items/KitmanKit/sita/Objects.con` and `gen_mouro/Objects.con` attach **4 separate `KitPart`s**, each with `ObjectTemplate.setCopyLinksCount 0` and bound to one of the custom state bones:
     - `BipA1` → `*_standing` (`AnimatedBundle` with `as_*_standing`)
     - `BipB1` → `*_walking` (`AnimatedBundle` with `as_*_walking`)
     - `BipC1` → `*_running` (`AnimatedBundle` with `as_*_running`)
     - `bipd1` → `*_firing` (`AnimatedBundle` with `as_*_firing`; `BipE1` reserved for commented-out `*_fire2`)
3. **Bespoke Character Skeletons & Looping State Machines (`Animations/chara_moving.con`):**
   - Each attached `AnimatedBundle` carries its **own full skeleton** (`animations/sita.ske` — including secondary-motion pigtail and skirt bones `tail_rm`, `ttail_rf`, `tail_lm`, `ttail_lf`, `scirt_f`, `scirt_b1`, `scirt_b2` — and `animations/mob_syougun_body.ske`) running looping `.baf` animations via `AnimationStateMachine.createState` (`c_AsmLooping` at speed `1.8`).
   - Custom soldier locomotion `.baf` files (`AnimationStatesLower.con`, `Lower_2.con`, `AnimationStatesUpper.con`) drive the visibility/offset of `BipA1..bipd1` so whichever locomotion/combat state the soldier enters places that state's bone at the character's root while stowing the other three bones out of sight.

---

## 5. Cinematic Setpieces & Vehicle Engineering

### 5.1 `goliate` — `35,000`-Ton Buoyancy-Crash Airship
`objects/Vehicles/goliate/` builds the massive military airship Goliath as a battleship-class `PlayerControlObject`:
- **Stats:** `mass 35000000`, `hitpoints 16000`, `material 55`, `criticalDamage 5800`, `hpLostWhileCriticalDamage 10`.
- **Armor-Effect Buoyancy Loss (Crash-in-Flames Rig):** In addition to permanent `goliateFloater` (`FloatingBundle`) lift points mounted along the hull (`(0, 15, 150)`, `(±20, 15, 70)`, `(±25, 15, 0)`), two extra `goliateFloater` units are attached via **`ObjectTemplate.addArmorEffect 16000 goliateFloater`** at `(-20, 15, 70)` and `(-25, 15, 0)`. As the hull takes damage below thresholds, it loses asymmetric buoyancy and erupts into `26` staged `e_ExplGas` (`5200 HP`) and `e_goliate_fall` (`5200` / `5000 HP`) fire/smoke plumes across its length while sinking out of the sky.
- **Propulsion & Armament:** 4 `c_ETPlane` propeller engines (`goliateEngine..4` with `lodgoliate_MainPropeller` / `lodgoliate_bigPropeller`), dual `goliateEngine_middle` (`torque 10.5`, `differential 7`), a yaw-driven `goliateHullWing`, and 5 heavy `goliateFatCannon*` guns firing `goliateFatProjectile` (`material 254`, `radius 20`, `gravityModifier 0.001`, `velocity 160`).

### 5.2 `stone_elevator` — Altitude-Capped Buoyancy Lift + `SupplyDepot` Stopper
`objects/Vehicles/stone_elevator/` constructs the floating stone platform elevator inside Laputa:
- **Dual-Ceiling `FloatingBundle` Stack:** Combines `8× stone_elevatorFloater_01` (`setHullHeight 30000`, `c_PIPitch` speed `5`) with `stone_elevatorFloater_02` (`setHullHeight 950`, `c_PIPitch` speed `2`) so the platform floats smoothly in air up to a `950 m` buoyancy ceiling, stabilized by `stone_elevatorEngine` (`torque 20`, `differential 5`, `setAutomaticRollStabilization 1`, `setAutomaticYawStabilization 1`).
- **Automated Stopper Removal:** Carries both `FireArms stopper_breaker` (`setInputFire c_PIThrottle`, firing `AichivalProjectile` downward) and `SupplyDepot breaker` (`radius 4`, `addVehicleType elevator_stopper -1 -4 0` — negative repair drains the holding `elevator_stopper` PCO spawned `3 m` below the platform whenever the elevator activates).

### 5.3 `kuroi_ishi`, `ikazuti_hashira` & `ikazuti_ball` — Black Control Monolith & Sky-Wide BGM
- **`kuroi_ishi`** (`objects/Vehicles/kuroi_ishi/`): Stationary `PlayerControlObject` (`50 HP`, `material 50` — immune to `goliate` `254` and `robothei` `240` fire) with an orbital camera (`kuroi_ishiCamera_rotate` at `0/-36/220` looking back `180°`) and a `175 m` vertical entry/exit offset (`kuroi_ishiEntry` at `0/-175/4`, `setSoldierExitLocation 0/-175.5/4 -180/0/0`) linking the subterranean control chamber to the monolith's exterior dome.
- **7-Barrel Lightning Array:** `kuroi_ishi/Weapons.con` mounts `8` alt-fire `ikazuti_hashira_spawner` barrels (`ikazuti_hashira_spawner` + `_1.._7`, `c_PIAltFire`, `velocity 1`, `ikazuti_hashira_spawner_Projectile`, `material 252`, `radius 12`) to unleash Laputa's radial lightning pillars (`ikazuti_hashira`, `5000 HP`, nested `45°/90°/45°` continuous-pitch `RotationalBundle`s `ikazuti_hashira_jiku_1/2/body`).
- **`ikazuti_ball`** (`1000 HP`, `material 45`, `criticalDamage 995`, `hpLostWhileCriticalDamage 100`): Once chipped by `> 5 HP`, drains itself to `0` over `10 s` and triggers **`ObjectTemplate.addArmorEffect 980 e_ikazuti_bgm 0/1000/0`** — placing a massive-radius audio effect `1,000 m` overhead so the dramatic *Thunder of Laputa* BGM plays across the entire map.

### 5.4 `ivent_syougun_nekobaba` → `floor_opener` → `tenboudai_yuka1..5` — Trapdoor Floor Event
Recreates Muska opening the throne-room observatory floor beneath General Mouro and his troops:
- Entering `ivent_syougun_nekobaba` (`50 HP`, `material 50`) and pressing `c_PIAltFire` fires a zero-velocity `syougun_nekobaba_spawner_Projectile` (`timeToLive 10`) that carries two child `ObjectSpawner`s: `syougun_nekobaba_spawn` and `floor_opener_Spawn`.
- `floor_opener` (`5 HP`, `criticalDamage 5`, `hpLostWhileCriticalDamage 2` — self-destructs in `2.5 s`) mounts **`SupplyDepot breaker2`** (`radius 25`), which applies negative repair rates to drain the General prop and all five trapdoor floor tiles simultaneously:
  ```text
  ObjectTemplate.create SupplyDepot breaker2
  ObjectTemplate.radius 25
  ObjectTemplate.addVehicleType syougun_a -1 -100 0
  ObjectTemplate.addVehicleType tenboudai_yuka1 -1 -4 0
  ObjectTemplate.addVehicleType tenboudai_yuka2 -1 -4 0
  ObjectTemplate.addVehicleType tenboudai_yuka3 -1 -4 0
  ObjectTemplate.addVehicleType tenboudai_yuka4 -1 -4 0
  ObjectTemplate.addVehicleType tenboudai_yuka5 -1 -4 0
  ```
- Each `tenboudai_yuka1..5` is a `1–5 HP` PCO (`explosionRadius 0`, `explosionDamage 0`) whose `LodObject` switches to an invisible/wreck state on death, dropping everyone standing on the observatory floor into the clouds below.

### 5.5 `robothei_air` & Other Vehicles
- **`robothei_air`** (`objects/Vehicles/air/robothei_air/`): Adapts XPack2's **`Flettner` helicopter flight model** (`Flettner_HoverEngine` `torque 25`/`diff 12`, `robothei_Engine` `torque 30`/`diff 20.5`, `Flettner_TailEngine`, `Flettner_Left/RightRotor`, `FlettnerRudder`) onto a flying Laputa Guardian Robot (`mass 3000`, `1000 HP`, `material 60`), carrying articulated `RotationalBundle` `body`/`head`/`arm` sub-trees, a mobile `SpawnPoint robotDriverSoldierSpawn`, and a camera-mounted zero-gravity eye-laser (`robotheibeam`, `velocity 200`, `gravityModifier 0`, `material 240`, `material2 207`, `ForceOnExplosion 10`).
- **Voice-Line Alt-Fire Weapons:** `enfield_revolver` embeds child `FireArms muska_serifu_hizamazuke` (`setInputFire c_PIAltFire`, `setWeaponLink 2`, low-velocity `coltProjectile`, custom `Sounds/hizamazuke.ssc` + `3PFiremuska_serifu_hizamazuke.baf` gesture) so right-click plays iconic anime voice lines and animations on demand; `kokubougun_syougun` uses dedicated voice-trigger weapons `syougun_tuzuke` and `syougun_subarasii`.
- **Bonus / Dev Sandbox Vehicles:** `Objects.rfa` also bundles `Powered-Natsumi` (high-drag `drag 10` flying character PCO), `fubuki_satueiyou` (`743`-line camera/filming vehicle with commented-out Kantai Collection damage-state nametag `addArmorEffect`s at `1000/750/500/250 HP`), `takaramono_head` (treasure-pile Kubelwagen PCO), `goliate_trap`, and `bakagaras_additionalMG`.

---

## 6. Key Refractor 1 Patterns Worth Reusing

| Pattern | Mechanism | Where Used |
|---|---|---|
| **Kit-gated destructible door / secret wall** | Per-triangle `.sm` collision material (`56` keyhole inside `102` wall) + single `damage_system/*.con` multiplier + ranged `KnifeProjectile` (`velocity 400`) + collision-free wreck LOD | `kierukabe` + `hikouseki_s` + `knife.con` |
| **Per-kit full-body animated character swap** | Extra state-toggle bones (`BipA1..BipE2`) in `UsSoldier.ske` + `KitPart` (`setCopyLinksCount 0`) wrapping independent `AnimatedBundle`s with bespoke skeletons & looping `.baf` states | `Kitman_sita`, `Kitman_gen_mouro` |
| **Proximity trapdoor / scripted multi-PCO trigger** | Zero-velocity `Projectile` → `ObjectSpawner` → short-lived PCO carrying negative-repair `SupplyDepot` (`addVehicleType <target> -1 -4 0`) | `ivent_syougun_nekobaba` → `floor_opener` (`breaker2`) → `tenboudai_yuka1..5` |
| **Damage-triggered buoyancy failure** | Mounting `FloatingBundle` templates inside `ObjectTemplate.addArmorEffect <hp>` so hull damage removes lift and causes an airship to list and sink | `goliate` (`addArmorEffect 16000 goliateFloater`) |
| **Altitude-capped hover elevator** | Stacking high-ceiling (`30000`) and cap-ceiling (`950`) `FloatingBundle`s with `setAutomaticRollStabilization 1` / `setAutomaticYawStabilization 1` | `stone_elevator` |
| **Sky-wide event BGM trigger** | High-offset `addArmorEffect 980 e_ikazuti_bgm 0/1000/0` on a self-draining trigger PCO (`criticalDamage 995`) | `ikazuti_ball` |
| **Right-click voice/emote lines on weapons** | Secondary child `FireArms` with `setInputFire c_PIAltFire`, custom `.ssc` voice clip, and dedicated `Ub_AltFire*` animation state | `enfield_revolver` (`muska_serifu_hizamazuke`) |
