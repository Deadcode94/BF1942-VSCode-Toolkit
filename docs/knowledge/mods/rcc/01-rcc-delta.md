# Radio Controlled Cars (`rcc`) — Micro-Scale Physics, Camera Locks & RC Controller Delta

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Archive-verified delta reference for **`Mods/rcc/`** (*"Racing, but small"*, v0.1, by Flamin/fo0k). Documents how Flamin expanded the Interstate `radio_controlled_cars` map into a standalone micro-scale racing mod: handheld RC radio transmitter (`Binoculars` reskin), `17 × 28 cm` micro-suspension tuning (`setStrength 100`), off-screen HUD hiding, seatless direct-entry spawning, GRIT's 30 s countdown `startgate`, shared-terrain level variants, and the `CVM* 0` camera-lock split between `Free_Play` and `Strict`.
>
> **Companion files:**
> - [../interstate/02-level-mechanics-and-patterns.md](../interstate/02-level-mechanics-and-patterns.md) — Earlier `radio_controlled_cars` Interstate map baseline
> - [../GRIT/01-grit-architecture-and-mechanics.md](../GRIT/01-grit-architecture-and-mechanics.md) — Shared 30-second 3D countdown `startgate` & `huge_health_bubble` (same author)
> - [../interstate/01-mod-overview-and-mechanics.md](../interstate/01-mod-overview-and-mechanics.md) — Inherited Interstate `game.rfa` MaterialManager base

---

## 1. Mod Cascade & Archive Footprint

```con
rem Mods/rcc/Init.con
game.CustomGameName rcc
game.addmodPath Mods/rcc/
game.addModPath Mods/Bf1942/
game.setCustomGameVersion 0.1
game.setCustomGameUrl "http://www.bfmods.com"
game.setCustomGameInfo "Racing, but small"
```

| Archive | Size | Exact Delta vs. `Mods/interstate/` |
| :--- | :-: | :--- |
| **`Archives/objects.rfa`** | `13.16 MB` (`1,973` files) | **`+117` added** (`Objects/buggy`, `buggy_spawn_support`, `startgate`, `e_rccDamage`, `forest`, `huge_health_bubble`); **`3` modified** (`Binoculars/Geometries.con`, `noweapon/Objects.con`, `CommonSoldierData.inc`). |
| **`Archives/bf1942/game.rfa`** | `0.91 MB` (`61` files) | Identical `MaterialManager` & damage tables to `Mods/interstate/`, plus `ConquestMapList.con` (`Game.addLevel Radio_Controlled_Cars_Free_Play`). |
| **`Archives/standardmesh.rfa`** | `17.52 MB` (`182` files) | Micro-scale RC buggy, `controller`, `timer/timer_01..10`, backyard track props (`rubbertyre`, `woodfencelarge`, `rcc_building`). |
| **`Archives/texture.rfa` / `sound.rfa`** | `34.62 MB` / `9.62 MB` | `86` `.dds` textures and `49` `.wav` files (including `kartlow`/`kartmid`/`karthigh.wav`). |
| **`Archives/bf1942/levels/`** | `2` levels (`13.5 MB` & `10.4 MB`) | `RCC_Race_Track_Free_Play.rfa` & `RCC_Race_Track_Strict.rfa` (`worldSize 256`, `yScale 0.6`, `ViewDistance 100`). |

---

## 2. Micro-Scale RC Car Physics & HUD/Seat Tricks (`Objects/buggy/`)

### 2.1 Micro-Wheelbase Stability (`Physics.con`)
Scaling a `1,100 kg` BF1942 vehicle down to a **`~17 cm × 28 cm` wheelbase** (`±0.0874` X, `+0.15 / -0.13` Z) normally causes violent suspension collapse. `rcc` stabilizes it with:
- **Ultra-stiff micro springs:** **`setStrength 100`**, **`setDamping 10`** (5× stiffer than typical Interstate cars), front `c_PGFRollGrip`, rear `c_PGFEngineGrip`.
- **Low-torque main drivetrain + plane turbo:** `buggyEngine` (`c_ETCar`, **`setTorque 4`**, **`setDifferential 2.5`**, `5` gears, `GearUp 0.9`, `GearDown 0.4`) paired with `engine_turbo` (`c_ETPlane`, `torque 10`, `differential 3`, `setNoPropellerEffectAtSpeed 600`).

