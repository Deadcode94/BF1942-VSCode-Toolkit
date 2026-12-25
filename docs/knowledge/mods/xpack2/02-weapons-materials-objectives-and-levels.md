# XPack2 — Secret Weapons of WWII: Weapons, Objectives, Levels & Shoreline Audio (Part 2)

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Deep, archive-verified delta analysis of **`Mods/XPack2/`** covering all 8 handweapons and 11 faction kits, exact `ObjectiveArmor` (`76`) / `RaftArmor` (`74`) and new-weapon damage tables (`Game.rfa`), all 9 shared `Objects/Objectives/` templates, all **9 official XPack2 maps** and their `ObjectiveMode` win graphs, `Raid_on_Agheila`'s **`Flettner` helicopter** and mobile-supply vehicles, `Amphibius4` AI pathfinding, `AnimationStatesRocketeering.con` / `addRandomTransition` animation extensions, and **how XPack2's shoreline/coastline water-splashing sound works**.
>
> **Companion files:**
> - [01-vehicles-and-mechanics.md](./01-vehicles-and-mechanics.md) — XPack2 engine diff, `ActiveKitPart`, and all 16 experimental vehicles
> - [../../vanilla-bf1942/03-materials-and-damage.md](../../vanilla-bf1942/03-materials-and-damage.md) — Vanilla `MaterialManager` baseline
> - [../../vanilla-bf1942/04-levels-and-gamemodes.md](../../vanilla-bf1942/04-levels-and-gamemodes.md) — Vanilla levels & `ObjectiveMode` baseline
> - [../../vanilla-bf1942/07-sound-and-music.md](../../vanilla-bf1942/07-sound-and-music.md) — Vanilla `.ssc` & `AreaObject` sound polylines

---

## 1. All 8 XPack2 HandWeapons & 11 Faction Kits (`Objects/HandWeapons/` & `Items/`)

### 1.1 Complete XPack2 HandWeapon Spec Table

| Weapon | `itemIndex` | Mag × Num | RoF | Velocity | Reload | Zoom FOV | Projectile Template | Notable Mechanics |
| :--- | :-: | :-: | :-: | :-: | :-: | :-: | :--- | :--- |
| **`Shotgun`** | `3` | `6×5` | `1.5` | `200` | `3.0s` | `0.7` | `ShotgunProjectile` (`259`) | **5 angled pellets/shot** + **`setBlastAmmoCount 1`** |
| **`CommandoKnife`** | `1` | `5×1` | `2.0` | `30` | `1.0s` | — | `CommandoKnifeThrowProjectile` (`257`) | LMB throws spinning knife (`rotationalSpeed 8/0/0`); RMB stabs (`212`) |
| **`EliteKnife`** | `1` | `5×1` | `2.0` | `30` | `1.0s` | — | `EliteKnifeThrowProjectile` (`257`) | Axis counterpart to `CommandoKnife` |
| **`K98RifleGrenade`** | `4` | `1×6` | `1.0` | `32` | `2.75s` | `0.4` | `K98RifleGrenadeProjectile` | Standalone launcher (`GeometryTemplate.scale 2/2/2`) |
| **`BrenLMG`** | `3` | `30×5` | `9.0` | `1000` | `4.3s` | `0.6` | `barProjectile` | Allied LMG (reuses `barProjectile`) |
| **`Gewehr42`** | `3` | `30×5` | `9.0` | `1000` | `4.6s` | `0.6` | `sg44Projectile` | Axis FG-42 automatic rifle (reuses `sg44Projectile`) |
| **`Gewehr43_zf4`** | `3` | `5×3` | `1.5` | `2500` | `3.0s` | `0.2` | `k98Projectile` | Semi-auto scoped sniper (`vel 2500`, `zoom 0.2`) |
| **`Stengun`** | `3` | `32×5` | `9.0` | `900` | `4.3s` | `0.6` | `Mp40Projectile` | British Commando suppressed/standard SMG |

