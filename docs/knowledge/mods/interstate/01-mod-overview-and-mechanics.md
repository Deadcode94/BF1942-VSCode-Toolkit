# Interstate '82 — Base Mod Architecture, Physics & Core Mechanics (Part 1)

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Archive-verified delta analysis of **`Mods/interstate/`** (*Interstate '82*, v1.8 — `"Shoot or Race"`) covering its archive layout, `game.rfa` MaterialManager driving-physics overhaul, soldier tweaks, all `29` core vehicles + `8` trigger utility templates, breakthrough base-mod engineering (3-stage parallelogram oleopneumatic hydraulics, `setHullHeight 300000` blimp hover, 6-engine helicopter flight model, recoil-spun snowboard, rail-sliding cablecar, `destroy`/`breakfence`/`carammo` trigger primitives), handweapons/kits, animations, sound, and UI.
>
> **Companion files:**
> - [./02-level-mechanics-and-patterns.md](./02-level-mechanics-and-patterns.md) — Advanced level-embedded mechanics across 117 Interstate maps
> - [../../vanilla-bf1942/02-objects-and-archetypes.md](../../vanilla-bf1942/02-objects-and-archetypes.md) — Vanilla BF1942 vehicles, weapons & physics baseline
> - [../../vanilla-bf1942/03-materials-and-damage.md](../../vanilla-bf1942/03-materials-and-damage.md) — Vanilla BF1942 `MaterialManager` baseline
> - [../xpack2/01-vehicles-and-mechanics.md](../xpack2/01-vehicles-and-mechanics.md) — XPack2 engine commands reused by Interstate

---

## 1. Mod Cascade, Archive Footprint & Engine Diff

### 1.1 Mod Cascade (`Mods/interstate/Init.con`)
```con
game.setCustomGameName interstate
game.addModPath Mods/interstate/
game.addModPath Mods/bf1942/
game.setCustomGameVersion 1.8
game.setCustomGameUrl "http://www.bf1982.com"
game.setCustomGameInfo "Shoot or Race"
```
Interstate '82 cascades directly onto vanilla `Mods/bf1942/` (not `XPack1`/`XPack2`), overriding all 6 `Game.set*MusicFilename` Bink slots (`slaughter4.bik`, `vehicle4.bik`, `vehicle3.bik`, `menu.bik`, `theme2.bik`, `briefing.bik`).

### 1.2 Archive Footprint (`Mods/interstate/Archives/`)

| Archive / File | Size | Contents & Notes |
| :--- | :-: | :--- |
| **`objects.rfa`** | `3.34 MB` | `1,856` files (`1,246` `.con`, `605` `.ssc`, `2` `.inc`): `29` vehicles (`6` Air, `21` Land, `2` Sea), `8` `Vehicles/trigger/*`, `208` Buildings/stunt props, `35` HandWeapons, `12` Items/Kits, `8` Soldiers, `34` Effects, `17` `move_files` gibs. |
| **`bf1942/game.rfa`** | `0.91 MB` | `60` files: full `MaterialManager` driving/collision overhaul, `damage_system/*` (including `throwknife.con`), `GlobalSpawnGroups.con` (`64`–`72+`), `ScoreManagerSettings*`, `AI*`. |
| **`animations.rfa`** | `2.05 MB` | `510` files (`469` `.baf`, `14` `.skn`, `11` `.con`, `9` `.ske`, `2` `.inc`): adds `french.ske`, `m82.ske`, `shotgun.ske`, `snowmobile_track.ske`, `tnt.ske`, `CommandoKnife.ske`/`eliteknife.ske`, plus `*Mod.con` hooks (`AnimationStatesMod.con`, `animationstatesshootmod.con`, `miscanimationstweakingmod.con`, `3pAnimationsTweaking2.con`). |
| **`sound.rfa`** | `226.04 MB` | `722` files: full `22khz` + `44kHz` `English` (`116` each) and `USEnglish` (`116` each) custom radio voices, jet soundbanks (`Mirage2000-5`, `Rafale`, `SU37`), engines, sirens, and weapon audio. |
| **`standardmesh.rfa`** | `58.52 MB` | Custom cars, stunt tracks (`stunt_*`), modern aircraft, buildings, weapons, and `.rs` shaders (`0` `.bik` shader refs in base archive). |
| **`texture.rfa`** | `126.38 MB` | Custom vehicle/prop/terrain DDS textures. |
| **`menu.rfa`** | `8.75 MB` | `291` files (`264` `.dds`, `22` `.db`, compiled `InGame` / `CreditsMenu` screens). |
| **`lexiconAll.dat`** | `1.75 MB` | Standard binary lexicon (`1,455` rows × `9` language columns, vs vanilla's `1,693 × 9`). |
| **`movies/` & `music/`** | ~`340 MB` | Loose `.bik` UI/background videos and `music/discobuilding/track1..6.{bik,wav}` + `disco_fever.rfa`. |

### 1.3 Engine Command Diff vs. Vanilla `Objects.rfa`
Across all `1,246` `.con` files in `Mods/interstate/Archives/objects.rfa`, only **3 commands** appear that were never used in vanilla `Objects.rfa` (all native to the v1.6 Refractor 1 binary):
1. **`GeometryTemplate.scale`** *(also used in XPack2)* — scales weapon/prop geometry cleanly.
2. **`ObjectTemplate.setBlastAmmoCount`** *(also used in XPack2)* — powers the `r332` double-barreled shotgun.
3. **`ObjectTemplate.setAutomaticRollStabilization`** — keeps `blimp`'s yaw engine (`blimpcopterEnginerightleft`) level in flight.

---

## 2. `game.rfa` Physics & Material Overhaul (How BF1942 Becomes a Stunt Racer)

Vanilla BF1942's `MaterialManager` was tuned for heavy, slow WWII jeeps and tanks (`materialResistance` `0.04`–`0.10`, fragile aircraft crash multipliers). Interstate's `bf1942/game.rfa` rewrites **`18` material definitions** and **`332` `damageMod` cells** without adding any new material IDs beyond vanilla's `257`:

### 2.1 Surface Friction, Rolling Resistance & Hull Elasticity Diff

| Material ID | Surface / Role | Vanilla (`fric` / `elas` / `res`) | Interstate '82 (`fric` / `elas` / `res`) | Gameplay Effect |
| :-: | :--- | :-: | :-: | :--- |
| **`2`** | Dirt / Grass | `0.8` / `0` / `0.06` | **`0.9` / `0` / `0.01`** | 6× lower rolling drag; fast off-road racing. |
| **`3`** | Loose Dirt | `0.8` / `0` / `0.08` | **`0.75` / `0` / `0.015`** | Controlled drift with minimal speed loss. |
| **`4`** | Gravel | `1.0` / `0` / `0.04` | **`1.1` / `0` / `0.02`** | Grippier rally gravel. |
| **`6`–`7`** | Mud / Snow | `0.5` / `0` / `0.08–0.1` | **`1.0` / `0` / `0.04`** | Twice the traction, half the drag. |
| **`9`** | Frozen / Snow | `dmg 30`, `res 0.05` | **`dmg 15`**, `fric 0.8`, **`res 0.01`** | Halved crash damage, fast snow speed. |
| **`11`** | Slippery Sand / Ice | `0.8` / `0` / `0.04` | **`0.3` / `0.1` / `0.65`** | Ultra-low grip + slight bounce + heavy bogging. |
| **`12`** | Rock | `0.6` / `0` / `0.01` | **`1.6` / `0` / `0.025`** | High cliff/ramp climbing grip. |
| **`13`–`14`** | Stone / Hard Gravel | `1.0` / `0` / `0.02` | **`1.4` / `0` / `0.01`** | High-speed hardpack traction. |
| **`15`** | Asphalt / Road | `1.1` / `0` / `0.01` | **`2.0` / `0` / `0.005`** | Nearly 2× cornering grip and half rolling drag! |
| **`92`–`93`** | Static Road / Bridge | *(default)* | **`2.0` / `0` / `0.01`** | Matches asphalt grip on static stunt tracks/bridges. |
| **`45`** | **Light Vehicle Armor** | `dmg 1`, *(default elas)* | **`materialElasticity -1`** | Signature Interstate stunt-car hull bounce/contact feel! |
| **`228`** | 20 mm Autocannon | `materialDamage 5` | **`5.5`** | Tuned car-mounted autocannon lethality. |
| **`257`** | Thrown Knife (`throwknife.con`) | `materialDamage 12` | **`4`** (`×10` head/torso = `40` dmg) | Rebalanced thrown `combatknife`. |

### 2.2 Collision & Soldier Tweaks
- **Terrain-impact survival (`332` changed cells):** Aircraft (`defGroup 60`) vs. terrain (`attGroup 0`/`1`) `damageMod` is slashed from **`5` → `0.01`** (500× reduction!) so stunt landings, hard drops, and ramps don't instantly detonate vehicles.
- **Soldier physics (`Objects/Soldiers/Common/CommonSoldierData.inc`):**
  - `ObjectTemplate.mass`: `100 → 60` (lighter body) with `explosionForceMod`: `75 → 40.0` (prevents excessive launch from lighter mass).
  - `ObjectTemplate.SpeedMod`: `0.5 → 0.3` (less roadkill/collision sensitivity).
  - `ObjectTemplate.WaterDamageDelay`: `90 → 30` (faster drowning).
  - `ObjectTemplate.disarmMinesDistance`: `2.0 → 0` (disables picking up road mines).
  - Randomized 1970s/80s character heads: `BritSoldierComplexHead` uses `ObjectTemplate.setRandomGeometries 15`.

---

## 3. Core Vehicle Roster (`29` Vehicles in `objects.rfa`)

### 3.1 Land Vehicles (`21` Folders)

| Vehicle | HP | Mass | Drag | Engine (`Type` / `Torque` / `Diff` / `Gears`) | Weapons & Special Mechanics |
| :--- | :-: | :-: | :-: | :--- | :--- |
| **`stratos`** (`vigilight`/`kinglight`/`vigi`/`king`) | `125` | `1,200` | `1.0` | `c_ETCar` / `25` / `10` / `6` | **3-stage Hydraulics**, dual `stratosjumper` (`fireingForce 20`), `stratosNO2` (`50`), `SubData`. |
| **`dsb70`** (`dbs70`/`dbsvigi`/`dbsking`/`*light`) | `100`–`125` | `1,200` | `1.0` | `c_ETCar` / `25` / `12` / `5` | **Hydraulics**, `dbsMG`, `dbsfire` flamethrower, `dbsjumper` (`20`), `dbsNO2` (`50`). |
| **`f330`** | `100` | `1,200` | `1.0` | `c_ETCar` / `25` / `10` / `6` | **Hydraulics**, `canonlaser` (`gravityModifier 0`), `f330fire` flamethrower. |
| **`miura`** / **`policemiura`** | `100` / `125` | `1,200` | `1.0` | `c_ETCar` / `25` / `10` / `6` | **Hydraulics**, `policemiuraMG`, `miurafire` flamethrower. |
| **`monsterking`** | `170` | `15,000` | `1.5` | `c_ETCar` / `25` / `10` / `6` | **Hydraulics**, `monsterkingjumperup` (`20`), `monsterkingjumperdown` (`20`), `monsterkingNO2` (`50`). |
| **`buggy`** (`red`/`blue`/`green`/`yellow`) | `75` | `1,200` | `1.0` | `c_ETCar` (`20`/`10`/`5`) + **`c_ETPlane` `engine_turbo`** | **Hydraulics** + jet-plane turbo thruster! |
| **`AlpineA110`** | `100` | `1,200` | `1.5` | `c_ETCar` / `25` / `10` / `5` | `alpineMG`, `InterstateRocket` launcher (`30`), `AlpineA110jumper` (`20`), `DestroyerSonar` radar. |
| **`mangusta`** | `100` | `1,200` | `1.5` | `c_ETCar` / `25` / `10` / `5` | `mangustarocketlauncher` (`InterstateRocket`, `30`), `mangustajumper` (`20`), radar. |
| **`CamaroZ28`** | `100` | `1,200` | `1.5` | `c_ETCar` / `25` / `10` / `4` | `CamaroZ28MG`, `CamaroZ28NO2` (`50`), radar. |
| **`delorean`** | `100` | `1,200` | `1.5` | `c_ETCar` / `22` / `10` / `5` | `deloreanMG`, `deloreanNO2` (`50`), radar. |
| **`f250`** | `90` | `1,200` | `1.5` | `c_ETCar` / `25` / `10` / `4` | `f25020mm` autocannon, `f250NO2` (`50`), radar. |
| **`cobra`** | `125` | `1,200` | `1.5` | `c_ETCar` / `25` / `10` / `4` | `cobramg360` turret, rear `cobralandmine` dropper, radar. |
| **`mustangGT`** | `100` | `1,200` | `1.5` | `c_ETCar` / `20` / `10` / `4` | `mustanggt20mm`, rear `mustanggtlandmine` dropper, radar. |
| **`corvette`** / **`policecorvette`** | `100` / `125` | `1,200` | `1.5` | `c_ETCar` / `25` / `10` / `4` | `corvette20mm` or front+rear MGs + `policesiren` (`c_PIAltFire`), radar. |
| **`RedLightning`** | `170` | `15,000` | `1.0` | **`c_ETCar` (`10.5`/`7`/`5`) + `c_ETShip` (`10`/`1`)** | Amphibious monster truck with independent `Frontjumper` (`c_PIFire`) & `Rearjumper` (`c_PIAltFire`)! |
| **`snowboard`** (`snowboardblue`) | `50` | `1,200` | `0.1` | `c_ETCar` / `1.5` / `7` / `5` | Recoil mid-air trick thrusters (`snowboardturnleftright` & `updown`, `fireingForce 15`), `c_CGProjectiles`. |
| **`cablecar`** | `500` | `2,500` | `0.1` | `c_ETCar` / `1.5` / `7` / `5` | 4× tight `sliderdebug` `c_PGFEngineGrip` springs (`strength 24`), `c_CGProjectiles`. |
| **`snowmobile`** / **`snowmobilemg`** | `50` | `1,200` | `1.0` | **`c_ETTank`** (`19`–`20` / `10` / `5`) | Tracked snowmobiles (`snowmobile_track.ske`). |
| **`Willy`** | `50` | `2,500` | `1.5` | `c_ETCar` / `10.5` / `7` / `5` | Stock-style baseline jeep. |
| **`InterstateRocket`** | — | — | — | `c_ETRocket` (`5000` / `300`) | Shared unguided car-rocket projectile template. |

### 3.2 Air & Sea Vehicles (`8` Folders)

| Vehicle | HP | Mass | Drag | Propulsion Architecture | Weapons & Special Mechanics |
| :--- | :-: | :-: | :-: | :--- | :--- |
| **`Air/Dauphin2_USCG`** | `75` | `6,000` | `5.0` | **6× `c_ETPlane` engines** (`Stationary`, `Upward`, `Yaw`, `Pitch`, `tailrotorDecorative`, `gearEngine`) + `BodyWingVertical` (`WingLift 4.91`) | Full 3-seat BF1942 helicopter flight model + retractable `LandingGear`. |
| **`Air/blimp`** | `100,000` | `16,000` | `5.0` | **3× orthogonal `c_ETPlane` engines** (`forward`, `updown`, `rightleft`) + **`FloatingBundle` `setHullHeight 300000`** | Hovering skyship (`AutomaticRollStabilization 1`), `ParacarRack` parachute vehicle dropper (`B17ParaTank`). |
| **`Air/Cessna`** | `130` | `1,500` | `0.05` | 1× `c_ETPlane` (`15` / `5`) | 2-seat light plane with `cessnalandmine` dropper. |
| **`Air/Mirage2000-5`** | `120` | `12,000` | `0.1` | 2× `c_ETPlane` (`M20005Engine` + `EngineTrust`) | `DEFA_554` 30 mm (`vel 1000`, `ROF 30`, `mat 501`), `Magic2` (`c_PIAltFire`), **`MICA` (`c_PIThirdFire`)**, radar. |
| **`Air/RafaleC`** | `120` | `14,000` | `0.1` | 3× `c_ETPlane` (`Main` + `Left`/`Right`) | `DEFA_30M_791`, `Magic2` (`c_PIAltFire`), **`MICA` (`c_PIThirdFire`)**, radar. |
| **`Air/SU37`** | `130` | `12,000` | `0.1` | 3× `c_ETPlane` (`Main` + `Left`/`Right`) | `GSh_301` 30 mm, `AA11_Archer` (`c_PIAltFire`), radar. |
| **`sea/speedboat`** / **`Lcvp`** | `150` | `30,000` | `0.488` | `c_ETShip` (`6`/`2.5` & `5`/`2.2`) | 4-seat boats with spinning propellers (`Lcvp` retains vanilla hull base). |

---

## 4. Signature Base-Mod Refractor 1 Engineering Breakthroughs

### 4.1 3-Stage Parallelogram "Oleopneumatic" Hydraulics (`stratos`, `dsb70`, `f330`, `miura`, `monsterking`, `buggy`)
Refractor 1 has no linear/prismatic joints—only rotational ones (`RotationalBundle`). Interstate achieves **pure vertical ride-height hydraulics with zero wheel tilt** by chaining **3 `RotationalBundle`s** (`*oleopneumatic1` → `2` → `3` → `*Engine`) all bound to `setInputToPitch c_PIPitch`:
```con
rem Stage 1 (at 0/0/0):   0° to +10°  (MaxSpeed 0/45/0, Accel 0/1000/0),  child Stage 2 at 0/0/0.5
rem Stage 2 (at 0/0/0.5): 0° to -20°  (MaxSpeed 0/90/0, Accel 0/-2000/0), child Stage 3 at 0/0/0
rem Stage 3 (at 0/0/0):   0° to +10°  (MaxSpeed 0/45/0, Accel 0/1000/0),  child Engine  at 0/0/-0.5
```
Because the three rotations sum to `+10° + (-20°) + (+10°) = 0°` while the two `0.5 m` lever arms fold and unfold in opposite Z directions, the entire wheel/engine assembly translates cleanly up and down (`±0.17 m`) while keeping the chassis and tires completely level, accompanied by `Sounds/dai_Ramp.ssc`.

### 4.2 Mid-Air Hovering Blimp via `FloatingBundle` `setHullHeight 300000` (`Air/blimp`)
Instead of fighting gravity with tricky lift wings, `blimp/Physics.con` exploits `FloatingBundle` water buoyancy:
```con
ObjectTemplate.create FloatingBundle blimpBodyWing1
ObjectTemplate.setHullHeight 300000
ObjectTemplate.setFloatMaxLift 2
ObjectTemplate.setFloatMinLift 2
ObjectTemplate.setDragModifier 0
```
Setting `HullHeight` to **300 km** keeps the engine's buoyancy calculation permanently active at any playable altitude, producing effortless neutral buoyancy while three orthogonal `c_ETPlane` engines handle forward/reverse (`c_PIThrottle`), vertical climb/dive, and yaw (`c_PIYaw` + `setAutomaticRollStabilization 1`).

### 4.3 Multi-Engine Helicopter Flight Model (`Air/Dauphin2_USCG`)
Long before DICE's hidden `Flettner` in XPack2, Interstate built a full 6-engine `c_ETPlane` helicopter:
- **`StationaryEngine`** (`MinRotation 200`, `MaxRotation 500`, `AutomaticReset 0`, `torque 7`): constantly spins the rotor at idle lift so the helicopter doesn't drop like a stone.
- **`UpwardEngine`** (`torque 60`, `c_PIThrottle`, `AutomaticReset 1`): collective climb/descend thrust.
- **`YawEngine`** (`c_PIYaw`, `Accel 5000`) & **`PitchEngine`**: dedicated attitude-control thrusters, paired with `BodyWingVertical` (`WingLift 4.91`) and cosmetic `tailrotorDecorative` / `gearEngine`.

### 4.4 `submarineData` + `DestroyerSonar` on Land Cars
Nearly every Interstate car sets `ObjectTemplate.submarineData 0.02 0.03 5 0 0 1 10` (borrowed from submarine buoyancy/stabilization parameters), and combat cars (`AlpineA110`, `CamaroZ28`, `cobra`, `corvette`, `delorean`, `f250`, `mangusta`, `mustangGT`) mount `sonarPos 1` + `DestroyerSonar` so players get an active minimap vehicle radar sweep.

### 4.5 Mid-Air Stunt Snowboard & Cablecar Slider
- **`snowboard`:** Ultra-low `drag 0.1` + gentle `torque 1.5` for downhill gliding, plus two off-center recoil-only `FireArms` (`snowboardturnleftright` on `c_PIFire`, `snowboardturnupdown` on `c_PIAltFire`, `fireingForce 15`, `recoilSize 14`) that apply torque impulses to spin and flip in mid-air!
- **`cablecar`:** Four tightly grouped (`±0.2` X, `±0.4` Z) `sliderdebug` `Spring`s (`c_PGFEngineGrip`, `strength 24`, `drag 0.1`, `c_CGProjectiles`) designed to slide along aerial cable meshes.

### 4.6 The 8 `Objects/Vehicles/trigger/` Primitives (Origin of Interstate Level Hacks)
Many signature patterns seen across community maps in [./02-level-mechanics-and-patterns.md](./02-level-mechanics-and-patterns.md) originate right here in `objects.rfa/Objects/Vehicles/trigger/`:

| Trigger Template | Class & Key Config | Purpose |
| :--- | :--- | :--- |
| **`destroy`** (`destroyeverything`) | `SupplyDepot` (`radius 10`, `workOnVehicles 1`, `workOnSoldiers 1`, **`setHealth -1 -1000 0`**, **`addVehicleType breakfence -1 -1000 0`**) | **Origin of negative-`SupplyDepot` kill zones**: destroys players and `breakfence` gates entering the sphere. |
| **`breakfence`** | `PlayerControlObject` (`hitpoints 60000`, `criticalDamage 60000`, `hpLostWhileCriticalDamage 1000`, `c_CGProjectiles`, wreck `geometry nothing`) | **60-second self-destructing race start gate** (`60000 / 1000 = 60 s`) that vanishes cleanly when destroyed. |
| **`carammo`** (`carinternalammo`) | `SupplyDepot` (`radius 1`, `workOnSoldiers 1`, `addAmmoType 1/2/3`) | Mounted inside vehicles to continuously resupply seated passengers' infantry weapons. |
| **`boulder`** | `SimpleObject` (`mass 5000`, `hasMobilePhysics 1`, `hitPoints 60`, `criticalDamage 60`, `hpLostWhileCriticalDamage 20`) | Rolling physics obstacle that self-destructs 3 s after spawning. |
| **`effect_rain`** | `Bundle` (`geometry nothing` + `e_raineffect`) | Drop-in localized rain emitter prop. |
| **`soundcrowd` / `soundforest` / `soundwind`** | `SimpleObject` (`geometry nothing`, `HasCollisionPhysics 0`, `.ssc` loop) | Invisible point ambient sound emitters. |

---

## 5. HandWeapons, Kits, Buildings & Animations

### 5.1 Custom HandWeapons (`Objects/HandWeapons/`)
Alongside overridden vanilla WWII templates, Interstate ships **8 signature modern/arcade handweapons**:

| Weapon | Slot (`itemIndex`) | Mag / Mags | Velocity | ROF | Reload | Notable Mechanics |
| :--- | :-: | :-: | :-: | :-: | :-: | :--- |
| **`combatknife`** | `1` | `20` / `1` | `30` | `2` | `1 s` | Dual-mode stab/throw (`c_PIAltFire`, `mat 210` / `257`, `CommandoKnife.ske` + `AddChild 1` spinning mesh). |
| **`beretta`** | `2` | `12` / `7` | `400` | `6` | `4 s` | Semi-auto pistol (`coltProjectile`). |
| **`deserteagle`** | `2` | `7` / `7` | `400` | `6` | `4 s` | Heavy pistol (`coltProjectile`). |
| **`ak74`** | `5` | `30` / `5` | `1,000` | `9` | `3.8 s` | Assault rifle (`sg44Projectile`). |
| **`m16`** | `5` | `20` / `5` | `1,000` | `10` | `3.8 s` | Fast-ROF assault rifle (`sg44Projectile`). |
| **`m79`** | `5` | `1` / `5` | `100` | `6` | `4 s` | Grenade launcher firing **`ShermanProjectile`** with **`fireingForce 90`** (infantry rocket-jump recoil!). |
| **`m82`** | `5` | `10` / `5` | `1,000` | `1.5` | `3.6 s` | Semi-auto .50 BMG anti-materiel rifle (`m82.ske`, `m82Projectile`). |
| **`r332`** | `5` | `2` / `20` | `200` | `10` | `3 s` | Double-barreled shotgun using XPack2's **`setBlastAmmoCount`** + **7 angled `addFireArmsPosition` barrels** (`shotgun.ske`). |

### 5.2 Racing Kits & Cosmetic `KitPart`s (`Objects/Items/`)
- **`noweapon` (`noweaponred`, `noweaponblack`, `noweaponpurple`, `noweaponyellow`):** Race-only kits stripping firearms—leaving `combatknife`, `GrenadeAllies`, `Binoculars`, and `Repairpack`—plus color-coded `glasses_*` `KitPart`s (and `afro` hair on themed kits).
- **Combat kits (`BritKit`, `USKit`, etc.):** Equip the modern Interstate arsenal (`deserteagle`/`beretta`, `ak74`/`m16`/`m79`/`m82`/`r332`, `ExpPack` TNT with `tnt.ske`).

### 5.3 Core Buildings & Stunt Kit (`208` Folders in `Objects/Buildings/`)
- **Modular stunt-track kit:** `stunt_flat`, `stunt_flat_45`, `stunt_flaturn90`, `stunt_large`, `stunt_narrow`, `stunt_levelhigh`, `stunt_levellow`, `stunt_demiloop`, `stunt_loop`, `stunt_tube`, `stunt_tubeturn`, `stunt_turn90`, `stunt_twist`, `stunt_twist90`, `tunnelrock*`, `ramp1`/`rampwood`, `track*`.
- **Utility buildings:** `gasstation` (`SupplyDepot CarRepairpoint5`, `radius 5`, whitelisting 30+ vanilla & Interstate vehicles), base `carwasher` (reuses `CarRepairpoint5`—later upgraded into ApacheThunder's animated 1 HP PCO version in levels), `disco` (`disco_light_facet` spinning at `15/0/0`), `carsale_spinner*`, `windmillfarm_windmill`, `arenableecher*`, `crowd`/`crowd2`.

### 5.4 Animations (`animations.rfa`)
Uses vanilla's `*Mod.con` hook architecture (`AnimationStatesMod.con` `811` lines, `animationstatesshootmod.con` `114` lines, `miscanimationstweakingmod.con`, `3pAnimationsTweaking2.con` `1,142` lines) to wire XPack2-style `addRandomTransition` 5-variant throwing-knife animations (`Ub_AltFireCommandoKnife1..5`, cloned onto `EliteKnife` and `combatknife` via `copyState2`) and tune 1P/3P weapon fire/reload speeds for the Interstate arsenal.
