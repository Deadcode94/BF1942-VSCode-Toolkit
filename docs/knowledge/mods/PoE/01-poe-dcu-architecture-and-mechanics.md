# PoE / DC Unauthorized (ApacheThunder) — Architecture & Technical Mechanics

> **Provenance:** **`[RFA]`** *(unpacked dev workspace)* — Empirically extracted from ApacheThunder's unpacked mod dev tree; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Source:** Unpacked `PoE` ("DC Unauthorized") mod workspace (`ApacheDevDump/PoE`, by ApacheThunder) — a massive modern-warfare conversion (`3,826` `.con` files, `1,438` `.rs` files, `60` levels, `114` compiled DX8 shaders in `Shaders/`, plus `DEBUG/` scripts, `BF2Objects`/`BFVObjects` ports, and lightmap/material tools).
> **Cross-references:** [Shaders & Materials](../../vanilla-bf1942/08-shaders-and-materials.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md) · [Binary Formats & Asset Pipeline](../../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## 1. Hidden `BF1942_r.exe`-Verified Subsystems & Experimental DX8 Shaders

Binary verification against `BF1942_r.exe` confirms that several rarely documented subsystems explored in `PoE` are compiled directly into the Refractor 1 engine:

### 1.1 Native Weather Particle Engine (`Weather.*` / `WPart.*`)
- `bf1942/Game/Weather/` contains `10` presets (`env_rain1/2`, `*M2`, `*M4`, `env_rain99`, `env_snow1`, `env_snowM2`, `env_snowM4`) configuring `Weather.initWeather` and `WPart.*` (`WPart.type 1` rain streaks vs. `WPart.type 0` multi-texture snowflakes using `WPart.setTexture 0..7 snow1..snow8`, `numParticles 1000–4000`, `pointSpriteMinSize`/`MaxSize`, `fadeZ`, `fadeInValue`, `displacement`, `acceleration`).
- **Production caveat:** Shipped maps like `Berlin/Init.con` leave `rem run Init/Weather` commented out, while `Battle_of_the_Bulge/StaticObjects.con` ships snow via altitude-stacked static `SnowFlurriesHeavy2048` emitter objects (`Y = 80, 140, 200, 260`). Treat `Weather`/`WPart` as experimental and test in `BF1942_r.exe`.

### 1.2 Native Bump-Mapped Vehicle Skid Marks (`skidMark.*`)
- `bf1942/Game/SkidMarks.con` and a commented block in `El_Alamein/Init/Terrain.con` exercise `skidMark.*` (`skidMark`, `skidMarkBump` verified in `BF1942_r.exe`): `skidMark.setTexture`, `skidMark.setBumpTexture`, `skidMark.setMaterialTrigLevels`, `skidMark.setMaterialSkidMarkExtraWidth`, `skidMark.numPatches`, `skidMark.showBump 1`, `skidMark.enable 1`.

### 1.3 Custom Compiled DX8 Shaders (`PoE/Shaders/` — 114 `.vso`/`.pso` Files)
- Packed via `Pack Shaders.cmd` (`bf1942_r +makeArchive shaders 1 1`), containing extended Refractor DX8 vertex/pixel shaders (`Water2.vso/.pso`, `SpecBump.vso/.pso`, `CarFlareOcclusionShader.vso`, `WeatherRainShader.vso`, `WeatherSnowShader.vso/.pso`, `skidMarkBump.vso/.pso`, `ShadowApply1..4.pso`, `Standard_BaseDirtEnvmapLightmap2t.vso`, `DirtEnvmapTexHighlightMask.pso`).

---

## 2. Submarine-Launched Dual-Mode `Guided_Tomahawk` & Flyable Missiles

### 2.1 Underwater-to-Air `Guided_Tomahawk` (`objects/vehicles/Sea/Guided_Tomahawk/`)
Fired underwater from a `Gato` submarine (`disableWhenFired 1`), `Guided_Tomahawk` bridges two distinct engine types to breach the ocean surface and transition seamlessly into player-guided cruise-missile flight:

- **Subsurface Launch Stage:** `GTomahawkEngine2` (**`c_ETTorpedo`**, `torque 6.0`, `differential 5`) + `GTomahawkFloater` (`FloatingBundle`, **`setHullHeight 6.0`**, `setFloatMinLift/MaxLift 8.0`, `setDragModifier 8000.0`) + `damageFromWater 0` propel and pop the missile straight out of the water without taking water damage.
- **Airborne Cruise Stage:** `GTomahawkEngine` (**`c_ETRocket`**, `torque 80.0`, `differential 30.0`) + roll/pitch `Wing` control surfaces (`GTomahawkWing_L/R`, `c_PIRoll`) take over for full player-guided flight (`destroyOnExit 1`, `CameraDelayTime 10`, `CameraDelayDistance 30`, `setPcoId 30`).
- **Fuel Gauge via Inverted Heat Bar:** Both engines set `HeatIncrement 0.0010`, **`InverseHeatBar 1`**, `setHeatBarType B` so the HUD renders a draining cruise-missile fuel meter.

### 2.2 Shoulder-Fired `GuidedAA`, Ground `SA-3` SAM & Remote Commander Units
- **Man-Portable Flyable AA (`objects/handweapons/GuidedAA/`):** `HandFireArms` (`disableWhenFired 1`, `visibleDummyProjectileTemplate SA-7Dummy`, `useScope 1`) fires playable `PlayerControlObject Guided_Stinger` (`destroyOnExit 1`, `Aim54` aerodynamic surfaces).
- **Ground SAM & Mobile Radar Fleet:** `SA-3` (`SonarObject` `enableRadarMode 1`, launching flyable `SA-3GuidedRocket` PCOs), `Shilka`, `Tunguska` (`SonarObject` + proximity-fused missiles), and `Radarbun_destructible` (`700 HP`, `sonarPos 1`, `e_warning_tank1` low-HP alarm at `175 HP`, `NULL_OBJECT` wreck LOD).
- **Commander RC Assets:** `MiniTank_Table` (`MiniTank` + `MiniCopter`, both `destroyOnExit 1`) and remote `Car_Bomb` (`destroyOnExit 1`, `1,250 kg`).

---

## 3. Driverless Traffic Cars, Field-Dropped Ammo, 3P Physics Shell Casings & Logistics

- **Autonomous Driverless Traffic (`objects/vehicles/land/Lada_Car/` & `Pickup_Truck/`):** `LadaEngineBOT` uses **`c_ETRocket`** (`torque 10`, `differential 7`, `1` gear) with **no `setInputToRoll`**, causing the vehicle to drive forward automatically with zero player/bot driver (`Midnight_Highway/Init/Mods.con` also sets `damageFromBeingOutSideWorld 0` on `lada_car` and `pickup_truck` so traffic rolls smoothly beyond the combat boundary).
- **Truck-Deployed Field Ammo Crate (`objects/vehicles/land/HEMTT/Weapons.con`):** `HEMTT_AMMO_Launcher` (`visibleDummyProjectileTemplate HEMTT_AMMO_DUMMY`, `velocity 0`, `reloadtime 30`, `disableWhenFired 1`) drops a destructible `100 HP` `HEMTT_MOBILE_AMMO` PCO (`criticalDamage 100`, `hpLostWhileCriticalDamage 0.1` = 1,000 s field lifetime; explodes with `ExplosionRadius 12`, `ForceOnExplosion 50` if destroyed).
- **Physically Bouncing 3P Ejected Shell Casings (`objects/effects/e_shell40mm`, `e_shell792mm`, `e_shell1250mm`, `e_shellM2A3`):** Splits lightweight 1P `Particle` casings (`showInFirstPerson 1`, `showInThirdPerson 0`, `TTL 1 s`) from 3P **`Obstacle fx_shell40mm`** casings (`showInThirdPerson 1`, `hasCollisionPhysics 1`, `hasMobilePhysics 1`, **`destroyed 1`**, `damage 0`, `timeToLiveAfterDeath 8`) that physically bounce and settle on the ground for 8 seconds.
- **Mobile Paratrooper Transports & Drivable Camel:** `H-53`, `Mi-8`, `Gato`, and `Nimitz` mount `setSpawnAsParaTroper` mobile spawns; `MOVE_FILES/Camel_Animated` is a drivable `VTScoutCar` camel carrying a `SupplyDepot`.
- **Clean Template Replacement & Team-Swapped `KitPart` (`objects/Items/Common/Objects.con`):** Uses `ObjectTemplate.delete GermanElite_RocketPack` before recreating it cleanly, and shares one `SoldierHelmet` `KitPart` across both teams via `ObjectTemplate.setTeamGeometry 1 German_Helmet` / `setTeamGeometry 2 Us_Helmet`.

---

## 4. Non-Destructive Level Injection, Mode-Conditional HUD & Sandbox Maps

- **Dynamic Night-Map Headlight, Streetlight & Cloud Injection (`Midnight_Highway/Init/Mods.con`, `Midnight_at_Berlin/Init/Lights.con`):** Attaches `HumveeHeadLights`..`BRDM2HeadLights` and streetlight `e_light`s onto stock templates via `ObjectTemplate.active` and swaps cloud meshes in-place via **`GeometryTemplate.delete`** + `create`.
- **Per-Level Amphibious Tweak (`DC_WinterVillage/Init/mods.con`):** Disables water damage (`damageFromWater 0`, `hpLostWhileDamageFromWater 0`) on `Humvee`, `Humvee_Tow`, and `JEEP_FAAV` for frozen-river crossings.
- **Mode-Conditional HUD Toggle (`bf1942/Game/Init/Minimap.con`):**
  ```con
  var v_playMode
  game.gamePlayMode -> v_playMode
  if v_playMode == GPM_TDM
  hud.useThumbnailMap 0
  endIf
  ```
- **Multi-Path Reskinning & 6 Kits/Team:** `ShaderManager.setDefaultShaderSolidColor 0.2/0.2/0.2`, stacked `textureManager.alternativePath` + `textureManager.addAlternativePath`, `6` kits/team (`game.setKit 1 0..5`), full-map `ReflectionPlane_2048` (`5×5` `fourthAlpha` `envmap true` glossy plane), and `The_Simulator` developer sandbox map (`sphere`, `cube`, `cone`, `boxcar`, `toadkart`, `castle_m1`).

---

## 5. Interactive Console Debug Scripts (`PoE/DEBUG/*.con`) & Build Tools

`PoE/DEBUG/` preserves 5 reusable developer console scripts demonstrating advanced Refractor 1 console control flow:

| Script | Refractor 1 Primitives Demonstrated | Purpose |
|---|---|---|
| `debug.con` | `Var`, `-> v_*`, `Utils.expr v_a \| v_b`, `Utils.expr ! v_none` | Cycle AI HUD overlays (`showStrategicAreas`, `showBotStats`, `showBotSense`, `showBotUrgencies`, `showStrategies`, `showSAIStats`) |
| `follow.con` | `ai.attachCamera`, `ai.attachCameraCycle`, `hud.toggleDebugMap`, `debug.debugOutputMessage` | Toggle/cycle bot spectate camera with on-screen status messages |
| `mesh.con` | `ai.aiMeshRendering`, `portal.showStats`, `renderer.wireframe`, `standardMesh.drawCollisionLods`, `elseif` | Cycle AI meshes → portal stats → collision LODs → wireframe |
| `pathmap.con` | **`while v_cont ... endwhile`**, **`Const`**, **`Utils.mathExprI v_vnum + 1 -> v_vnum`**, `ai.getVehicleName`, `ai.createMaps` | Loop through vehicle indices `0..4` and batch-generate AI pathmaps |
| `sense.con` | **`return`**, `game.aiPathfindingDebuggingActive`, `game.aiSensingDebuggingActive`, `aiTools.sensingMode 0..2` | Cycle pathfinding debug and 3 bot-sensing debug levels |

- **Bundled CLI Utilities:** `MakeRFA.exe`, `matid.exe`, `samplesmaker.exe` (+ `samples.bat`), `lexTxt.exe`, and `bf1942_r +makeArchive <folder> 1 1` batch scripts (`Make.cmd`, `Pack a Patch RFA.cmd`, `Pack ALL levels.cmd`, `Pack Shaders.cmd`).