### 1.2 Three Novel Weapon Patterns Introduced in XPack2
- **Multi-Pellet Shotgun (`Shotgun`)**: Places `5` angled `addFireArmsPosition` vectors (`0/0.03/0 0/-1/0`, `±0.03/0/0 ±0.5/1/0`, `±0.015/-0.03/0 ±1/-0.5/0`) paired with **`ObjectTemplate.setBlastAmmoCount 1`** so a 5-pellet blast consumes only `1` shell from `magSize 6`.
- **Dual-Mode Throwing + Stabbing Knife (`CommandoKnife` / `EliteKnife`)**: Reverses XPack1's bayonet—primary fire (`LMB`) throws a tumbling projectile (`rotationalSpeed 8/0/0`, `fireDelay 0.43`, `cantSelectWhenNoAmmo 1`, `changeWeaponWhenNoAmmo 1`, `GUIIndex 82`), while alt-fire (`RMB`) invokes child `FireArms CommandoKnifeStab` (`setInputFire c_PIAltFire`, `magSize -1`, `fireDelay 0.3`).
- **Faction Kits (`BritishCommandoSoldier` & `GermanEliteSoldier`)**:
  - `Commando_Engineer` pairs **`Shotgun`** with `ExpPack`, `Detonator`, `Landmine`, `RepairPack`, `CommandoKnife`.
  - `GermanElite_Engineer` pairs `k98` with **`K98RifleGrenade`** (`itemIndex 4`), `RepairPack`, `Landmine`, `EliteKnife` (no `ExpPack`).
  - `GermanElite_Scout` carries **`Gewehr43_zf4`**; `GermanElite_Assault` carries `Gewehr42` + `Sg44`; `Commando_Assault` carries `BrenLMG`.
  - **`GermanElite_JetPack`** (6th pickup-only kit): `MP40`, `WalterP38`, `EliteKnife`, `GrenadeAxis`, and **`GermanElite_RocketPack`** (`ActiveKitPart`).

---

## 2. Materials, `ObjectiveArmor` (`76`), `RaftArmor` (`74`) & Exact Damage Tables (`Game.rfa`)

XPack2's `Game.rfa` (`24` files) overrides `materialManagerSettings.con` (`45` `run` directives), appending `6` new weapon damage files (`AT`, `C47`, `commandoknife`, `Throwknife`, `WasserFall`, `Shotgun`) and **2 new armor classes** (`RaftArmor.con` = `material 74`, `ObjectiveArmor.con` = `material 76`), plus overriding vanilla weapon `damage_system/` files to add `defGroup 74`/`76` response rows. *(Note: `XPack2/Game.rfa/materialManagerSettings.con` contains 5 DICE typos reading `MaterialManager.damageMod 0.1.0`.)*

### 2.1 Verified Effective Damage Matrix (`materialDamage × damageMod`)

| `attGroup` | Weapon / Source | Base | Inf (`40`/`41`/`42`) | Car (`43`) | LtArm (`45`) | Tank (`50`) | Air (`60`) | **`Raft` (`74`)** | **`Objective` (`76`)** |
| :-: | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| **`259`** | **Shotgun** *(per pellet; ×5 full blast)* | `5` | `15`/`9`/`5` *(75/45/25)* | `2.5` *(12.5)* | `2.5` *(12.5)* | `0` | `2.0` *(10)* | **`10`** *(50 = 1-shot!)* | `0` |
| **`257`** | **Throwknife** (LMB thrown) | `4` | **`40`/`40`/`8`** | `0` | `0` | `0` | `0` | `8` | `0` |
| **`212`** | **CommandoKnife** (RMB stab) | `4` | **`40`/`40`/`40`** | `0` | `0` | `0` | `0` | `8` | `0` |
| **`256`** | **Wasserfall** shrapnel *(×25 pellets)* | `10` | `40`/`40`/`40` | `30` | `30` | `0` | **`120`** | `0` | `20` |
| **`127`** | **C47** MG | `4` | `40`/`40`/`20` | `8` | `8` | `0` | `16` | `0` | `0` |
| `220` / `216` | Stock `K98` / `Thompson` | `5` | *(stock)* | — | — | `0` | — | `5` / `10` | **`0`** (immune!) |
| `204` + `242` | **Rocket / Bazooka** (splash + direct) | `20`/`10` | `240`+`40` | `40`+`100` | `60`+`200` | `70`+`200` | `80`+`200` | `60`+`10` | **`80` + `10` = `90`** |
| `254` + `209` | **SturmTiger** (direct + splash) | `10`/`8` | `100`+`120` | `200`+`80` | `200`+`80` | `120`+`40` | `1500`+`80` | `40` | **`50` + `40` = `90`** |
| `205` | **Bombs** (splash) | `10` | `120`/`40`/`40` | `20` | `30` | `20` | `40` | `30` | **`30`** |
| `237` | **Tiger** (direct) | `10` | `100` | `70` | `60` | `100` | `200` | `30` | **`30`** |
| `202` + `234` | **ExpPack** (splash + direct) | `10`/`3` | *(stock)* | `100` | `80` | `60` | `100` | `20`+`3` | **`20` + `9` = `29`** |
| `201` | **Grenade** (splash) | `10` | *(stock)* | `150` | `60` | `50` | `300` | `20` | **`20`** |

