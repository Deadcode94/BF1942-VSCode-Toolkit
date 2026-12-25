# BF1942 (Refractor 1) Scripting & Architecture Basics

> **Provenance:** **`[EXE]`** + **`[RFA]`** + **`[MDT]`** — Grounded in retail `BF1942.exe` command tables (`data/mdt-docs.json`), `reference/constants.txt`, unpacked BF1942/IS82 scripts, and official DICE MDT docs (`MDTDOC/Confiles/`).

Concise ground-truth reference verified against unpacked BF1942/IS82 game scripts, `reference/constants.txt`, and the official DICE MDT documentation (`MDTDOC/Confiles/`).

---

## 1. Verified Textual File Formats

BF1942 uses **three main textual scripting formats** (everything else — `.rfa`, `.sm`, `.tm`, `.dds`, `.tga`, `.wav`, `.baf`, `.ske`, `.skn`, `.raw`, `.pal`, `.lsb`, `lexicon*.dat` — is binary, except `.rcm` cubemap lists and `.txt` notes):

| Format | Role | Syntax Summary |
|---|---|---|
| **`.con` / `.inc`** | Core engine, object, vehicle, weapon, effect, level, and AI scripts (`AI/*.con`). `.inc` files are fragments loaded via `include`. *(BF1942 has no `.ai` extension; AI uses `.con`.)* | `Class.property args...`, `rem` / `beginrem`..`endrem`, `if`/`elseif`/`else`/`endif`, `var`/`const`, `v_*`, `-> v_*`, `run`/`include`. |
| **`.ssc`** | Sound scripts loaded via `ObjectTemplate.loadSoundScript`. | Standalone commands (`newPatch`, `load @ROOT/Sound/@RTD/...`, `minDistance`, `priority`, `relativePosition`), `beginEffect`..`endEffect`, `#include`/`#templateLevel`, and `###` / `***` / `/* */` comments. |
| **`.rs`** | Refractor shader/material definitions paired with `.sm` meshes (`StandardMesh/*.rs`) and water (`Watershader.rs`). | Brace blocks (`subshader` / `shader` / `technique` / `pass` / `stage` `{ ... }`) with `;`-terminated properties (`lighting`, `materialDiffuse`, `texture`, `envmap`, `transparent`, `twosided`). |

---

## 2. Core `.con` Mental Model

