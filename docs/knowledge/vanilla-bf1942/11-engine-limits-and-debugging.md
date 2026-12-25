# Vanilla Battlefield 1942 — Engine Limits, Crash Triggers & Debugging

> **Provenance:** **`[EXE]`** + **`[DBG]`** + **`[RFA]`** — Verified across retail `BF1942.exe`, `BF1942_r.exe` debug console commands, vanilla `Mods/bf1942/`, and cross-mod archive audits.
> **Scope & Provenance:** Empirically verified Refractor 1 engine limits, silent-bug traps, `BF1942_r.exe` debugging workflows, and verified diagnostic console commands sourced from `data/mdt-docs.json`, `reference/constants.txt`, vanilla `Mods/bf1942/`, and cross-mod archive audits (`interstate`, `interstateEpic`, `GRIT`, `DEV_GHIBLIMOD`, `GCMOD`, `Pirates`, `soccer`).
>
> **Related references:** [BF1942 Basics](../bf1942-basics.md) · [Architecture & Archives](./01-architecture-and-archives.md) · [Networking & Multiplayer](./10-networking-and-multiplayer.md) · [Binary Formats & Asset Pipeline](./12-binary-formats-and-asset-pipeline.md) · [Master Index](../INDEX.md)

---

## 1. Verified Engine Limits & Observed Ceilings

Refractor 1 does not publish all hard internal caps in `.con` files, so the table below distinguishes **engine-enforced architectural constraints** from **highest empirically proven values** running cleanly in production mods:

| Subsystem | Observed Safe / Proven Bound | Notes & Constraints |
|---|---|---|
| **`MaterialManager` Material IDs** | Vanilla max `257` (`160` defs); **`552` active defs** (`soccer`), IDs up to **`833`** (`GCMOD`) and **`2014`** (`interstateEpic`) | Always define `material`, `materialAttGroup`, `materialDefGroup`, and `materialDamage` in `materialManagerdefine.con` before referencing in `damage_system/*.con` |
| **World / Terrain `worldSize`** | Standard `1024`–`2048`; proven up to **`4096`** (`DEV_GHIBLIMOD` `laputa.rfa`) | `GeometryTemplate.worldSize` and `Console.worldSize` must match; heightmap/materialmap grid resolutions must be powers of two (`256`, `512`, `1024`) |
| **View & Fog Distance** | Vanilla `400`–`1200`; proven up to **`3000`** (`GC_Taskforce`, `GC_Tanaab`, `laputa.rfa`) | `Game.setViewDistance` scales draw cost quadratically on dense static maps |
| **`ObjectTemplate.cullRadiusScale`** | Vanilla: `2.5`–`6.0` (most common: `5`, `30×` in `Objects.rfa`) | `0` disables distance culling (used in `Mods/soccer` for tiny board-game pieces and scoreboards); `5` prevents large ships, towers, and megastructures from popping out early |
| **Physics Air Ceiling** | Configured via `physics.airDensityZeroAtHeight` | Above this altitude aerodynamic wings lose lift; buoyancy elevators (`FloatingBundle.setHullHeight 30000`) and `c_ETPlane`/`c_ETRocket` thrusters bypass wing lift limits |
| **Single-Template `addArmorEffect` Count** | Proven up to **`3,100+` entries** on one PCO (`Mods/soccer` `timer_time`, `11,425` lines) | Engine evaluates active threshold effects per HP integer cleanly when `hitpoints`/`maxhitpoints` match |
| **Object Grid (`createNotInGrid`)** | `39` vanilla templates use `ObjectTemplate.createNotInGrid 1` | Required on terrain (`terrainObject`), global emitters, and unbounded projectiles (`turtleBomb_Projectile`) that should not trigger spatial-grid out-of-bounds assertions (`objectgrid.listObjectsOutsideMinMax`) |

---

## 2. High-Frequency Crash Triggers & Silent Traps