- **Design Takeaway**: `ObjectiveArmor` (`76`) is `100%` immune to rifles, SMGs, and shotguns, while rockets (`204`/`242`, `90` dmg), `SturmTiger` (`254`/`209`, `90` dmg), heavy artillery/ship shells (`238`=`52`, `239`=`44`, `206`=`35`), bombs (`30`), tanks (`30`), and `ExpPack`s (`29`) chip down `500`–`675` HP objective structures. Meanwhile `RaftArmor` (`74`, `50` HP) is deliberately vulnerable even to knives (`8`), rifles (`5`), SMGs (`10`), and a single point-blank `Shotgun` blast (`5×10 = 50`).

### 2.2 Shared `Objects/Objectives/` Catalog (`9` Templates)
| Objective PCO (`Objects/Objectives/`) | Hitpoints | Armor Mat | Used On |
| :--- | :-: | :-: | :--- |
| `Telemark_Turbines` | `675` | `76` (`ObjectiveArmor`) | `Telemark` |
| `KBely_UFO` | `675` | `76` (`ObjectiveArmor`) | `Kbely_Airfield` |
| `Essen_Silos` | `600` | `76` (`ObjectiveArmor`) | `Essen` |
| `Hellendoorn_V2` | `600` | `76` (`ObjectiveArmor`) | `Hellendoorn` |
| `Mimoyecques_Cannon` | `550` | `76` (`ObjectiveArmor`) | `Mimoyecques` |
| `EaglesNest_Door` / `EaglesNest_Safe` | `500` / `500` | `76` (`ObjectiveArmor`) | `Eagles_Nest` |
| `Destroyable_Bridge` / `Peenemunde_Bridges` | `400` / `50` | `50` (Tank armor) | Bridges |

---

## 3. All 9 Official XPack2 Maps, `ObjectiveMode` Graphs & `Raid_on_Agheila`

**6 of 9 maps** run **`ObjectiveMode`** — every single one uses **`Defender = Team 1 (Axis)`**, **`TimeLimit = 900.0s` (15 minutes)**, and an **`ANDCompositeObjective`** over `2`–`4` targets (`8` of `9` ship full AI; `Raid_on_Agheila` is MP-only).

| Map | Layers | WorldSize (Scale / WaterY) | ViewDist | Factions (`AltTex`) | Tickets (Loss/m) | CPs | Modes | AI SAs & SearchMaps | `ObjectiveMode` Targets (900s, Def=T1) |
| :--- | :--- | :---: | :---: | :--- | :---: | :-: | :--- | :--- | :--- |
| **Eagles_Nest** | `base` | `1024` (`0.6` / `32`) | `450` | `GerElite` vs `US` (`French`) | `100/100` (`10/10`) | `6` | All 7 | `10` (`Tank0`, `Inf1`) | `DOOR` (`EaglesNest_Door`) + `SAFE` (`EaglesNest_Safe`) |
| **Essen** | `base` | `2048` (`0.35` / `29`) | `350` | `GerElite` vs `BritCommando` (`British`) | `90/110` (`10/10`) | `5` | All 7 | `5` (incl. **`Amphibius4`**) | `SILO_1..3` (`Essen_Silos`) |
| **Gothic_Line** | `base` | `1024` (`0.35` / `0`) | `450` | `German` vs `US` (`ItalyBritts`) | `100/100` (`10/10`) | `5` | `CQ, CTF, TDM, Coop, SP` | `7` (all 5 std) | *(none)* |
| **Hellendoorn** | `base, _001` | `1024` (`0.6` / `56`) | `450` | `GerElite` vs `BritCommando` (`Winter`) | `100/100` (`7/7`) | `7` | All 7 | `11` (incl. **`Amphibius4`**) | `V2_ROCKET1..4` (`Hellendoorn_V2`) |
| **Kbely_Airfield** | `base` | `2048` (`0.35` / `35`) | `600` | `GerElite` vs `BritCommando` (`British`) | `90/110` (`10/10`) | `5` | All 7 | `6` (`Tank0`, `Inf1`) | `UFO_1..2` (`Kbely_UFO`) |
| **Mimoyecques** | `base` | `2048` (`0.6` / `16`) | `500` | `German` vs `US` (`Europe`) | `90/110` (`10/10`) | `6` | `CQ, Coop, Obj, SP` | `7` (`Tank0`, `Inf1`, `Boat2`, `LC3`) | `V3_SHAFT1..3` (`Mimoyecques_Cannon`) |
| **Peenemunde** | `base` | `2048` (`0.6` / `86`) | `400` | `German` vs `US` (`Winter`) | `100/100` (`10/10`) | `5` | `CQ, CTF, TDM, Coop, SP` | `9` (incl. **`Amphibius4`**) | *(none)* |
| **Raid_on_Agheila** | `base` | `2048` (`0.6` / `10`) | `500` | `GerElite` vs `BritCommando` (`Africa` + local) | `100/100` (`7.5/7.5`) | `7` | `CQ` only | `0` (MP-only) | *(none — `19` custom objs!)* |
| **Telemark** | `base` | `2048` (`0.6` / `12`) | `450` | `German` vs `BritCommando` (`Winter`) | `100/100` (`10/10`) | `7` | All 7 | `14` (incl. **`Amphibius4`**) | `TURBINE_1..2` (`Telemark_Turbines`) |

