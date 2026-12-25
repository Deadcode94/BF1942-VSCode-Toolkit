# XPack1 — The Road to Rome (Delta Reference)

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Archive-verified delta analysis of DICE's first official expansion, **`Mods/XPack1/`** (*The Road to Rome*, v1.6), documenting everything it adds or overrides on top of the vanilla `Mods/bf1942/` baseline.
>
> **Vanilla baseline:** [../../vanilla-bf1942/01-architecture-and-archives.md](../../vanilla-bf1942/01-architecture-and-archives.md) through [09-ui-fonts-and-localization.md](../../vanilla-bf1942/09-ui-fonts-and-localization.md).

---

## 1. Mod Architecture, Cascade & Archive Deltas

- **Mod Cascade (`Mods/XPack1/Init.con`)**:
  ```con
  game.CustomGameName XPack1
  game.addModPath Mods/XPack1/
  game.addModPath Mods/BF1942/
  game.setCustomGameVersion 1.6
  ```
- **Custom Bink Music Hook (`Init.con`)**: XPack1 demonstrates the 6 official engine commands for overriding streaming `.bik` music per UI/match state:
  - `Game.setMenuMusicFilename "music/slaughter4.bik"`
  - `Game.setLoadMusicFilename "music/vehicle4.bik"`
  - `Game.setWinMusicFilename "music/vehicle3.bik"`
  - `Game.setLoseMusicFilename "music/menu.bik"`
  - `Game.setCampaignLoseMusicFilename "music/theme2.bik"`
  - `Game.setDebriefingMusicFilename "music/briefing.bik"`
- **`Game.rfa/Startup.con`**: Plays EA/DICE/Intro `.bik` movies plus `Mods/XPack1/Movies/legal.bik`.
- **Archive Inventory (`Mods/XPack1/Archives/`)**:
  - `objects.rfa` (9 vehicles, 4 handweapons, 6 item/kit folders, 2 soldiers, Italy/Common buildings)
  - `Bf1942/Game.rfa` (`14` files: `Startup.con`, `materialManagerSettings.con`, `FrenchNames.con`, `ItalianNames.con`, and `10` new `damage_system/*.con` scripts)
  - `Animations.rfa` (pure `*Mod.con`/`*Mod.inc` hooks — zero vanilla overwrites!)
  - `Sound.rfa` (`1,017` `.wav` files across `11khz`/`22khz`/`44khz`, adding **`French/`** [`116`] and **`Italian/`** [`116`] voice folders + `107` shared SFX)
  - `StandardMesh.rfa` (`513` files: `257` `.sm` + `256` `.rs`)
  - `Texture.rfa` (`269` `.dds` files: `214` root + **`ItalyBritts/`** [`27`], **`French/`** [`14`], **`Italy/`** [`14`] theater override folders)
  - `TreeMesh.rfa` (`12` files: `6` `.tm` + `6` `.dds` Mediterranean foliage)
  - `AIMeshes.rfa` (`72` files: `36` `.sm` + `36` `.rs`)
  - `Menu.rfa` (`35` files: `1` compiled screen, `30` `.dds`, `4` `.tga`) + `menu_001.rfa` (`2` `.dds`).
- **Engine & Override Diff vs. Vanilla (Exact Scan)**:
  - **0 new `ObjectTemplate` classes**, **0 new `EngineType`s**, and **only 2 commands** used in `objects.rfa` that never appeared in vanilla `Objects.rfa`/`Game.rfa`/`animations.rfa`: **`ObjectTemplate.setWeaponLink 3`** (links primary rifle + alt-fire bayonet cooldown on `K98Bayonet`/`No4Bayonet`) and `ObjectTemplate.triggerRadius 10` (used inside `Objects/Effects/e_SmokeIdleXpack/Sounds/`).
  - **Only 3 vanilla files overridden across the entire expansion** (all inside `Game.rfa`, zero overrides in `Objects.rfa` or `Animations.rfa`): `Startup.con`, `materialManagerSettings.con`, and `damage_system/AT.con`.
  - Engine-wise, XPack1 is a **textbook clean additive mod** rather than a new engine paradigm; its main modding lessons are the `Init.con` music API, the `*Mod.con`/`*Mod.inc` animation hooks, the `setWeaponLink` + child `FireArms` alt-fire bayonet pattern, new `VTATGun`/`VTTankHunter`/`VTArmoredCar` HUD enums, and coastal `AreaObject` wave polylines.

