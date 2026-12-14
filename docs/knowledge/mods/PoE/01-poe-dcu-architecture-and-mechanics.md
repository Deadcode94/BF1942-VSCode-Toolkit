# PoE / DC Unauthorized (ApacheThunder) — Architecture & Technical Mechanics

> **Source:** Unpacked `PoE` ("DC Unauthorized") mod workspace (`ApacheDevDump/PoE`, by ApacheThunder) — a large modern-warfare conversion (`3,826` `.con` files, `1,438` `.rs` files, `60` levels, `114` compiled DX8 shaders in `Shaders/`, plus `DEBUG/` scripts and lightmap/material tools).
> **Cross-references:** [Shaders & Materials](../../vanilla-bf1942/08-shaders-and-materials.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md) · [Binary Formats & Asset Pipeline](../../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## 1. Hidden `BF1942_r.exe`-Verified Subsystems & Experimental DX8 Shaders

Binary verification against `BF1942_r.exe` confirms that several rarely documented subsystems explored in `PoE` are actually compiled into the Refractor 1 engine:

### 1.1 Native Weather Particle Engine (`Weather.*` / `WPart.*`)
- `bf1942/Game/Weather/env_rain1.con` (and `env_rain1M2`, `env_rain1M4`, `env_rain2*`) configures Refractor 1's built-in weather system (`Weather.initWeather` and `WPart.*` — both verified present in `BF1942_r.exe`):
  ```con
  Weather.initWeather
  WPart.type 1
  WPart.radius 20
  WPart.partSize 0.03/1.2
  wPart.speed 3/-17/3.5
  WPart.random 2
  WPart.numParticles 1500
  WPart.pointSpriteMinSize 3
  WPart.pointSpriteMaxSize 10
  WPart.displacement 0/2/23
  wPart.color 0.6
  WPart.fadeZ 40
  wPart.fadeInValue 10
  WPart.scale 1.0/0.5/1
  wPart.acceleration 1
  WPart.setTexture 0 rain_lgt2
  WPart.setTexture 1 rain_lgt4
  ```
- **Production caveat:** In shipped maps like `Berlin/Init.con`, ApacheThunder left `rem run Init/Weather` commented out, and maps like `Battle_of_the_Bulge/StaticObjects.con` ship snow via altitude-stacked static `SnowFlurriesHeavy2048` emitter objects (`Y = 80, 140, 200, 260`). Treat `Weather`/`WPart` as experimental in BF1942 and test in `BF1942_r.exe`.

### 1.2 Native Bump-Mapped Vehicle Skid Marks (`skidMark.*`)
- `bf1942/Game/SkidMarks.con` and a commented block in `El_Alamein/Init/Terrain.con` exercise Refractor 1's `skidMark.*` subsystem (`skidMark`, `skidMarkBump` verified in `BF1942_r.exe`):
  ```con
  skidMark.setTexture Tracks
  skidMark.setBumpTexture TracksBump
  skidMark.setMaterialTrigLevels 2 0.01 0.01 0.1 0.1
  skidMark.setMaterialSkidMarkExtraWidth 54 4.0
  skidMark.numPatches 6
  skidMark.numSkidMarks 4
  skidMark.patchSize 5
  skidMark.showBump 1
  skidMark.enable 1
  ```

### 1.3 Custom Compiled DX8 Shaders (`PoE/Shaders/` — 114 `.vso`/`.pso` Files)
- Packed via `Pack Shaders.cmd` (`bf1942_r +makeArchive shaders 1 1`), containing extended Refractor DX8 vertex/pixel shaders (`Water2.vso/.pso`, `SpecBump.vso/.pso`, `CarFlareOcclusionShader.vso`, `WeatherRainShader.vso`, `WeatherSnowShader.vso/.pso`, `skidMarkBump.vso/.pso`, `ShadowApply1..4.pso`, `Standard_BaseDirtEnvmapLightmap2t.vso`, `DirtEnvmapTexHighlightMask.pso`) sourced from Refractor/BFV shader experimentation.

---

## 2. Non-Destructive Night-Map Injection & Multi-Path Reskinning

- **Dynamic Headlight, Streetlight & Cloud Injection (`Midnight_Highway/Init/Mods.con`, `Midnight_at_Berlin/Init/Lights.con`):**
  - Instead of duplicating vehicles for night maps, level `Init` scripts attach `objects/MOVE_FILES/HeadLights` bundles (`e_Vehiclelight` pairs) directly onto stock vehicle bundles via `ObjectTemplate.active HumveeComplex` → `ObjectTemplate.addTemplate HumveeHeadLights` (repeated for `DPV`, `M1A1`, `T72`, `BMP2`, `M2A3`, `BRDM2`, `lada`, `Technical`, `Pickup`).
  - Similarly swaps daytime cloud meshes in-place via **`GeometryTemplate.delete CloudPlane512_m1`** followed by `GeometryTemplate.create StandardMesh CloudPlane512_m1` pointing to `m_CloudPlane512_m1`, and injects `e_light` emitters onto `streetlight_m1`.
- **Fallback Solid Shader & Stacked Alternative Texture Paths (`DC_WinterVillage/Init.con`, `The_Simulator/Init.con`):**
  - **`ShaderManager.setDefaultShaderSolidColor 0.2/0.2/0.2`** (verified in `BF1942_r.exe`) sets a dark fallback tint instead of harsh white on untextured/fallback surfaces.
  - **`textureManager.alternativePath texture/Africa`** + **`textureManager.addAlternativePath bf1942/levels/DC_WinterVillage/texture`** layers regional and per-map texture overrides cleanly.
- **6 Kits Per Team:** `DC_WinterVillage` and `The_Simulator` register **6 selectable kits** per side (`game.setKit 1 0` through `game.setKit 1 5`, e.g., `Iraq_SpecOps` / `GermanElite_JetPack`).

---

## 3. Man-Portable Guided Missile, Commander RC Table & Reflection Plane

- **Flyable Shoulder-Fired AA Missile (`objects/handweapons/GuidedAA/`):**
  - `HandFireArms GuidedAA` (`itemIndex 3`, `disableWhenFired 1`, `visibleDummyProjectileTemplate SA-7Dummy`, `useScope 1`, `zoomFov 0.5`) fires **`PlayerControlObject Guided_Stinger`** directly as `projectileTemplate`.
  - `Guided_Stinger` (`mass 20`, `hitpoints 10`, `destroyOnExit 1`, `timetoliveafterdeath 0`, `Aim54` aerodynamic wings/rudders/airbrakes + `GuidedStingerCamera`) transfers player control seamlessly into the missile in flight and returns to the soldier on detonation or exit.
- **Commander Remote Mini-Tank / Mini-Copter Table (`Commander_Assets/MiniTank_Trailer/`):** Stationary `1,000 HP` `MiniTank_Table` PCO launching remote mini-tanks (primary) and mini-copters (secondary), alongside `GenericMobileRadar` and `USAircontrolTower`.
- **Full-Map Glossy Reflection Plane (`objects/MOVE_FILES/ReflectionPlane/`):** Tiles `ReflectionPlane512_m1` (`transparent true; envmap true; texture "texture/fourthAlpha";`) across a `5×5` grid (`ReflectionPlane_2048`, `cullRadiusScale 500`) to simulate a specular wet/reflective plane across large areas.

---

## 4. Interactive Console Debug Scripts (`PoE/DEBUG/*.con`) & Build Tools

`PoE/DEBUG/` preserves 5 reusable developer console scripts demonstrating advanced Refractor 1 console syntax:

| Script | Refractor 1 Primitives Demonstrated | Purpose |
|---|---|---|
| `debug.con` | `Var`, `-> v_*`, `Utils.expr v_a \| v_b`, `Utils.expr ! v_none` | One-key cycle through all AI HUD overlays (`showStrategicAreas`, `showBotStats`, `showBotSense`, `showBotUrgencies`, `showStrategies`, `showSAIStats`) |
| `follow.con` | `ai.attachCamera`, `ai.attachCameraCycle`, `hud.toggleDebugMap`, `debug.debugOutputMessage` | Toggle/cycle bot spectate camera with on-screen status messages |
| `mesh.con` | `ai.aiMeshRendering`, `portal.showStats`, `renderer.wireframe`, `standardMesh.drawCollisionLods`, `elseif` | Cycle AI meshes → portal stats → collision LODs → wireframe |
| `pathmap.con` | **`while v_cont ... endwhile`**, **`Const`**, **`Utils.mathExprI v_vnum + 1 -> v_vnum`**, `ai.getVehicleName`, `ai.createMaps` | Loop through vehicle indices `0..4` and batch-generate AI pathmaps for every used vehicle class |
| `sense.con` | **`return`**, `game.aiPathfindingDebuggingActive`, `game.aiSensingDebuggingActive`, `aiTools.sensingMode 0..2` | Cycle pathfinding debug and 3 bot-sensing debug levels |

- **Bundled CLI Utilities:** `MakeRFA.exe`, `matid.exe`, `samplesmaker.exe` (+ `samples.bat`: batch-generates lightmap `.samples` files for every `*.sm` in a folder), and `bf1942_r +makeArchive <folder> 1 1` batch scripts (`Make.cmd`, `Pack a Patch RFA.cmd`, `Pack ALL levels.cmd`, `Pack Shaders.cmd`).