*(\*DICE reused the internal `setTargetName Turbine01..04` identifiers across all 6 Objective maps, changing only the spawned PCO and localized `ObjectiveName`.)*

### 3.1 New Amphibious AI Search Map (`Amphibius4`)
On `Essen`, `Hellendoorn`, `Peenemunde`, and `Telemark`, `AIPathFinding.con` adds a dedicated 5th search grid:
```con
ai.addSearchMap Amphibius4 0 5000 30 3.0 0.3 2.5 0 0 2
ai.addSearchType Amphibius 4 0
```
Setting `waterHeight=0` and **`waterDepth=5000`** lets amphibious bots (`Schwimmwagen`, `LVT4`) route smoothly across both dry terrain and deep water in one unified navmap.

### 3.2 `Raid_on_Agheila` Bonus Pack: Official Helicopter (`Flettner`) & Mobile-Supply Vehicles
Bundled in v1.6 as a standalone XPack2 map (`19` custom object folders):
- **`Flettner` (Fl 282 Kolibri — Only Official Helicopter in BF1942)**:
  1. **Hover Damping**: `drag 10`, `mass 3000`, `hitpoints 100`.
  2. **Tilting Swashplate (`RotationalBundle Flettner_HoveringEngineBundle`)**: Pivots `±20°` pitch (`c_PIPitch`) and `±15°` roll (`c_PIRoll`) at `0/0.7/0`, carrying **two upward-pointing `c_ETPlane` engines (`setRotation 0/270/0`)**: `Flettner_HoverEngine` (idle hover lift `min/max 40..100`, `torque 20`, `noPropSpeed 30`) + `Flettner_Engine` (collective throttle `-200..200`, `torque 13`, `noPropSpeed 60`). Tilting the gimbal pitches the vertical lift vector to fly forward/sideways!
  3. **Zero-Airspeed Yaw (`Flettner_TailEngine` × 2)**: Opposing sideways `c_ETPlane` thrusters at nose (`rot 90/0/0`) and tail (`rot -90/0/0`) driven by `c_PIYaw` (`torque 7`, `noPropSpeed 2`).
  4. **Visual Synchropter Blades**: `Flettner_LeftRotor`/`RightRotor` (`torque 0.001`, locked `±150`, canted `±13°`) switching `Static`/`Blurred` via `CompareSelector`.
  5. **`Helirep1_Supply`**: Custom helipad `SupplyDepot helirepairpoint` explicitly whitelisting `addVehicleType Flettner -1 4 0`.
- **Other Custom `Raid_on_Agheila` Vehicles**:
  - **`MunitionsPanzer`** (`100` HP, `6` PCOs, `material 50`) — **drivable armored ammo tank** carrying an onboard `SupplyDepot MunitionsPanzerSupplyDepot`!
  - **`M4A1`** (`100` HP, `5` PCOs, `material 45`) — mortar halftrack (`M4A1MortarPCO`) with onboard `SupplyDepot M4A1SupplyDepot`!
  - **`Greyhound`** (`100` HP, `2` PCOs, `material 50`), **`Krupp`** (`50` HP, `2` PCOs), **`RocketPlatform`** (`50` HP), and **`Ammobox`** (`SupplyDepot AmmoboxSupplyDepot`).

---

## 4. Mystery Solved: How XPack2's Shoreline / Coastline Water-Splashing Sound Works