---

## 2. Materials & Damage System Deltas (`Game.rfa`)

XPack1 overrides `Bf1942/Game/materialManagerSettings.con` by running all 35 vanilla `damage_system/*` + `Collision_Armor/*` scripts first, then appending **10 new `damage_system/*.con` files** that allocate **14 new attack material IDs (`121`–`134`)** and activate **`257`** (`Bayonet`):

| `damage_system/` Script | Direct Material (`materialDamage`) | Splash `material2` (`materialDamage`) | Weapon / Vehicle |
| :--- | :---: | :---: | :--- |
| `Grant_Gun.con` | `121` (`8`) | `130` (`10`) | M3 Grant 75mm hull cannon |
| `Grant_MG.con` | `122` (`2.5`) | — | M3 Grant heavy MG (`20`/`10`/`5` mod vs infantry) |
| `Carro_Armato_Gun.con` | `123` (`8`) | `131` (`10`) | Italian M11/39 37mm hull gun |
| `CarroArmato_MG.con` | `124` (`2.5`) | — | M11/39 twin turret MG |
| `M3GMC_gun.con` | **`125` (`13`)** | `132` (`10`) | M3 GMC 75mm halftrack tank destroyer (highest XPack1 AT base damage) |
| `Sturmgeschutz.con` | **`126` (`11`)** | `133` (`10`) | StuG III G 75mm casemate gun |
| `Mosquito.con` | `127` (`4`) | — | De Havilland Mosquito nose 20mm cannons (`10`/`10`/`5` mod vs infantry) |
| `BF110.con` | `128` (`4`) | — | Messerschmitt Bf 110 nose 20mm cannons (`10`/`10`/`5` mod vs infantry) |
| `AT.con` | `129` (`10`) | `134` (`10`) | Pak 40 & 25-pdr AT25 stationary AT guns |
| `bayonet.con` | **`257`** *(defined in vanilla)* | — | K98 & No4 Bayonet stab (`damageMod 4` vs infantry `40`/`41`/`42`, `e_RichoKnifeMetal`) |

*(Note: All XPack1 vehicle cannons share `materialDamage 10` × `damageMod 8` = `80` base splash damage on infantry `40`/`41`/`42`.)*

---

## 3. New Objects, Vehicles, Weapons & Scripting Patterns

### 3.1 Dual-Fire Rifle Bayonets (`K98Bayonet`, `No4Bayonet`) — Child `FireArms` Pattern
XPack1 introduces BF1942's canonical pattern for **secondary/underbarrel/melee attachments on a `HandFireArms`**:
- The primary `HandFireArms` (`K98Bayonet`, `itemIndex 1`, `altFireOnce 1`, `setWeaponLink 3`) attaches a **child `FireArms` template (`K98BayonetStabFireArm`)** directly to itself via `ObjectTemplate.addTemplate`:
  ```con
  ObjectTemplate.create FireArms K98BayonetStabFireArm
  ObjectTemplate.projectileTemplate BayonetProjectile
  ObjectTemplate.projectilePosition 0/0/0
  ObjectTemplate.setInputFire c_PIAltFire
  ObjectTemplate.magSize -1
  ObjectTemplate.altFireOnce 1
  rem *** Time to hurt after stab started
  ObjectTemplate.fireDelay 0.12
  ObjectTemplate.roundOfFire 1.3
  ObjectTemplate.GUIIndex 83
  ObjectTemplate.velocity 50
  ObjectTemplate.fireInCameraDof 1
  ObjectTemplate.loadSoundScript Sounds/K98Bayonet.ssc
  ```
- **Key Mechanics**:
  - `setInputFire c_PIAltFire` binds right-click to the child melee firearm without switching kit slots.
  - **`fireDelay 0.12`** delays the short-range `BayonetProjectile` (`material 257`) by `120ms` to match the lunge animation.
  - **`GUIIndex 83`** gives bayonet kills their own killfeed icon distinct from `K98` (`GUIIndex 6`).
  - The bayonet blade (`K98BayonetObject`) is attached to the `Knife` bone of `K98Bayonet.ske` via `bindToSkeletonPart Knife`.