### 2.1 Cross-Level Global Registry Leakage (Invisible Models / Missing Templates)
- **How BF1942 loads levels:** Custom templates (`ObjectTemplate`, `GeometryTemplate`) defined inside a level's `.rfa` live in a **global mod-wide registry** once loaded (unless flushed), AND Battlecraft/modders frequently copy `.con` snippets referencing geometries defined in a *different* level's `.rfa`.
- **Failure Mode:** If Map A references a `GeometryTemplate` or child `ObjectTemplate` that only exists in Map B (e.g., `interstate`'s `church_fever` wind turbine depending on `gooddaytodie_ii`), the map may **crash on load** — or worse, **load with working collision physics but an invisible 3D mesh** when Map B is absent!
- **Prevention:** Run `Scripts/tools/bf42_tool.py` (which explicitly flags cross-level dependencies across a mod's `levels/` folder) and bundle every custom `GeometryTemplate` and `.sm`/`.rs`/`.dds` inside the map's own `.rfa` or the mod's base archives.

### 2.2 `ObjectTemplate.setRandomGeometries N` Implicit Naming Rule
- Writing `ObjectTemplate.addTemplate Foo` followed by `ObjectTemplate.setRandomGeometries 7` makes the engine look up **`Foo1`, `Foo2`, ..., `Foo7`** — **NOT** `Foo` itself!
- Defining only `Foo` (or missing `Foo7`) silently fails or crashes. Conversely, static analyzers must recognize that `Foo1..FooN` are referenced whenever `addTemplate Foo` is paired with `setRandomGeometries N`.

### 2.3 Vehicle `Spring` Wheels vs. Nested Building Sub-Objects
- Documented verbatim by mod authors (`DEV_GHIBLIMOD` `Laputa/Objects.con`):
  > `building parts must be no sub-objects for springs of vehicles!`
- Vehicle `Spring` suspension wheels require direct, top-level collidable objects (`SimpleObject` / root `Bundle` with `setHasCollisionPhysics 1`). Driving a wheeled vehicle over deeply nested child building sub-bundles causes wheels to fall straight through the floor even when infantry can walk on it.

### 2.4 Stateful Global Cursor Pollution (`ObjectTemplate.active` / `create`)
- `.con` has **no lexical scope** — `ObjectTemplate.create` and `ObjectTemplate.active` mutate a single global cursor that persists across `run` and `include` calls.
- Calling `run SomeHelper.con` in the middle of configuring a `PlayerControlObject` silently moves the active cursor to whatever template `SomeHelper.con` created last! Every following `ObjectTemplate.*` line then mutates the wrong template. Always re-assert `ObjectTemplate.active <TargetName>` after any `run` / `include`.

### 2.5 Silent No-Op Properties & Template-Type Mismatches
- The retail `BF1942.exe` silently ignores many properties that do not exist on a given `ObjectTemplate` class (for example, `ObjectTemplate.startoneffects` is valid on `EffectBundle`/emitter bindings, **not** on `FireArms` — `BF1942_r.exe` logs an error while retail silently drops it).
- Always cross-check property-to-class compatibility against `data/mdt-docs.json` (or `Scripts/tools/bf42_tool.py`).

### 2.6 Wreck Entity Leaks & `timeToLiveAfterDeath`
- Destroyed `PlayerControlObject`s persist as wrecks until `timeToLiveAfterDeath` expires (default ~`30–60 s`).
- In mods that rapidly spawn and destroy PCOs (thrown vehicles in `Throw`, `KickCollision` in `soccer`, `LightningFX` in `Pirates`, `floor_opener` in `DEV_GHIBLIMOD`), forgetting **`ObjectTemplate.timeToLiveAfterDeath 0`** (and `ObjectTemplate.fadeAtTimeToLiveAfterDeath 0`) rapidly leaks entity slots and causes physics/network slowdowns or crashes.

### 2.7 Archive Flush & Mod Cascade Traps (`game.customGameFlushArchives`)
- `game.customGameFlushArchives 1` (default) flushes vanilla archives when switching mods; `game.customGameFlushArchives 0` (used by `Throw`, `Pirates`, `soccer`, `Empires`) keeps base archives mounted so lightweight mods can inherit vanilla assets cleanly.
- **Linux Dedicated Server (`bf1942_lnxded`) Case Sensitivity:** Windows ignores path casing (`Objects/Vehicles/` vs `objects/vehicles/`), but Linux dedicated servers enforce **exact case matching** on loose files, mod folder names (`Mods/bf1942/` vs `Mods/BF1942/`), and `.rfa` relative lookups. Always keep archive filenames and `run` paths consistently cased (prefer lowercase for cross-platform safety).

### 2.8 >4 Active/Networked Tank Tread `Spring` Wheels Without `PreCache.con`
- Documented in live MP testing in [Empires/02 §4](../mods/Empires/02-homing-dropship-infantry-and-engineering.md) (`changelog.txt` v0.194):
  - When a map omits `PreCache.con` and a tank is instantiated dynamically mid-match (e.g., from a factory `ObjectSpawner` instead of at map boot), giving a tank tread **more than 4 active networked `Spring` wheels** (`setNetworkableInfo SpringInfo`) causes a runtime crash on spawn.
  - **Prevention:** Keep only **4 corner driving `Spring` wheels** networked (`setNetworkableInfo SpringInfo`: FL/FR/BL/BR) and leave extra cosmetic roadwheels as non-networked dummy springs (omitting `setNetworkableInfo`) — or include the tank in `PreCache.con`.
  - Related MP stability rules from `Empires`: give each dynamic PCO its own dedicated `NetworkableInfo`, use `PMNone` (no prediction) on static/logic PCOs, and guard position `1` (`PcoId 0`) on non-drivable menu/building PCOs so pressing `1` never crashes clients.

---

## 3. Debugging With `BF1942_r.exe` (Debug Binary)

The official debug executable **`BF1942_r.exe`** (distributed with the Mod Development Toolkit) is the single most important runtime validator for Refractor 1 mods. Retail `BF1942.exe` frequently exits straight to desktop (CTD) with zero explanation, whereas `BF1942_r.exe` surfaces the exact failing `.con` line, missing geometry, invalid template property, or bad material ID via assertion dialogs and log files.

### Practical `BF1942_r.exe` Workflow
1. **Suppress Blocking Popups & Capture Full Logs:** In your test `Autoexec.con` or in-game console, enable non-blocking file logging:
   ```con
   console.debugOutputOnlyToFile 1
   debug.doNotDisplayErrorWindow 1
   console.echoErrors 1
   ```
   Logs write to `Mods/<mod>/Logs/` (or the game root `Logs/` directory), letting you inspect every warning after a single test run instead of clicking through hundreds of assertion boxes.
2. **Unpacked Dev Iteration, Headless Packing & Fast Launch Flags (`BF1942_r.exe` CLI):**
   - **Unpacked root overlay (zero packing during dev!):** While retail `BF1942.exe` requires `.rfa` archives inside `Mods/<Mod>/Archives/`, **`BF1942_r.exe` natively reads loose unpacked folders (`objects/`, `bf1942/game/`, `bf1942/levels/<Map>/`, `animations/`, `standardmesh/`, `texture/`, `sound/`, `menu/`) placed directly alongside `BF1942_r.exe`** and overlays them over `Mods/bf1942/Archives/*.rfa` (proven in both *Galactic Conquest* and ApacheThunder's dev setups; stock `BF1942_r.exe` requires a disc or tiny dummy `.iso` mounted with volume label `BATTLEFIELD_1942_CD1`). `+overlayPath <dir>` only redirects `Settings/` and `Logs/`.
   - Pack a folder directly from the CLI without third-party GUI tools using DICE's built-in flag (or use `BF1942-Extraction-Readout-Scripts` `RefractorFlatArchive` / `mod_utilities.pack_mod` to avoid the `_001` rename trap):
     ```cmd
     bf1942_r +makeArchive objects 1 1
     bf1942_r +makeArchive "bf1942\levels\MyMap" 1 1
     del *.lst
     ```
     *(Gotcha: `bf1942_r` embeds the source folder name as the internal RFA root prefix — for `_001` patch archives, pack the folder without `_001` and rename the output `.rfa` afterward.)*
   - Jump straight into a mod and map (or headless dedicated server check) during dev:
     ```cmd
     BF1942_r.exe +game MyMod +level MyMap +restart 1 +hostServer 1
     BF1942_r.exe +game MyMod +restart 1 +hostServer 1
     BF1942_r.exe +dedicated 1 +hostServer 1 +restart 1 +game MyMod +level MyMap
     ```
3. **Interactive Debug `.con` Scripting (`while`, `return`, `Utils.expr`):**
   - Refractor 1 console scripts also support `while <var> ... endwhile`, `return`, `Utils.expr` (boolean/comparison expressions), and `Utils.mathExprI` (integer arithmetic), enabling one-key debug toggle cycles (e.g., cycling `ai.aiMeshRendering`, `portal.showStats`, `standardMesh.drawCollisionLods`, `renderer.wireframe`, `ai.attachCameraCycle`, `aiTools.sensingMode`, and batch `ai.createMaps` — verified in [PoE/01 §4](../mods/PoE/01-poe-dcu-architecture-and-mechanics.md)).
4. **Common `BF1942_r.exe` Diagnostics to Watch For:**
   - *"Unknown property `<prop>` on `<TemplateType>`"* → Typo, wrong template class, or BF2 construct.
   - *"Template `<name>` not found"* → Missing `run`, wrong load order, or `setRandomGeometries` `1..N` suffix mismatch.
   - *"Geometry `<name>` not found / could not load `.sm`"* → Missing `Geometries.con`, wrong `.rfa` path, or broken `.rs` subshader name.
   - *"Invalid material `<id>`"* → Material ID referenced in `.sm` collision mesh or `.con` was never defined in `materialManagerdefine.con`.
   - *"Object outside world grid"* → Add `ObjectTemplate.createNotInGrid 1` or fix runaway spawn coordinates (`objectgrid.listObjectsOutsideMinMax`).

---

## 4. Verified Diagnostic Console Commands (`data/mdt-docs.json` & `BF1942_r.exe`)

Every command below is verified directly against the Refractor 1 MDT command registry and `BF1942_r.exe`:

| Namespace | Verified Commands | Purpose |
|---|---|---|
| **`debug.*`** | `debug.turnOnDebug`, `debug.turnOffDebug`, `debug.turnOnAllDebug`, `debug.turnOffAllDebug`, `debug.doNotDisplayErrorWindow`, `debug.debugOutputMessage`, `debug.outputLoadStats`, `debug.resetLoadStats`, `debug.setDebugFreeCameraEnter`, `debug.useFrustumGrid` | Toggle assertion windows, HUD debug messages, load profiling, free-cam entry, and frustum culling debug |
| **`console.*`** | `console.debugOutputOnlyToFile`, `console.echoErrors`, `console.showFps`, `console.drawFpsGraph`, `console.showStats`, `console.showNetGraph`, `console.showClientPredictionStatus`, `console.listConstants`, `console.listVariables` | Dump active engine constants/variables, FPS/net/prediction graphs, and file-only error logs |
| **`game.*`** | `game.debugDamage`, `game.drawDebug`, `game.clearDebugLines`, `game.aiPathfindingDebuggingActive`, `game.aiSensingDebuggingActive`, `game.showNetworkInfo`, `game.showAIStats` | Visualize live hit/damage calculations, debug lines, network ghost stats, and AI pathfinding/sensing |
| **`renderer.*` / `standardMesh.*` / `portal.*`** | `renderer.wireframe`, `renderer.drawObjects`, `renderer.drawTerrain`, `renderer.drawSky`, `renderer.drawTrees`, `renderer.drawOpaqueObjects`, `renderer.drawTranslucent`, `renderer.lockFps`, `standardMesh.drawCollisionLods`, `portal.showStats` | Isolate rendering, collision LOD, portal culling, and shader bugs |
| **`ai.*` / `aiTools.*`** | `ai.debug`, `ai.showBotStats`, `ai.showStrategicAreas`, `ai.getBotBehaviourList`, `ai.listSaiStrategies`, `ai.attachCamera`, `ai.attachCameraCycle`, `ai.aiMeshRendering`, `ai.createMaps`, `aiTools.sensingMode` | Inspect live Strategic Areas, spectate bots, render AI meshes, generate pathmaps, and debug bot sensing |
| **`sound.*`** | `sound.drawSoundObjects`, `sound.showSoundInfo` | Draw 3D sound emitter spheres and active voice/channel counts |
| **`objectgrid.*`** | `objectgrid.getMinMaxObject`, `objectgrid.getMinMaxTrack`, `objectgrid.listObjectsOutsideMinMax` | Find objects placed or flung outside the spatial grid bounds |
| **`physics.*`** | `physics.gravity`, `physics.listProperties`, `physics.airDensityZeroAtHeight` | Tune world gravity (e.g., `-5` moon gravity) and inspect physics globals |
| **`Utils.*`** | `Utils.expr`, `Utils.mathExprI` | Boolean/comparison and integer math expressions inside `.con` scripts (`-> v_*`) |
| **`Weather.*` / `WPart.*` / `skidMark.*`** | `Weather.initWeather`, `WPart.*`, `skidMark.enable`, `skidMark.setTexture`, `skidMark.setBumpTexture`, `skidMark.setMaterialTrigLevels` | Compiled-in Refractor 1 weather particle & bump-mapped skidmark subsystems (experimental in BF1942 — see [PoE/01 §1](../mods/PoE/01-poe-dcu-architecture-and-mechanics.md)) |

---

## 5. Pre-Flight Static Verification (`bf42_tool.py`)

Before launching `BF1942_r.exe`, run the toolkit's deterministic static analyzer (`Scripts/tools/bf42_tool.py`) on your workspace or level folder to catch these classes of bugs instantaneously:
- **BF2 contamination:** Blocks `.tweak`, `ObjectTemplate.activeSafe`, `ETNewCar2`, `newCar2.*`, `GenericFireArm`, `import bf2`, `host.registerHandler`.
- **Missing templates & `setRandomGeometries` mismatches:** Traces `addTemplate`, `projectileTemplate`, `setObjectTemplate`, and `addArmorEffect` across unpacked folders and `.rfa` archives.
- **Unsupported properties:** Flags properties rejected by `BF1942_r.exe` / `mdt-docs.json` on the active `ObjectTemplate` type.
- **Unknown `c_*` constants:** Verifies enum constants against `reference/constants.txt`.
- **Cross-level dependencies:** Flags templates/geometries only defined in another level's `.rfa` (preventing invisible-mesh / load-crash bugs).
