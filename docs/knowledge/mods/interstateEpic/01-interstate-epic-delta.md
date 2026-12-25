# Interstate SirEpica (`interstateEpic`) — Architecture, Rally Physics & Visual Systems

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Complete, archive-verified delta analysis of **`Mods/interstateEpic/`** (*Interstate SirEpica v0.1b*, by ApacheThunder). Covers its **3-tier mod cascade**, exact file-by-file diff against `Mods/interstate/`, the **`RalliCars/Astra`** AWD rally driving physics overhaul, **live `LensFlare` car lights**, **Burnout-style destructible street furniture** (`material 2013` + `ObjectTemplate.destroyed 1` debris), **live `.bik` Bink video mesh textures** (`material 2014` forcefields), RalliSport Challenge shader/audio artifacts, and 4-file level patch `.rfa`s.
>
> **Companion files:**
> - [../interstate/01-mod-overview-and-mechanics.md](../interstate/01-mod-overview-and-mechanics.md) — Base Interstate '82 (`Mods/interstate/`) reference
> - [../interstate/02-level-mechanics-and-patterns.md](../interstate/02-level-mechanics-and-patterns.md) — Interstate community level patterns (including ApacheThunder's `Objects/Global/` framework)
> - [../../vanilla-bf1942/08-shaders-and-materials.md](../../vanilla-bf1942/08-shaders-and-materials.md) — Refractor 1 `.rs` shader syntax baseline

---

## 1. 3-Tier Mod Cascade & Exact Archive Diff vs. `Mods/interstate/`

### 1.1 Three-Level Cascade (`Mods/interstateEpic/Init.con`)
`interstateEpic` demonstrates a **3-layer `game.addModPath` VFS stack**—extending a community mod (`interstate` v1.81) rather than duplicating its hundreds of megabytes of assets:
```con
game.setCustomGameName interstateEpic
game.addModPath Mods/interstateEpic/
game.addModPath Mods/interstate/
game.addModPath Mods/bf1942/
game.setCustomGameVersion 1.8
```

### 1.2 Exact Diff Against `Mods/interstate/`
An archive-to-archive diff confirms `interstateEpic` v0.1b **does NOT modify a single existing Interstate vehicle script**:

| Archive / Folder | Size / Files | Exact Delta vs. `Mods/interstate/` |
| :--- | :-: | :--- |
| **`Archives/Objects.rfa`** | `0.81 MB` (`1,896` files) | **`+42` added files** (`RalliCars/Astra`, `LensFlares/`, `Destructibles/`, `Buildings/ForceFields/`, `Effects/Destructibles_Wrecks`, `e_Collision_Metal_ForceField`, `e_scrap_AstraTire`, `citybuildings/Network.con`); **`0` existing vehicle scripts altered**; `1` touched file (`citybuildings/Geometries.con`, identical active lines). |
| **`Archives/bf1942/Game.rfa`** | `0.08 MB` (`62` files) | **`+2` added** (`collision_Armor/DesctructibleStatics.con`, `ForceFields.con`); **`2` modified** (`materialManagerdefine.con` adds `mat 37` traction + `2013` + `2014`; `materialManagerSettings.con` adds the two `run` lines). |
| **`Archives/standardMesh.rfa`** | `1.43 MB` (`59` files) | Opel Astra body/interior/wreck/wheels (`Cars/Astra/*`, `Wheels/Gravel5Grey*`), 6 destructible city props + wrecks (`city_*_pco` / `*_wreck`), `raceforcefield1/2` & `fx_fc_impact_m1`, and **4 replacement Corvette wheels** (`corvette/*_wheel.{sm,rs}`). |
| **`Archives/Sound.rfa`** | `2.18 MB` (`48` files) | `16` Opel Astra rally engine/exhaust/turbo-blowoff WAVs × 3 sample rates (`11/22/44 kHz`). |
| **`Archives/texture.rfa`** | `1.26 MB` (`76` files) | `27` car textures (`texture/Car/*`), `CarFlare_A01..A04.tga`, `FLARE0..5.tga`, `forcefield_sprite.tga`, `2` `.rcm` envmaps. |
| **`Archives/biktextures/`** | `0.13 MB` (`2` loose `.bik`) | Loose `forcefield.bik` & `fc_impact.bik` played live as 3D mesh textures by `.rs` shaders. |
| **`Archives/animations.rfa`** | `3.17 MB` (`510` files) | Zero `.con`/`.inc` diffs vs. `Mods/interstate/Archives/animations.rfa`. |
| **`Archives/bf1942/levels/`** | `3` patch `.rfa`s (`10–60 KB` each) | Minimal **4-file patch archives** (`DeathRace_II.rfa`, `StreetsRace.rfa`, `streets.rfa`) overriding only `Menu/Init.con` (`game.setMapId "interstateEpic"`), `ObjectSpawns.con`, `ObjectSpawnTemplates.con`, and `StaticObjects.con` while inheriting all terrain/textures from `Mods/interstate/`. |

---

## 2. The New Rally Driving Experience (`Objects/Vehicles/RalliCars/Astra`)

`interstateEpic` prototypes a substantially planted, arcade-rally driving feel inside **`Objects/Vehicles/RalliCars/`** (`Astra` — an Opel Astra rally car ported from DICE's *RalliSport Challenge*) rather than altering legacy Interstate cars.

### 2.1 Side-by-Side Driving Physics Comparison (`interstate` `stratos` vs. `interstateEpic` `Astra`)

| Parameter | Stock Interstate (`stratos`) | `interstateEpic` (`RalliCars/Astra`) | Driving Impact |
| :--- | :--- | :--- | :--- |
| **Drivetrain (`Spring.Grip`)** | RWD (front `c_PGFRollGrip`, rear `c_PGFEngineGrip`) | **True AWD (`c_PGFEngineGrip` on ALL 4 wheels)** | Eliminates front push/spinouts; strong corner-exit pull. |
| **Wheel Traction Material (`Game.rfa`)** | Default `mat 37` | **`MaterialManager.material 37` → `materialFriction 2`** | Doubles tire-contact grip globally for wheel material `37`. |
| **Suspension (`Strength` / `Damping`)** | Soft (~`18–24`) + 3-stage hydraulics | **Stiff rally (`setStrength 40` / `setDamping 5`)**, no hydraulics | Tight body control over bumps, jumps, and landings. |
| **Center of Mass** | Default (`0/0/0`) | **`ObjectTemplate.centerOfMassOffset 0/-0.2/0`** | 20 cm lower CoG dramatically resists BF1942 corner rollovers. |
| **Wheel Collision Architecture** | Standard visible `Spring` | **Invisible `Spring` (`createInvisible 1`) + child collidable `SimpleObject` (`AstraWheel_D`)** | Adds real solid tire-sidewall collision on top of `Spring` raycast suspension. |
| **Steering Hub & Lock** | Direct hub, `±30°` | **Offset steering hub (`±0.2 m` X)**, tighter **`±22°` lock** (`MaxSpeed/Accel 200`) | Less twitchy high-speed steering, reduced roll-inducing snap turns. |
| **Transmission & Speed Cap** | `MaxSpeed 200000`, `6` gears | **`MaxSpeed 2500000`, `Accel 150000`**, `6` gears, **`setGearChangeTime 0.1`**, `GearUp 0.9` / `GearDown 0.45` | Instantaneous shifts and aggressive rev climb. |
| **Stunt Boost & Jumpers** | `2×` `stratosjumper`, `stratosNO2` (`fireingForce 50`) | **`4×` corner `stratosjumper`** (`±0.5/-0.3/+1.105` & `-1`), **`AstraNO2` (`fireingForce 90`)** | Level 4-corner hop and nearly 2× stronger NO2 thrust. |
| **Skidmarks & Water** | Standard water damage | **`hasDecalEmitter 1`** on engine; **`damageFromWater 0`**, **`damageFromDeepWater 1`**, **`deepWaterDamageDelay 3`** | Leaves skidmarks; splashes through shallow water safely before 3 s deep-water flooding. |
| **Livery & Polish** | Single hull or cockpit LOD | **`setRandomGeometries 2` on `lodAstra`** (`lodAstra1` / `lodAstra2` + matching wrecks), `altSoldierExitPosition`, `e_scrap_AstraTire` | Randomized full-car paint + wreck variants and fallback exit coordinates. |

### 2.2 Invisible-`Spring` + Collidable-`SimpleObject` Wheel Pattern (`Astra/Physics.con`)
```con
ObjectTemplate.create RotationalBundle AstraFrontWheelBundleRight
ObjectTemplate.addTemplate AstraWheelFront
ObjectTemplate.setPosition 0.2/0/0        rem Offset steering hub
ObjectTemplate.setMinRotation -22/0/0
ObjectTemplate.setMaxRotation 22/0/0
ObjectTemplate.setMaxSpeed 200/0/0
ObjectTemplate.setAcceleration 200/0/0
ObjectTemplate.setInputToYaw c_PIYaw
ObjectTemplate.setAutomaticReset 1

ObjectTemplate.create Spring AstraWheelFront
ObjectTemplate.geometry gAstraTire
ObjectTemplate.createInvisible 1          rem Physics suspension only
ObjectTemplate.Grip c_PGFEngineGrip       rem Powered AWD front wheel
ObjectTemplate.setStrength 40
ObjectTemplate.setDamping 5
ObjectTemplate.addTemplate AstraWheel_D   rem Solid collidable tire mesh!

ObjectTemplate.create SimpleObject AstraWheel_D
ObjectTemplate.geometry gAstraTire
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
```

### 2.3 Shared Modular `RalliCars/Common.con` & Seat Quirk
`RalliCars/Common.con` centralizes reusable cameras (`CarCamera` with `outsideHudOffset 0/2/-7`), `CarEntry` (`radius 3`), `CarSelector` (`hasDestroyedLod 1`), IK steering hands (`CarSteeringDummy` with `Bip01_R_Hand` / `Bip01_L_Hand` attached to invisible `CarSteeringDummyHands`), and `CarSeat` / `CarPassengerSeat` (`c_SeatIsOutside`, `c_SeatShowHalfBodySoldier` / `FullBodySoldier`).
- **Engine-parsing note:** `Common.con` writes `ObjectTemplate.upAngleMultilplier 0.05` and `ObjectTemplate.rightAngleMultilplier 0.05` (misspelling XPack2's `UpAngleMultiplier` / `RightAngleMultiplier` with an extra `l`), which silently no-ops in `BF1942.exe`.

### 2.4 RalliSport Challenge Porting Artifacts (`.rs` & `.ssc`)
Because the Opel Astra model and audio were extracted from DICE's own 2002 *RalliSport Challenge* (which shared an early Refractor lineage):
- **`standardMesh/Cars/Astra/Body.rs`** retains RalliSport Challenge's shader class `"StandardMesh/Car"` and property `dirtmap true;` (on `OpelAstra_LOD0`), whereas `BodyAlt.rs` reverts to BF1942's `"StandardMesh/Default"` (both keep `envmap true` and `BrokenWindow_1` alpha-blended glass with `blendSrc sourceAlpha; blendDest destAlpha; depthwrite false`).
- **`RalliCars/CarMap.ssc`** ships RSC's 10-channel vehicle sound map (`Rpm`, `Gear`, `Throttle`, `SlipX`, `SlipZ`, `Whine`, `Speed`, `Impulse`, `Wheels`, `Ouside`), while `Astra/Sound/Engine.ssc` actually `#include`s BF1942's 1-channel **`EngineMap.ssc`** (`#beginMap Engine { Rpm }`) and crossfades `Idleoutside.wav`, `Engine1.wav`, and `Idleinside.wav` (leaving 13 additional `Pipeboost*` / `Piperelease*` / `Cylknack.wav` turbo-blowoff samples packed in `Sound.rfa` for future wiring).

---

## 3. Live `LensFlare` Vehicle Lighting (`Objects/LensFlares/`)

Unlike `akina_mountain`'s mechanical `RotationalBundle` pop-out brake lights, `interstateEpic` attaches **real `LensFlare` objects** directly to the moving car (`Astra/LensFlares.inc` — **8 flares total**: 2 headlights, 2 rear running lights, 2 outer brake lights, 2 reverse lights):

| Template | File | Flares / Coronas | Visual Config |
| :--- | :--- | :-: | :--- |
| **`CarFlare`** (Headlights) | `FX_CarFlare1.con` | `2` / `1` | `flareScaleDistance 100`, `setOcclusionQuadWidthHeight 0.3 0.3`; rotating `CarFlare_A01.tga` white-to-gold streaks (`FadeAngleFactor 0.7`) + `CarFlare_A02.tga` soft warm blur (`Rot -0.8`). |
| **`CarFlareRear`** (Taillights) | `FX_CarFlare2.con` | `1` / `0` | Red `CarFlare_A02.tga` (`255/0/0/255` → `255/0/0/80`, `Size 0.012 → 0.010`, `FadeAngleFactor 0.1`), mounted rotated `180/0/0`. |
| **`CarFlareBack`** (Reverse) | `FX_CarFlare3.con` | `1` / `0` | Dim white `CarFlare_A02.tga` (`255/255/255/80`, `Size 0.010 → 0.007`), rotated `180/0/0`. |

`Objects/LensFlares/` also bundles 13 full-sky sun flare presets (`Lenz.inc`, `Lenz1..9.inc`, `Lenz41.inc`, `Lenz5_noCorona.inc`, `LenzFlash.inc`) with up to 16 flare elements + 4 coronas (`setVisibilityAngleDeg 360`).

---

## 4. Burnout-Style Destructible Street Furniture (`Objects/Destructibles/`)

To let cars plow through city props without brick-wall stops (similar to *Burnout*), `interstateEpic` turns **6 street props** into respawning smashable physics objects—placed heavily across `streets.rfa` and `StreetsRace.rfa` (**`504` benches + `465` streetlights** per map!):

- **Props converted:** `city_bench_deluxe`, `city_lightstreet_deluxe`, `city_publicphone_deluxe`, `city_newspaper_deluxe`, `city_signcityredlight_deluxe`, and `city_busstop_deluxe` (static `city_busstop_nosigns` shelter carrying 2 destructible `city_busstopSign_Spawner` signs at `±6/2.314/-0.78`).
- **Four-stage smash architecture:**
  1. **Placement `Bundle`** wraps an `ObjectSpawner` (`minSpawnDelay 20`, `maxSpawnDelay 30`, `setTeam 0`, `damageWhenLost 0`).
  2. **`1 HP` PCO (`material 2013`):** `hitpoints 1`, `timetoliveafterdeath 1`, **`noCollisionAsDestroyed 1`** (safe here because the wreck isn't a skeletal `AnimatedBundle`—it lets the car blast clean through with zero stop!), `setMinimapIcon "Empty.dds"`, `DestructibleInfo` (`PMLinear`).
  3. **Selective vehicle-only damage (`Game.rfa/collision_Armor/DesctructibleStatics.con`):** Soldiers (`attGroup 40–44`) deal **`damageMod 0`** to `defGroup 2013` (so players can't kick over streetlights on foot), while cars (`attGroup 45`) deal **`damageMod 10`** (instant smash on touch).
  4. **Tumbling `ObjectTemplate.destroyed 1` physics debris (`Effects/Destructibles_Wrecks/`):** `addArmorEffect 0` fires an `EffectBundle` → `Emitter` (`addEmitterSpeed 1`, `lodDistance 512`) spawning a solid physics **`SimpleObject`** (`hasMobilePhysics 1`, `hasCollisionPhysics 1`, `mass 200`–`8000`) pre-flagged with **`ObjectTemplate.destroyed 1`**, **`timeToLiveAfterDeath 15`**, and **`removeAtRestart 1`** so the smashed lamppost/bench flies realistically across the street and cleans up automatically after 15 s!

---

## 5. Live `.bik` Video Textures on 3D Forcefields (`Buildings/ForceFields/`)

`interstateEpic` demonstrates a rare Refractor 1 shader feature—**streaming loose Bink `.bik` video directly onto a 3D mesh** via `.rs`:
```rs
// standardMesh/raceforcefield1.rs (and fx_fc_impact_m1.rs)
subshader "raceforcefield1_Material01" "StandardMesh/Default"
{
	lighting false;
	lightingSpecular false;
	materialDiffuse 1 1 1;
	materialAmbient 1 1 1;
	texture "Mods/interstateEpic/archives/biktextures/forcefield";
	transparent true;
	blendSrc sourceAlpha;
	blendDest destAlpha;
	twosided true;
	depthwrite false;
}
```
- **Key syntax rule:** Omit the `.bik` extension and reference a **loose file on disk** (`Mods/interstateEpic/archives/biktextures/forcefield.bik` and `fc_impact.bik`)—not packed inside `texture.rfa`.
- **LOD fog-blending workaround (`Objects/Buildings/ForceFields/Objects.con`):** `raceforcefield1/2` (`c_CGProjectiles`, `createInvisible 1` by default—can be toggled visible per map via `ObjectTemplate.active`) use a `LodObject` (`ForceFieldSelector1`, `addLodDistance 30`) swapping to `NULL_OBJECT` beyond 30 m to avoid transparent-shader fog artifacts at long range.
- **16-frame animated impact ripple (`Effects/e_Collision_Metal_ForceField/Effects.con`):** Scraping `material 2014` (`Game.rfa/collision_Armor/ForceFields.con`, `damageMod 0`) spawns `SpriteParticle Fx_fc_sprite` playing a 16-frame sprite sheet (`forcefield_sprite.tga`, `numAnimationFrames 16`, `initAnimationFrame 8`, `animationSpeed 90`, `destBlendMode BMOne`) + `e_Collision_forcefield.ssc`. *(An earlier `beginRem` prototype tried spawning the `fx_fc_impact_m1` `.bik` mesh as a `Particle` before switching to the lighter 16-frame sprite sheet.)*

---

## 6. Minimal 4-File Level Patch `.rfa` Pattern

Instead of copying full 50+ MB map archives from `Mods/interstate/`, `interstateEpic` ships `DeathRace_II.rfa` (`10 KB`), `streets.rfa` (`50 KB`), and `StreetsRace.rfa` (`60 KB`), each containing **only 4 files**:
1. `Menu/Init.con` — re-tags the map to `game.setMapId "interstateEpic"` so it appears in the mod's map list.
2. `Conquest/ObjectSpawnTemplates.con` & `ObjectSpawns.con` — adds `Astra` spawners.
3. `StaticObjects.con` — swaps static street furniture for `*_deluxe` destructibles (`504` benches, `465` streetlights) and adds `46`–`227` `raceforcefield*` track boundaries.