- **Other HandWeapons**: `Breda` (Italian LMG) and `Stengun` (British/Free French SMG).

### 3.2 New Vehicles (9) & New `VehicleType` / `ToolTipType` Enums
- **Armor & Casemate Tank Destroyers**:
  - **`M3Grant`** (`80` HP, `material 50`, `VTArmoredCar`/`TTArmoredCar`, `hasRestrictedExit 1`): Multi-gunner tank pairing a hull-mounted 75mm cannon with an independently rotating top turret.
  - **`SturmGeschutz`** (`100` HP, `material 50`, **`VTTankHunter`/`TTSturmGeschutz`**, `c_ETTank`, `5` gears): Limited-traverse casemate tank destroyer (gun yaw clamped on a `RotationalBundle` inside the hull rather than a 360° turret).
  - **`M11-39`** (Italian medium/light tank with hull 37mm + turret twin MG) and **`M3GMC`** (Allied 75mm halftrack tank destroyer).
- **Stationary Anti-Tank Emplacements (`VTATGun` / `TTATGun`)**:
  - **`Pak40`** (Axis) and **`AT25`** (Allied 25-pdr): Stationary ground AT guns (`c_SeatShowFullBodySoldier`, `c_SeatIsOutside`, `GUIIndex 19`). *(Not towable in Refractor 1.)*
- **Twin-Engine Heavy Fighters (`Air/Mosquito`, `Air/bf110`)**:
  - Twin wing-mounted engines + paired nose cannons (`addFireArmsPosition 0.12/0.5/3.9` and `-0.12/0.5/3.9`, `magSize 600`, `roundOfFire 10`, `AmmoType 8`) + `DiveBomberBomb` rack (`magSize 4`) + rear gunner seat.
- **Naval**: **`ItLcvp`** (Italian landing craft).
- **Factions & Kits**: `FrenchSoldier` & `ItalianSoldier`, bot name pools (`FrenchNames.con`, `ItalianNames.con`, `128` lines each), and 6 kit/item folders (`FrenchKit`, `ItBritKit`, `ItGerKit`, `ItKit`, `ItUSKit`, `MoreFlags`).

---

## 4. Clean Animation Extension Architecture (`Animations.rfa`)

XPack1 is DICE's textbook demonstration of extending vanilla animations **without replacing `AnimationStates.con`**. Its `Animations.rfa` ships only the official `*Mod.inc` / `*Mod.con` extension hooks:
- `multiShotWeaponsMod.inc`: `copyState2 Stengun v_arg1`, `copyState2 Breda v_arg1`.
- `singleShotWeaponsMod.inc`: `copyState No4Bayonet v_arg1 No4 1.0 No4 1.0`, `copyState K98Bayonet v_arg1 No4 1.0 K98 1.0`.
- `AnimationStatesMod.con`: Adds dedicated alt-fire stab states (`Ub_AltFireNo4Bayonet`, `Ub_LieAltFireNo4Bayonet`, plus `K98Bayonet` equivalents).
- `1pAnimationsTweakingMod.con`, `3pAnimationsTweakingMod.con`, `MiscAnimationsTweakingMod.con`, and `AnimationStatesCameraShakesMod.con` (custom camera recoil shakes for `Breda` and `Stengun`).

---

## 5. Official XPack1 Levels (6 Italian Campaign Maps) & Coastal Audio Polylines

All 6 official XPack1 maps ship full **6-mode support** (`Conquest`, `CTF`, `TDM`, `Coop`, `SinglePlayerAllied`, `SinglePlayerAxis`), full **AI & Pathfinding**, and **zero level-local custom `Objects/`** (all new assets live cleanly in `XPack1/Archives/objects.rfa`).