The coastal wave splashing sound heard near beaches in XPack2 maps (`Peenemunde`, `Telemark`, `Hellendoorn`, `Mimoyecques`) is a **3-file `AreaObject` polyline chain**:

1. **`Sounds/<Shore>.con`** (executed from `Sounds/Environment.con`) defines an **`AreaObject`** polyline tracing the shoreline contour using relative `addLinePoint x/z` offsets from `0/0`:
   ```con
   rem *** Peenemunde/Sounds/Ocean1.con ***
   ObjectTemplate.create AreaObject Ocean1
   ObjectTemplate.saveInSeparateFile 1
   ObjectTemplate.triggerRadius 50
   ObjectTemplate.loadSoundScript Ocean1.ssc
   ObjectTemplate.addLinePoint 0/0
   ObjectTemplate.addLinePoint 2.3562/1.18674
   ObjectTemplate.addLinePoint 7.01929/3.74899
   ```
   The engine continuously computes the listener's distance to the **nearest line segment**, sliding the 3D sound smoothly along the beach as you move.
2. **`Sounds/<Shore>.ssc`** loops the wave sample with a tight `8m → 30m` `Distance` `Ramp`:
   ```text
   #templateLevel HIGH
   newPatch
   load @ROOT/Sound/@RTD/Ocean.wav
   loop
   minDistance 8
   volume 10
   randomStartPitch 0.3 / 0.08
   priority -10
   beginEffect
       controlDestination Volume
       controlSource Distance
       envelope Ramp
       param 8
       param 30
       param 1
       param -1
   endEffect
   ```
3. **`StaticObjects.con`** places the `AreaObject`'s world origin anchor:
   ```con
   rem *** Peenemunde/StaticObjects.con L1134 ***
   Object.create Ocean1
   Object.absolutePosition 1228.23/87.0833/377.333
   ```

- **Why It Is So Much More Noticeable in XPack2**: Vanilla (`Wake`, `Omaha_Beach`, `Iwo_Jima`, `Midway`, `Guadalcanal`) and XPack1 (`Baytown`, `Husky`, `Anzio`) use the same `AreaObject` mechanic, **but** XPack2 added dedicated surf/harbor WAVs (`Ocean.wav`, `X2Water_Waves.wav`, `X2Harbor_waves.wav`, `X2Water_lake_01.wav`, + 8 `X2Seagulls_*.wav`), layered dense multi-segment polylines (`Peenemunde` runs `Coastline.con` + **6 `Ocean1..6.con`**; `Telemark` runs `Island_Shore` + `Island_Shore2` + `Harbor_waves`), and set **`volume 10`** in `Ocean1..6.ssc` (vs. `0.6` in earlier maps).

---

## 5. Animations, Textures, Sound & Menu Deltas (`XPack2/Archives/`)

- **`Animations.rfa`** (`384` files: `355` `.baf`, `12` `.ske`, `8` `.skn`, `7` `.con`, `2` `.inc`):
  - Clean `*Mod.inc`/`*Mod.con` hooks (`BrenLMG`, `Stengun`, `Gewehr42` in `multiShotWeaponsMod.inc`; `CommandoKnife`, `EliteKnife`, `Gewehr43_zf4`, `Shotgun`, `K98RifleGrenade` in `singleShotWeaponsMod.inc`).
  - **`AnimationStatesRocketeering.con`**: Reuses vanilla parachute clips (`3PParachuteGlideLower.baf` & `3PParachuteGroundLower/Upper.baf` + `c_SstParachuteLand`) for `Lb_RocketeeringIdle` and `Lb/Ub_RocketeeringHitGround`.
  - **`AnimationStatesShootMod.CON`**: Introduces **`AnimationStateMachine.addRandomTransition`** across **5 randomized knife-slash animations** (`Ub_AltFireCommandoKnife1..5`, clips `A..E`).
- **`Texture.rfa`** (`682` files): Adds the **`Winter/` (`330` `.dds`)** snow-camo theater folder + **`British/` (`17`)**.
- **`sound.rfa`** (`485` files: `480` `.wav` + `5` `.sfk`, root only — no new `@Language` folders).
- **`Menu.rfa`** (`70` files): Only overrides **`Menu/CreditsMenu`** and **`Menu/MainLogo`** — confirming vanilla v1.61's `Menu/InGame` already contains the compiled HUD support for `ObjectiveMode`, `SonarObject` radar, `RocketPack`, and `InverseHeatBar`!
- **`StandardMesh.rfa`** (`883` files), **`TreeMesh.rfa`** (`31` files), **`AIMeshes.rfa`** (`75` files).