### Blueprints (`create`), Overrides (`active`), and Assembly (`addTemplate`)
- **Stateful global cursor:** `ObjectTemplate.create <Type> <Name>` defines a new reusable blueprint and points the global cursor at it. Every following `ObjectTemplate.*` line applies to that template until the next `create` or `active` call (or EOF).
- **Duplicate `create` fails (`create fails.`):** Verified directly in `BF1942_r.exe` (`ObjectTemplateManager.cpp(111)` / `Geom\Module.cpp(162)`): calling `ObjectTemplate.create` or `GeometryTemplate.create` with a name that already exists **fails** (`objecttemplate:<Name> found. create fails.`) and drops the active cursor so subsequent properties in that block do nothing. Always use `ObjectTemplate.active <Name>` / `GeometryTemplate.setActive <Name>` to modify an existing template.
- **Modifying existing templates:** `ObjectTemplate.active <Name>` moves the cursor onto an already-created blueprint to override or append properties (never use BF2's `activeSafe`).
- **Attaching children:** `ObjectTemplate.addTemplate <ChildName>` bolts an instance of `<ChildName>` onto the currently active parent. Immediately following `ObjectTemplate.setPosition X/Y/Z` and `ObjectTemplate.setRotation Yaw/Pitch/Roll` apply to that **most recently added child** (relative to the parent).
- **Deferred name resolution:** `addTemplate` only stores a name string while parsing; templates are linked after scripts load. A parent can reference a child defined lower in the file (or in another file), and one blueprint (e.g., `WillyCamera`) can be reused on multiple seats at different positions.
- **Indexed child edits:** Existing child slots on a parent can be re-selected or deleted by index with `setActiveTemplate <idx>` and `removeTemplate <idx>`.
- **Randomized geometry variants (`setRandomGeometries`):** Calling `ObjectTemplate.setRandomGeometries <N>` right after `ObjectTemplate.addTemplate <BaseName>` modifies that child reference so the engine does **not** load a template literally named `<BaseName>` — instead it randomly picks from numbered templates `<BaseName>1`, `<BaseName>2`, …, `<BaseName>N` on spawn (used in vanilla BF1942 for soldier heads like `BritSoldierComplexHead1..3` and in custom maps for multi-color vehicle skins).

### Distinct Reference Commands (Don't Confuse Them)
- `ObjectTemplate.addTemplate <Name>` — Permanently attaches a child part to a parent object when spawned.
- `ObjectTemplate.template <Name>` — **Used exclusively on `Emitter` templates** to specify which particle blueprint (`SpriteParticle` or `Particle`) the emitter spawns dynamically.
- `ObjectTemplate.projectileTemplate <Name>` — Used on `FireArms` / `HandFireArms` to specify which `Projectile` blueprint is fired.

### Values, Units & Syntax Details
- **Units:** MKS (meters, kilograms, seconds); some engine timers use 1/30 s ticks.
- **Method `set`-prefix rule (ONE-WAY, verified in `BF1942_r.exe`):** Properties registered **bare** in `BF1942_r.exe` (e.g., `geometry`, `hasCollisionPhysics`, `networkableInfo`) accept **both** bare (`geometry`) and `set`-prefixed (`setGeometry`) forms. However, methods registered **with `set`** (e.g., `setStartOnEffects`) **reject** stripping `set` (`startOnEffects` fails with `Unknown object or method!` even on `EffectBundle`).
- **Control flow & arguments:** `run <path> [args...]` binds `v_arg1`, `v_arg2`, ... (commonly `if v_arg1 == host` for server-only setup). Commands return values with `-> v_*` (e.g., `game.gameMode -> v_mode`, `echo True -> v_is_coop`).
- **Vectors & tuples:** 2D (`29/90`) and 3D (`-0.38/0.95/-1.25`) slash-separated floats; leading-dot floats (`.2/.2/.2`) and scientific notation from editor exports (`6.1e-005`, `8.96462e-006`) are valid.
- **Colors:** `0–255` integer channels for `colorRGBAOverTime`, `setCoronaColor`, `setFlareColor`, and `Terrain.shadowAmbient`; `0.0–1.0` floats for `Renderer.*Color`, `Water.*Color`, `Game.*Color`, `GeometryTemplate.lightcolor`/`shadowColor`, and `.rs` materials. Some `Init.con` lighting commands also accept a single scalar grayscale shorthand (e.g., `renderer.ambientColor 0.11`, `shadow.shadowColor 0.5`).
- **Random distributions (`CRD_*`):** `CRD_NONE`, `CRD_UNIFORM`, `CRD_EXPONENTIAL`, `CRD_NORMAL` written as `CRD_TYPE/val1/val2/val3` (common in `Emitter` / `SpriteParticle`).
- **Particle `*OverTime` curves (`|`):** Pipe-separated lifetime keyframes from `0%` to `100%`, either `time%/value` (`sizeOverTime 0/0.2|30/0.66|100/0`) or `time%/R/G/B/A` (`colorRGBAOverTime 0/255/255/255/255|100/128/128/0/0`).
- **Constants:** Verified `c_*` engine enums live in `reference/constants.txt` (e.g., `c_ETCar`, `c_PGFEngineGrip`, `c_PIThrottle`, `c_PIMouseLookX`, `c_SeatShowFullBodySoldier`).
- **Sound script quality tiers (`.ssc`):** Most vehicle/weapon sound scripts use a 4-file LOD pattern — a root `Sounds/<Name>.ssc` containing `#templateLevel HIGH` / `MEDIUM` / `LOW` blocks that `#include` `High/<Name>.ssc`, `Mid/<Name>.ssc`, and `Low/<Name>.ssc` (with `.wav` files organized under `Sound/11khz/`, `22khz/`, `44Khz/`).

---

## 3. The 6 Main BF1942 Blueprint Trees

Every BF1942 asset is built from one of these standard `ObjectTemplate` trees *(excluding the 6 BF Vietnam-only types listed in MDT `AllTypes.htm`: `ClusterProjectile`, `Hook`, `MusicPlayer`, `Turbulence`, `Winch`, `WireLink`)*:

### 1. Land Vehicle (Car / Jeep / Tank)
```text
PlayerControlObject   <- root (mass, drag, armor, hitpoints, HUD, NetworkableInfo)
└── LodObject         <- switches detail/wreck via LodSelectorTemplate
    ├── Bundle        <- "Complex" (active drivable vehicle)
    │   ├── LodObject <- Cockpit (3P SimpleObject external + 1P Bundle internal)
    │   ├── Camera + SeatObject + EntryPoint  (driver)
    │   ├── Engine    <- c_ETCar / c_ETTank (drivetrain)
    │   │   ├── RotationalBundle (steering hub, c_PIYaw)
    │   │   │   └── Spring (front wheel: c_PGFRollGrip or c_PGFEngineGrip)
    │   │   ├── Spring (rear wheel: c_PGFEngineGrip)
    │   │   └── AnimatedBundle -> Spring (tank treads + road wheels)
    │   ├── Wing      <- optional invisible downforce / yaw stability
    │   ├── PlayerControlObject  <- optional passenger/gunner seat (own Camera/Seat/Entry)
    │   └── RotationalBundle (yaw) -> RotationalBundle (pitch) -> FireArms
    ├── SimpleObject  <- "Simple" (distant low-poly LOD)
    └── SimpleObject  <- "Wreck" (destroyed mesh)
```

### 2. Air & Sea Vehicle Variations
- **Plane:** `PlayerControlObject -> LodObject -> Bundle`, with `Engine` (`c_ETPlane`) holding `LandingGear` + propeller `LodObject`, and the `Bundle` holding aerodynamic `Wing` control surfaces + `FireArms`.
- **Boat / Ship:** Root `PlayerControlObject` with `FloatingBundle` buoyancy points directly on the PCO + `Engine` (`c_ETShip`) + `Wing` rudders + gunner PCOs.

### 3. Mounted Weapon / Turret
```text
RotationalBundle (yaw, c_PIMouseLookX)
└── RotationalBundle (pitch, c_PIMouseLookY)
    ├── Camera (aiming sight)
    └── FireArms (magSize, roundOfFire, velocity)
        ├── projectileTemplate -> Projectile (mesh, material, TTL)
        └── addTemplate        -> EffectBundle (muzzle flash)
```

### 4. Infantry Kit & Hand Weapons
```text
Kit (Assault / Medic / Engineer / AT / Scout)
├── HandFireArms (rifle, pistol, grenade, knife)
│   ├── LodObject (1P + 3P weapon meshes)
│   ├── projectileTemplate -> Projectile
│   └── addTemplate        -> EffectBundle (muzzle flash / shell eject)
└── KitPart (pouches, backpacks, helmets bound to soldier bones)
```

### 5. Visual / Particle Effect
```text
EffectBundle (root effect, timeToLive, optional .ssc sound)
└── Emitter (spawn rate, direction, speed via CRD_*)
    └── template -> SpriteParticle (2D texture + | *OverTime curves)
                 OR Particle (3D StandardMesh debris)
```

### 6. Map / Level Gameplay Objects
```text
ControlPoint (capture radius, team, spawnGroupId)
├── FlagBase / Flag (AnimatedBundle waving flag)
├── SpawnPoint      (infantry spawns tied to ControlPoint group)
└── ObjectSpawner   (spawns a PlayerControlObject vehicle per team)
+ Object.create     (places static SimpleObject / Bundle props, buildings, trees)
```

### Companion Non-`ObjectTemplate` Blueprints
- **`GeometryTemplate`** (`StandardMesh`, `AnimatedMesh`, `TreeMesh`, `SkeletonCollisionMesh`, `patchTerrain`) — 3D meshes and LOD distances (`Geometries.con`).
- **`LodSelectorTemplate`** (`DistCompareSelector2`, `DistCompareSelector`, `DistanceSelector`, `CompareSelector`) — Distance/screen-ratio LOD switching rules.
- **`NetworkableInfo`** (`createNewInfo`, `setPredictionMode PMLinear|PMNone|PMUsePhysics`) — Required in `Network.con` for every multiplayer-synced moving/controllable object.
- **`aiTemplate`** + **`aiTemplatePlugIn`** (`Armament`, `ControlInfo`, `ControlInfo3d`, `Cover`, `Mobile`, `Physical`, `Unit`) — Bot definitions (`AI/Objects.con`).

---

## 4. Standard File Roles, Loading Rules & `.rfa` VFS Layering

### Mod Objects (`Objects.rfa`) vs Map-Embedded Objects (`levels/<Level>/Objects/`)
- **Per-object folder (`Objects/<Category>/<Name>/`):**
  - `Objects.con` — Root templates, PCOs, LODs, seats, cameras, entry points.
  - `Physics.con` — `Engine`, `Spring`, `RotationalBundle` (steering), `Wing`, `FloatingBundle`, `LandingGear`.
  - `Geometries.con` — `GeometryTemplate` mesh definitions.
  - `Network.con` — `NetworkableInfo.createNewInfo` entries.
  - `Weapons.con` — `FireArms` / `Projectile` definitions.
  - `Effects.con` — `EffectBundle` / `Emitter` / particle definitions (also used for vehicle wreck debris effects).
  - `AI/Objects.con` & `AI/Weapons.con` — Bot `aiTemplate` and plugin wiring.
  - `Sounds/` — `.ssc` root + `High/` / `Mid/` / `Low/` LOD scripts.
- **Mod vs Level loading difference:**
  - **Inside a Mod (`Objects.rfa`):** The engine automatically discovers and loads object subfolders — **no `run` loader chain is needed**.
  - **Inside a Level (`bf1942/levels/<Level>/Objects/`):** The engine does **not** auto-scan `Objects/`. Every map-embedded object must be wired through an explicit `run` chain from `Init.con`:
    - **Vanilla DICE convention** *(e.g. Battle of Britain)*: `Init.con` → `run objects/objects` → `Objects/objects.con` → `run <Name>/<Name>` (where `<Name>/<Name>.con` runs `objects`, `geometries`, `network`, `weapons`, `physics`, `effects`) — or `run <Name>/objects` directly for single-file objects.
    - **Community mod convention** *(e.g. IS82)*: `Init.con` → `run objects/run` → `objects/run.con` → `run <Name>/run` (where `<Name>/run.con` runs the subfiles).
  - **Partial level overrides:** A level can override an existing base/mod vehicle by including only the modified subfiles (e.g. `Willy.con` calling only `run objects` + `run weapons` + `Sounds/`), inheriting unchanged `Geometries.con`/`Physics.con`/`Network.con` from the base archive.

### Per-Level Folder (`bf1942/levels/<Level>/`)
- **Core entry & environment:** `Init.con` (supports stacking multiple `textureManager.alternativePath` entries — verified in `BF1942_r.exe`: `alternativePath`, `setAlternativePath`, and `addAlternativePath` all call the same `push_back()` on `TextureManager`'s search list, and are only unlocked while `Init.con` executes), `Init/SkyAndSun.con`, `Init/Terrain.con`, `StaticObjects.con`, `Menu/Init.con`, `Sounds/Environment.con` + `.ssc`, `cullRadius.con`, `Watershader.rs`, and optional `PreCache.con` (`Object.active __BF_NONE__` + `Object.create` / `Object.delete` to pre-load weapons and kits).
- **Game modes & implicit engine entry points:** `Conquest.con`, `Coop.con`, `Ctf.con`, `Tdm.con`, `ObjectiveMode.con` (adds `ObjectiveSpawnerTemplates.con`, `ObjectiveSpawners.con`, `ObjectiveCommon.con`), `SinglePlayerAllied.con` / `SinglePlayerAxis.con`, and **`SinglePlayer/Bots.con` + `SinglePlayer/Skirmish.con`** (verified directly in `BF1942_r.exe` `BFMultiPlayer\GameServer.cpp` as implicit engine entry points requiring no `run` statement), paired with `GameTypes/<Mode>.con` descriptors and per-mode folders (`ControlPoints*`, `ObjectSpawns*`, `SoldierSpawns*`, `spawnPointManagerSettings.con`).
- **Merged level VFS vs. per-level script execution:** Refractor 1 registers `Mods/<Mod>/Archives/bf1942/levels/` (across the full `game.addModPath` cascade) as a **merged VFS directory**, so explicit asset paths (`bf1942/levels/<OtherMap>/Textures/...`, `.rcm` cubemap faces, meshes, or `run bf1942/levels/<OtherMap>/...`) resolve at runtime if `<OtherMap>.rfa` is installed. However, the engine **only executes the active level's own `.con` scripts**, so templates defined inside `<OtherMap>` are never silently available unless explicitly executed via `run`. Keep every level `.rfa` strictly under `bf1942/levels/<ThisLevel>/` to avoid polluting the global VFS for other maps.
- **Bot support:** `AI.con`, `AIpathFinding.con`, `AI/` (`StrategicAreas.con`, `Strategies.con`, `conditions.con`, `prerequisites.con`), `AIMeshes/` (`.sm`/`.rs`), and `Pathfinding/` (`.raw` maps).

### Refractor 1 `.rfa` Archive & Patch VFS Layering
BF1942 merges archives into a single Virtual File System (VFS) where **later/higher layers override earlier ones** on matching paths:
1. **Base `bf1942` archives** (`Objects.rfa`, `StandardMesh.rfa`, `bf1942/levels/<Level>.rfa`, etc.).
2. **Numbered patch archives** stacked in ascending order (`<Archive>_001.rfa`, `<Archive>_002.rfa`, ...) — higher patch numbers override lower numbers and the base `.rfa` (used for both official game patches and level patches like `<Level>_001.rfa`).
3. **Active Mod archives** (`Mods/<ModName>/Archives/...` + their `_00x.rfa` patches) override base `bf1942`, following the mod's `Mods/<ModName>/Init.con` `game.addModPath` cascade order (supporting multi-mod sub-mod chains).
4. **Map-embedded files & unpacked dev overrides** take highest priority when active for that level. *(Keep unpacked dev level folders outside `Mods/` — leaving loose unpacked level folders inside the game install can break BF1942.)*

### Common Silent Pitfalls
- **Unwired map object:** Dropping a vehicle folder into `levels/<Level>/Objects/` without chaining it from `Init.con` → `Objects/objects.con` (or `objects/run.con`) → `<Name>/<Name>.con` causes the engine to silently ignore it.
- **Missing `NetworkableInfo`:** Referencing `setNetworkableInfo FooInfo` without defining `NetworkableInfo.createNewInfo FooInfo` in `Network.con` breaks multiplayer sync.
- **Duplicate `Camera` on a seat:** Adding a second `Camera` to the same `PlayerControlObject` seat conflicts with the existing driver camera; move/override the existing one or remove its child slot first (`setActiveTemplate` / `removeTemplate`).
- **Accidental VFS shadowing:** Map-level objects or overrides that reuse a base template name silently shadow the base mod's template in VFS order.
- **Hidden cross-level dependencies (`../bf1942/levels/<OtherMap>/...`):** BF1942 mounts all `.rfa` archives inside the mod's `Archives/bf1942/levels/` folder into the shared VFS, so a path like `GeometryTemplate.file ../bf1942/levels/other_map/StandardMesh/foo` works silently on the author's PC (or server) where `other_map.rfa` is installed — but breaks for any client without `other_map.rfa`. In multiplayer, if the server has `other_map.rfa` and the client does not, the server still runs collision physics while the client renders nothing (creating invisible solid/moving obstacles). Always ship custom meshes/textures inside your own level (or reference the mod's shared `StandardMesh` directly without a `levels/<OtherMap>/` prefix).
- **`textureManager.alternativePath` is locked outside `Init.con` (and all 3 variants append):** Verified directly in `BF1942_r.exe`: `textureManager.alternativePath`, `setAlternativePath`, and `addAlternativePath` are functionally identical aliases — all three append (`push_back`) to the same alternative-path list without overwriting earlier entries (so calling `textureManager.alternativePath` multiple times in `Init.con` stacks paths, just as official DICE maps like `Battle_of_Britain` and `Liberation_of_Caen` do). However, the engine locks that list immediately after the level's `Init.con` finishes, so calling any of these commands from the live in-game console (or after map init) silently does nothing with no error message.
- **Bink (`.bik`) video textures bypass `.rfa` VFS & require game-root paths:** Verified directly in `BF1942_r.exe` (`TextureHandlerBink` / `dice.ref2.rend.TextureHandler.Bink`): Refractor 1 registers `.bik` as a built-in `TextureManager` handler alongside `.dds`, `.tga`, `.rcm`, `.bmp`, and `.rtx`, so `.bik` videos can be used in `.rs` shaders (`texture "Mods/<Mod>/movies/neons";` — extension optional) and animated loading screens (`game.setLoadPicture ../../mods/<Mod>/movies/load.bik`). Because `TextureHandlerBink` calls `BinkOpen(path, 0)` directly on the OS filesystem rather than through `FileManager`, `.bik` textures **must remain loose files on disk** (never packed into `.rfa`) and must be written relative to the BF1942 install root (`Mods/<Mod>/...`). Additionally, `TextureHandlerBink` treats any path containing `music/` as audio-only and skips creating a D3D render texture, so never store video textures under a `music/` folder.

---

## 5. Compact Engine Class & Template Reference Tables

> For low-level disassembly details (VFS mount/open precedence, `.con` parser limits, `queryInterface` dispatch, and retail `BF1942.exe` vs `BF1942_r.exe` addresses), see [`refractor1-engine-internals.md`](refractor1-engine-internals.md).

### A. Standard Template Classes & Types (`*.create <Type> <Name>`)

| Template Class | Role Group | Engine-Verified Types |
| :--- | :--- | :--- |
| **`ObjectTemplate`** | Core & Hierarchy | `SimpleObject`, `Bundle`, `AnimatedBundle`, `RotationalBundle`, `LodObject`, `DummyObject` |
| **`ObjectTemplate`** | Vehicles & Physics | `PlayerControlObject`, `Engine`, `Spring`, `Wing`, `LandingGear`, `FloatingBundle`, `SeatObject`, `EntryPoint`, `Camera`, `FreeCamera`, `SonarObject` |
| **`ObjectTemplate`** | Weapons, Kits & Infantry | `BFSoldier`, `Kit`, `KitPart`, `ActiveKitPart`, `Item`, `FireArms`, `HandFireArms`, `FireArmsBundle`, `Projectile` |
| **`ObjectTemplate`** | Effects & Lighting | `EffectBundle`, `Emitter`, `Particle`, `SpriteParticle`, `Light`, `LensFlare` |
| **`ObjectTemplate`** | Level & Gameplay | `ControlPoint`, `SpawnPoint`, `ObjectSpawner`, `SupplyDepot`, `Flag`, `FlagBase`, `AreaObject`, `Obstacle` |
| **`ObjectTemplate`** | Objective Mode | `DestroyTargetObjective` *(alias `DestroyTargetObjectiveTemplate`)*, `ANDCompositeObjective` *(alias `ANDCompositeObjectiveTemplate`)*, `TimerObjective` *(alias `TimerObjectiveTemplate`)* |
| **`GeometryTemplate`** | Meshes & Terrain (7) | `StandardMesh`, `AnimatedMesh`, `TreeMesh`, `SkeletonCollisionMesh`, `SimpleGeom`, `PatchTerrain`, `ParticleSystemTemplate` |
| **`LodSelectorTemplate`** | LOD Switching | `DistCompareSelector2`, `DistCompareSelector`, `DistanceSelector`, `CompareSelector` |
| **`NetworkableInfo`** | MP Sync | `createNewInfo` (`PMLinear`, `PMNone`, `PMUsePhysics`) |
| **`AITemplate` / `AITemplatePlugIn`** | Bot AI Definitions | `Armament`, `ControlInfo`, `ControlInfo3d`, `Cover`, `Mobile`, `Physical`, `Unit` |

### B. All 69 Non-Template Console Classes (Grouped by Typical Usage)

*(Class names are case-insensitive in `.con` scripts; excluding `ObjectTemplate` and `GeometryTemplate`.)*

| Typical Context | Classes |
| :--- | :--- |
| **Map / Level Setup** (`Init.con`, `SkyAndSun.con`, `Terrain.con`, `Water.con`, `StaticObjects.con`, `Sounds/Environment.con`) | `Game`, `Object`, `Object.geometry`, `Terrain`, `Water`, `Sky`, `Cloud`, `weather`, `lensFlare`, `TextureManager`, `EnvironmentSound`, `Sound`, `Musicmanager`, `SpawnPointManager`, `ObjectiveManager`, `ShaderManager`, `StandardMesh`, `TreeRenderer`, `Renderer`, `Shadow`, `skidMark`, `ParticleSystem`, `physics` |
| **Mod / Object / Weapon / Kit / Animation Scripts** (`Objects.rfa`, `Animations.rfa`, `Init.con`) | `WeaponTemplate`, `KitTemplate`, `LodSelectorTemplate`, `NetworkableInfo`, `MaterialManager`, `AnimationStateMachine`, `Soldier`, `SoldierSound`, `ObjectAssembler`, `ObjectGrid` |
| **AI / Singleplayer / Coop** (`AI/`, `ai.con`, `SinglePlayer/`, `Coop/`) | `AI`, `AIBotManager`, `aiCheats`, `AILandingZone`, `AiRadio`, `AiSettings`, `AIStrategicArea`, `aiStrategy`, `AITemplate`, `AITemplatePlugIn`, `aITools` |
| **Menu, HUD, Controls, Server & Multiplayer** (`Menu/`, `Settings/`, `ServerSettings.con`, console) | `Menu`, `hud`, `controlMap`, `Admin`, `chat`, `Player`, `playerStats`, `ScoreManager`, `Vars`, `fileManager`, `resourceManager` |
| **Live Dev / Debug / Lightmaps** (in-game console, `LightMapGeneration.con`, dev scripts) | `Console`, `Debug`, `Portal`, `profiler`, `rayTracer`, `rayTracer.light`, `textureList`, `Memory`, `Utils` |
| **Dead Internal-Editor / Stripped Dev Tools** *(registered in binary, unusable in shipping game; hidden from fresh-line autocomplete)* | `Editor`, `ObjectEditor`, `TerrainEditor`, `WPart`, `ToolHandler`, `ConsoleProfiler`, `toolBenchmark`, `BitStream`, `InputDevices`, `fileChangeManager` |