### 2.2 Seatless Driving, Direct Spawn & Off-Screen HUD Hiding (`Objects.con`)
- **Direct-entry spawning:** Both maps have completely empty `SoldierSpawns.con`. Static `buggy_spawn_support` bundles (`holdObject 1`, `MaxNrOfObjectSpawned 16`) spawn `buggyred` PCOs containing `Entry_SoldierSpawn1/2` (`setEnterOnSpawn 1`), spawning players directly into the RC car.
- **Hidden driver (`SeatObject` omitted):** `buggySeat` is intentionally commented out so no 1.8 m soldier towers out of the 28 cm toy car, while `buggyCamera` sits at `0/0.26/0` (`fieldOfView 1.4`, `VehicleFov 1.5`).
- **Off-screen HUD suppression:** `ObjectTemplate.setVehicleIconPos -10000/-10000` moves the stock Willy silhouette off-screen (`setNumberOfWeaponIcons 0`).
- **Remote-control exit framing:** `ObjectTemplate.setSoldierExitLocation 0/1/12 180/0/0` teleports an exiting player **12 m back and rotated `180°`**, facing down at their miniature RC car.
- **Instant critical detonation:** `hpLostWhileCriticalDamage 5000` (with `hitpoints 50`, `maxhitpoints 35`, `criticalDamage 6`) ensures immediate reset once damaged, while `huge_health_bubble` (`radius 200000`) keeps cars invincible on track.

---

## 3. Handheld RC Controller & Soldier Overrides

1. **RC Transmitter (`Binoculars/Geometries.con` + `noweapon/Objects.con`):**
   - Replaces `binoc_m1` / `Shad_Binoc_m1` with **`GeometryTemplate.file controller`** (handheld RC radio transmitter).
   - Strips `combatknife` and `Repairpack` from all 4 `noweapon*` kits (replacing their icons with `Weapon/Icon_blank.tga`), leaving players holding the RC controller on foot.
2. **Soldier Physics (`CommonSoldierData.inc`):**
   - Reverts Interstate's soldier changes back to vanilla values (`mass 100`, `SpeedMod 0.5`, `WaterDamageDelay 90`, `disarmMinesDistance 2.0`), while raising `explosionForceMod` to **`150`**, `timeToLiveAfterDeath` to **`20`**, and `repairFactor` to **`0.20`**.

---

## 4. `Free_Play` vs. `Strict`: `CVM* 0` Camera Lock & Cross-Level Terrain Sharing

Both levels share identical `ControlPoints`, `StaticObjects` (`1,860` lines), and `ObjectSpawnTemplates` (using GRIT's 30-second 3D countdown `startgate`), with two notable level-engineering patterns:

1. **Zero-duplication shared terrain (`RCC_Race_Track_Strict/Init/Terrain.con`):**
   - `Strict` points `GeometryTemplate.file`, `materialMap`, `texBaseName`, and `detailTexName` directly to **`bf1942\levels\RCC_Race_Track_Free_Play\...`**, avoiding duplicate heightmap/texture sets.
2. **Strict camera mode lock (`RCC_Race_Track_Strict/objects/buggy/Objects.con`):**
   - The **only script difference** between `Free_Play` and `Strict` is uncommenting all external camera flags on `buggyCamera`:
     ```con
     ObjectTemplate.CVMInside 0
     ObjectTemplate.CVMChase 0
     ObjectTemplate.CVMFrontChase 0
     ObjectTemplate.CVMFlyBy 0
     ObjectTemplate.CVMTrace 0
     ObjectTemplate.CVMExternTrace 0
     ```
     In `Free_Play` these lines are wrapped in `beginrem ... endrem` so players can toggle third-person chase views (`C`), whereas `Strict` locks players out of external chase/flyby views.