| Map | Layers | WorldSize (Scale / WaterY) | ViewDist (CombatArea) | Team 1 vs Team 2 (`AltTex`) | Tickets (Loss/m) | CPs (`areaValue`) | MapType | AI SAs & SearchMaps | Ambient Sound Scripts |
| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: | :--- | :--- |
| **Anzio** | `base, _003` | `2048` (`0.6` / `24`) | `300` (`512 768 1280 1280`) | `Italian` vs `US` (`Italy`) | `100/100` (`15/15`) | `6` (`6×25`) | `ASSAULT` | `6` (`Tank0`, `Inf1`, `LC3`) | `Anzio_river`, `Crane_chains`, `Harbor_waves`, `Seagulls` |
| **Baytown** | `base, _003` | `2048` (`0.6` / `50`) | `300` (`512 256 1280 1280`) | `Italian` vs `British` (`ItalyBritts`) | `200/200` (`15/15`) | `6` (`7×25` tpl) | `ASSAULT` | `8` (all 5 incl. `Boat2`/`LC3`) | **`Coastline`**, `Top_Hill`, `Crickets`, `Seagulls`, `BirdinTree` |
| **Cassino** | `base, _003` | `1024` (`0.6` / `72`) | `250` (`128 128 896 896`) | `German` vs `French` (`French`) | `50/80` (`30/10`) | `6` (`0 + 5×20`) | `HEADON` | `7` (`Tank0`, `Inf1`) | `Thunder.ssc` (storm ambience!) |
| **Husky** | `base, _003` | `2048` (`0.35` / `17`) | `300` (`512 512 1280 1280`) | `Italian` vs `British` (`ItalyBritts`) | `100/150` (`100/10`) | `6` (`0 + 5×20`) | `ASSAULT` | `7` (all 5 incl. `Boat2`/`LC3`) | **`Coastline`**, `Church_Bell`, `WaterUnderBridge`, `WindyBridge`, *(commented `easter.con`!)* |
| **Salerno** | `base, _001, _003` | `1024` (`0.6` / `73`) | `450` (`-`) | `German` vs `US` (`Italy`) | `100/100` (`15/15`) | `5` (`2×0 + 3×50`) | `HEADON` | `7` (`Tank0`, `Inf1`, `Car4`) | `Birds_and_Trees`, `River_Salerno`, `Top_Hill`, `hilfe.con` |
| **Santo_Croce** | `base, _003` | `2048` (`0.6` / `10`) | `500` (`264 264 1520 1520`) | `German` vs `French` (`French`) | `100/100` (`15/15`) | `9` (`2×0 + 7×30`) | `HEADON` | `9` (`Tank0`, `Inf1`, `Car4`) | `River_SantoCroce` |

### 5.1 Shoreline / Coastline Wave Sound System (`Coastline.con` + `Coastline.ssc`)
XPack1 significantly upgrades BF1942's level soundscapes over vanilla—notably introducing **shoreline ocean wave polylines** on `Baytown`, `Husky` (`Coastline.con`), and `Anzio` (`Harbor_waves.con`):
- Each map traces the shoreline contour with an **`AreaObject` polyline** (`addLinePoint x/z`) loaded from `Sounds/Environment.con`:
  ```con
  rem *** Baytown Coastline 1 ***
  ObjectTemplate.create AreaObject Baytowncoastline_1
  ObjectTemplate.saveInSeparateFile 1
  ObjectTemplate.loadSoundScript Coastline.ssc
  ObjectTemplate.triggerRadius 35
  ObjectTemplate.addLinePoint 0/0
  ObjectTemplate.addLinePoint 0.512085/11.0695
  ObjectTemplate.addLinePoint -7.82251/34.9236
  ...
  ```
- `Coastline.ssc` loops `@ROOT/Sound/@RTD/Water_waves.wav` (`minDistance 8`, `volume .6`, `randomStartPitch 0.3 / 0.08`, `priority -10`) with a `Distance` `Ramp` fade from `8m` to `30m` (`param 8`, `param 30`, `param 1`, `param -1`). Because `AreaObject` evaluates distance to the nearest segment of the polyline, walking anywhere along the coast produces smooth, localized wave splashing!
- *(Fun XPack1 detail: `Husky` also ships an unused `easter.con`/`easter.ssc` `AreaObject` looping `underground.wav` with a tiny `0.3–1.2m` distance fade, commented out in `Environment.con` as `rem run easter.con`.)*
